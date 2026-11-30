// POST /api/register-upload  { ext }
// Step 1 of registration (register_details.php) saved the ID picture to a
// temporary file. On Vercel the browser uploads it straight to Supabase
// Storage (uploads/tmp/...) with a one-time signed URL issued here.
import { adminClient, readJson } from './_lib.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed.' });
  const { ext } = readJson(req);
  const safeExt = String(ext || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'png';
  const random = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const path = `tmp/${random}.${safeExt}`;

  const { data, error } = await adminClient().storage.from('uploads').createSignedUploadUrl(path);
  if (error) return res.status(200).json({ ok: false, error: 'Failed to process uploaded file temporary path.' });
  return res.status(200).json({ ok: true, path, token: data.token });
}
