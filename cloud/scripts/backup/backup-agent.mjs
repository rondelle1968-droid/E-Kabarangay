// Local backup service for the admin "Backup" button.
//
// The website runs on Vercel, so a browser cannot write to C:\ by itself. This small
// service runs on the barangay PC (started at Windows log-on by setup-backup.ps1),
// listens on 127.0.0.1 only, and saves a full backup to C:\E-kabarangay_Backup\Full Backup
// when a logged-in ADMIN clicks the button.
//
//   GET  /status        -> { ok: true }                (lets the page check that the service is running)
//   POST /backup/full   -> { ok, file, tables, rows }  (Authorization: Bearer <Supabase access token>)
import http from 'node:http';
import { runFullBackup, supabaseAdmin, log, BACKUP_ROOT, FULL_DIR, BackupError } from './backup-lib.mjs';

const PORT = Number(process.env.EK_BACKUP_PORT || 47615);
const HOST = '127.0.0.1';

// Pages allowed to call this service: the Vercel site (production + preview URLs),
// any extra origins from EK_BACKUP_ALLOWED_ORIGINS (comma separated), and local dev.
const extraOrigins = (process.env.EK_BACKUP_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
function originAllowed(origin) {
  if (!origin) return false;
  if (extraOrigins.includes(origin)) return true;
  if (/^https:\/\/e-kabarangay(-[a-z0-9-]+)?\.vercel\.app$/i.test(origin)) return true;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  return false;
}

function send(res, status, body, origin) {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  if (originAllowed(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

async function isAdmin(token) {
  if (!token) return false;
  const db = supabaseAdmin();
  const { data, error } = await db.auth.getUser(token);
  if (error || !data?.user) return false;
  const { data: acc } = await db.from('accounts').select('is_admin').eq('auth_user_id', data.user.id).maybeSingle();
  return !!acc && Number(acc.is_admin) === 1;
}

let running = false;

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  const url = (req.url || '').split('?')[0];

  // CORS / Private Network Access preflight
  if (req.method === 'OPTIONS') {
    if (!originAllowed(origin)) { res.writeHead(403); return res.end(); }
    res.writeHead(204, {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Private-Network': 'true',
      'Access-Control-Max-Age': '600',
      'Vary': 'Origin',
    });
    return res.end();
  }

  if (origin && !originAllowed(origin)) return send(res, 403, { ok: false, message: 'Origin not allowed.' });

  if (req.method === 'GET' && url === '/status') {
    return send(res, 200, { ok: true, service: 'E-Kabarangay Backup', root: BACKUP_ROOT, busy: running }, origin);
  }

  if (req.method === 'POST' && url === '/backup/full') {
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    try {
      if (!(await isAdmin(token))) return send(res, 401, { ok: false, message: 'Only a logged-in administrator can run a backup.' }, origin);
    } catch (e) {
      return send(res, 500, { ok: false, message: 'Could not verify the administrator: ' + e.message }, origin);
    }
    if (running) return send(res, 409, { ok: false, message: 'A backup is already running. Please wait for it to finish.' }, origin);
    running = true;
    try {
      const r = await runFullBackup({ trigger: 'backup-button' });
      return send(res, 200, { ok: true, file: r.file, folder: FULL_DIR, tables: r.tables, rows: r.rows }, origin);
    } catch (e) {
      const message = e instanceof BackupError ? e.message : 'Unexpected error: ' + (e && e.message ? e.message : e);
      await log('FULL backup FAILED (backup-button): ' + message);
      return send(res, 500, { ok: false, message }, origin);
    } finally {
      running = false;
    }
  }

  send(res, 404, { ok: false, message: 'Not found.' }, origin);
});

server.on('error', async (e) => {
  if (e.code === 'EADDRINUSE') {
    await log(`Backup service: port ${PORT} is already in use (the service is probably already running).`);
    process.exit(0);
  }
  await log('Backup service error: ' + e.message);
  process.exit(1);
});

server.listen(PORT, HOST, () => log(`Backup service listening on http://${HOST}:${PORT} (saves to ${FULL_DIR})`));
