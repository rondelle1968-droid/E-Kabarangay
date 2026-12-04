// POST /api/backup   (admin only)  body: { localError?: string }
// Cloud-only full backup, used by the admin "Backup" button when the backup service on the
// laptop is not running. Saves the backup to the private Supabase Storage bucket "backups"
// and records both destinations in Backup Logs (the Local Laptop copy as Failed, with the reason).
import { randomUUID } from 'node:crypto';
import { adminClient, getAccount, readJson } from './_lib.js';
import {
  backupBaseName, buildFullDoc, cloudLocation, errText, insertLogs, snapshotDatabase, triggerLabel, uploadToCloud,
} from '../scripts/backup/backup-core.mjs';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, message: 'Method not allowed.' });

  const account = await getAccount(req).catch(() => null);
  if (!account || Number(account.is_admin) !== 1) {
    return res.status(401).json({ ok: false, message: 'Only a logged-in administrator can run a backup.' });
  }

  const body = readJson(req);
  const localError = String(body.localError || 'The E-Kabarangay Backup service on the laptop was not running.').slice(0, 500);
  const db = adminClient();
  const createdAt = new Date();
  const trigger = 'backup-button-cloud-only';
  const common = {
    run_id: randomUUID(), backup_type: 'Full', trigger: triggerLabel(trigger),
    machine: 'Vercel (cloud)', created_at: createdAt.toISOString(),
  };
  const baseName = backupBaseName('Full', createdAt);
  const localFailed = {
    ...common, destination: 'Local Laptop', status: 'Failed',
    location: 'C:\\E-kabarangay_Backup\\Full Backup', file_name: baseName + '.json', message: localError,
  };

  let cloud;
  try {
    const snapshot = await snapshotDatabase(db);
    const doc = buildFullDoc(snapshot, { createdAt, trigger, source: process.env.SUPABASE_URL });
    const text = JSON.stringify(doc, null, 2);
    const objectPath = await uploadToCloud(db, 'Full', baseName, text);
    cloud = {
      ok: true, path: objectPath, tables: snapshot.length, rows: doc.total_rows,
      log: {
        ...common, destination: 'Cloud', status: 'Success', location: cloudLocation(objectPath),
        storage_path: objectPath, file_name: objectPath.split('/').pop(),
        table_count: snapshot.length, row_count: doc.total_rows, size_bytes: Buffer.byteLength(text),
        message: `${snapshot.length} tables, ${doc.total_rows} rows.`,
      },
    };
  } catch (e) {
    cloud = {
      ok: false, message: errText(e),
      log: { ...common, destination: 'Cloud', status: 'Failed', location: 'Supabase Storage › backups', file_name: baseName + '.json', message: errText(e) },
    };
  }

  try { await insertLogs(db, [cloud.log, localFailed]); } catch (e) { console.error(e); }

  if (!cloud.ok) return res.status(500).json({ ok: false, message: cloud.message });
  return res.status(200).json({
    ok: true,
    cloud: { ok: true, path: cloud.path },
    local: { ok: false, message: localError },
    tables: cloud.tables, rows: cloud.rows,
  });
}
