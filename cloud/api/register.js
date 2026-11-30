// POST /api/register
// Port of the POST handler in create_account.php (step 2 of registration).
// Body: { details: {...step-1 fields}, temp_path, email, username,
//         password, confirm_password, terms }
import { adminClient, readJson } from './_lib.js';

const REQUIRED = ['first_name', 'last_name', 'civil_status', 'sex', 'dob', 'place_of_birth', 'contact_no', 'religion',
  'employment_status', 'educational_attainment', 'current_residence_type', 'current_street', 'current_barangay',
  'current_municipality', 'current_province', 'permanent_street', 'permanent_barangay', 'permanent_municipality',
  'permanent_province', 'toilet_type', 'water_source', 'iodized_salt', 'iron_fortified_rice'];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PASSWORD_RE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[\W_]).{8,}$/;

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed.' });

  const body = readJson(req);
  const d = body.details || {};
  const email = String(body.email || '').trim();
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const confirm = String(body.confirm_password || '');
  const tempPath = String(body.temp_path || '');

  // Prevent direct access to step two if profile data is missing
  const missing = REQUIRED.some((f) => !String(d[f] ?? '').trim()) || !/^09[0-9]{9}$/.test(String(d.contact_no || '').trim())
    || !tempPath.startsWith('tmp/')
    || !['Yes', 'No'].includes(d.is_pwd) || (d.is_pwd === 'Yes' && !String(d.pwd_details ?? '').trim());
  if (missing) return res.status(200).json({ ok: false, redirect: 'register_details.html' });

  let error = '';
  if (!body.terms) error = 'You must agree to the Terms of Use and Privacy Policy.';
  else if (!EMAIL_RE.test(email)) error = 'Invalid email format.';
  else if (username.length < 3) error = 'Username must be at least 3 characters.';
  else if (password !== confirm) error = 'Passwords do not match.';
  else if (!PASSWORD_RE.test(password)) error = 'Password does not meet the security policy.';
  if (error) return res.status(200).json({ ok: false, error });

  const db = adminClient();
  const [{ data: byUser, error: e1 }, { data: byEmail, error: e2 }] = await Promise.all([
    db.from('accounts').select('id').eq('username', username).limit(1),
    db.from('accounts').select('id').eq('email', email).limit(1),
  ]);
  if (e1 || e2) return res.status(200).json({ ok: false, error: 'Registration failed: ' + (e1 || e2).message });
  if (byUser?.length || byEmail?.length) return res.status(200).json({ ok: false, error: 'Username or Email already exists.' });

  let authUserId = null;
  let accountId = null;
  try {
    const { data: created, error: cErr } = await db.auth.admin.createUser({
      email, password, email_confirm: true, user_metadata: { username },
    });
    if (cErr) throw new Error(cErr.message);
    authUserId = created.user.id;

    const fields = {};
    for (const k of [...REQUIRED, 'middle_name', 'family_planning', 'pregnancy_status', 'breastfeeding_type', 'is_pwd', 'pwd_details']) {
      fields[k] = d[k] ?? null;
    }
    const { data: result, error: rErr } = await db.rpc('register_resident', {
      p_auth_user_id: authUserId,
      p: { ...fields, email, username },
    });
    if (rErr) throw new Error(rErr.message);
    accountId = result.account_id;

    // Move temporary ID picture
    const { error: mErr } = await db.storage.from('uploads').move(tempPath, `id_pictures/${result.id_picture}`);
    if (mErr) throw new Error('Temporary ID upload image missing.');

    return res.status(200).json({ ok: true, redirect: 'login.html?registered=1' });
  } catch (e) {
    // Roll back everything that was created
    if (accountId) await db.from('accounts').delete().eq('id', accountId);
    if (authUserId) await db.auth.admin.deleteUser(authUserId);
    return res.status(200).json({ ok: false, error: 'Registration failed: ' + e.message });
  }
}
