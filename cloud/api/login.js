// POST /api/login  { username, password }
// Port of the POST handler in login.php. Users still sign in with their
// USERNAME; Supabase Auth (email + password) is used underneath and the
// browser receives a Supabase session.
//
// Existing MySQL accounts are migrated lazily: on the first successful
// login the old bcrypt hash (accounts.password_hash) is verified, the
// Supabase Auth user is created/updated with the same password, and the
// legacy hash is cleared.
import bcrypt from 'bcryptjs';
import { adminClient, anonClient, readJson } from './_lib.js';

const INVALID = 'Invalid username or password.';

async function ensureAuthUser(db, account, password) {
  if (account.auth_user_id) return account.auth_user_id;
  let userId = null;
  const { data, error } = await db.auth.admin.createUser({
    email: account.email,
    password: password || crypto.randomUUID() + 'Aa1!',
    email_confirm: true,
    user_metadata: { username: account.username },
  });
  if (!error) {
    userId = data.user.id;
  } else {
    // The auth user may already exist (e.g. created earlier) — find it by email.
    for (let page = 1; page < 50 && !userId; page++) {
      const { data: list } = await db.auth.admin.listUsers({ page, perPage: 1000 });
      if (!list?.users?.length) break;
      const found = list.users.find((u) => (u.email || '').toLowerCase() === account.email.toLowerCase());
      if (found) userId = found.id;
    }
    if (!userId) throw new Error(error.message);
  }
  await db.from('accounts').update({ auth_user_id: userId }).eq('id', account.id);
  account.auth_user_id = userId;
  return userId;
}

async function legacyPasswordMatches(account, password) {
  if (!account.password_hash) return false;
  try {
    return await bcrypt.compare(password, account.password_hash.replace(/^\$2y\$/, '$2a$'));
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed.' });

  const body = readJson(req);
  const username = String(body.username || '').trim();
  const password = String(body.password || '');

  try {
    const db = adminClient();
    const { data: user, error: lookupErr } = await db.from('accounts').select('*').eq('username', username).maybeSingle();
    if (lookupErr) throw lookupErr;   // a database problem is not a wrong password
    if (!user) return res.status(200).json({ ok: false, error: INVALID });

    const auth = anonClient();
    let session = null;

    // Same hard-coded admin bypass as login.php (set LEGACY_ADMIN_BYPASS=false to disable).
    const bypassEnabled = (process.env.LEGACY_ADMIN_BYPASS || 'true') !== 'false';
    if (bypassEnabled && username === 'admin' && password === 'admin123') {
      await ensureAuthUser(db, user, null);
      const { data: link, error: linkErr } = await db.auth.admin.generateLink({ type: 'magiclink', email: user.email });
      if (linkErr) throw linkErr;
      const { data: v, error: vErr } = await auth.auth.verifyOtp({ token_hash: link.properties.hashed_token, type: 'magiclink' });
      if (vErr) throw vErr;
      session = v.session;
    } else {
      if (!user.auth_user_id) {
        // Not yet migrated: only create the auth user if the old password is right.
        if (!(await legacyPasswordMatches(user, password))) return res.status(200).json({ ok: false, error: INVALID });
        await ensureAuthUser(db, user, password);
      }
      let { data: s, error: sErr } = await auth.auth.signInWithPassword({ email: user.email, password });
      if (sErr && (await legacyPasswordMatches(user, password))) {
        await db.auth.admin.updateUserById(user.auth_user_id, { password });
        ({ data: s, error: sErr } = await auth.auth.signInWithPassword({ email: user.email, password }));
      }
      if (sErr || !s?.session) {
        if (sErr) console.error('login: signInWithPassword failed for', username, '-', sErr.message);
        return res.status(200).json({ ok: false, error: INVALID });
      }
      session = s.session;
      if (user.password_hash) await db.from('accounts').update({ password_hash: null }).eq('id', user.id);
    }

    return res.status(200).json({
      ok: true,
      is_admin: Number(user.is_admin) === 1,
      redirect: Number(user.is_admin) === 1 ? 'admin_portal.html' : 'dashboard.html',
      session: { access_token: session.access_token, refresh_token: session.refresh_token },
    });
  } catch (e) {
    // Like PHP's die("Database connection failed: ..."), show server problems instead of
    // pretending the password was wrong. Details are also in Vercel → Logs.
    console.error('login error', e);
    return res.status(200).json({ ok: false, error: 'Server error: ' + (e.message || e) });
  }
}
