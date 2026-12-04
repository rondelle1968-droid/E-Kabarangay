// POST /api/restore   (admin only)
// Restores the database from a backup — used by the Restore tool in the Backup Logs window.
//
// body: {
//   action: 'preview' | 'restore',
//   source: { kind: 'cloud', logId }                      a Cloud copy listed in Backup Logs
//         | { kind: 'upload', target, paths: [...] }      files the admin picked from the laptop
//                                                          (uploaded to backups/restore-uploads/)
//   mode:   'merge' | 'replace',
//   tables: [names] | null,                               null = all tables
//   confirm: 'RESTORE'                                     required for action 'restore'
// }
// An Incremental restore point is rebuilt from its Full backup plus every incremental after it.
// Before restoring, a safety Full backup of the current database is saved to the cloud, so a
// restore can be undone by restoring that safety copy. The restore itself runs in one database
// transaction (ek_restore_apply): if anything fails, nothing is changed.
import { randomUUID } from 'node:crypto';
import { adminClient, getAccount, readJson } from './_lib.js';
import {
  BackupError, backupBaseName, buildFullDoc, chainFromPool, cloudLocation, describeDoc, downloadCloudDoc,
  errText, insertLogs, isBaseDoc, phStamp, reconstructState, snapshotDatabase, uploadToCloud, validateDoc,
} from '../scripts/backup/backup-core.mjs';

const MAX_CHAIN = 400;

export async function cloudChain(db, logId) {
  const { data: row, error } = await db.from('backup_logs').select('*').eq('id', logId).maybeSingle();
  if (error) throw new BackupError(error.message);
  if (!row || row.destination !== 'Cloud' || row.status !== 'Success' || !row.storage_path) {
    throw new BackupError('That backup has no cloud copy to restore from.');
  }
  const chain = [];
  let doc = await downloadCloudDoc(db, row.storage_path);
  validateDoc(doc, row.file_name || 'The backup');
  chain.unshift(doc);
  while (!isBaseDoc(doc)) {
    if (chain.length > MAX_CHAIN) throw new BackupError('The chain of incremental backups is too long.');
    const prevAt = doc.since && doc.since.created_at;
    const { data: prev } = prevAt
      ? await db.from('backup_logs').select('storage_path, file_name')
          .eq('destination', 'Cloud').eq('status', 'Success').in('backup_type', ['Full', 'Incremental'])
          .eq('created_at', prevAt).not('storage_path', 'is', null).limit(1).maybeSingle()
      : { data: null };
    if (!prev) {
      throw new BackupError('This incremental backup is based on the backup of ' +
        (prevAt ? phStamp(new Date(prevAt)) + ' PHT' : 'an earlier date') +
        ', which has no cloud copy. Choose a Full backup instead, or restore from the laptop files.');
    }
    doc = await downloadCloudDoc(db, prev.storage_path);
    validateDoc(doc, prev.file_name || 'A backup');
    chain.unshift(doc);
  }
  return chain;
}

async function uploadChain(db, source) {
  const paths = Array.isArray(source.paths) ? source.paths.filter((p) => typeof p === 'string' && p.startsWith('restore-uploads/')) : [];
  if (!paths.length || !paths.includes(source.target)) throw new BackupError('No backup files were received.');
  if (paths.length > MAX_CHAIN) throw new BackupError('Too many files selected.');
  const docs = [];
  let target = null;
  for (const p of paths) {
    const doc = await downloadCloudDoc(db, p);
    validateDoc(doc, p.split('/').pop());
    docs.push(doc);
    if (p === source.target) target = doc;
  }
  return chainFromPool(target, docs);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, message: 'Method not allowed.' });

  const account = await getAccount(req).catch(() => null);
  if (!account || Number(account.is_admin) !== 1) {
    return res.status(401).json({ ok: false, message: 'Only a logged-in administrator can restore a backup.' });
  }

  const body = readJson(req);
  const action = body.action === 'restore' ? 'restore' : 'preview';
  const mode = body.mode === 'replace' ? 'replace' : 'merge';
  const tables = Array.isArray(body.tables) ? body.tables.filter((t) => typeof t === 'string') : null;
  const source = body.source || {};
  const db = adminClient();

  // 1. Rebuild the database as it was at the restore point
  let chain, state;
  try {
    chain = source.kind === 'upload' ? await uploadChain(db, source) : await cloudChain(db, Number(source.logId));
    state = reconstructState(chain);
  } catch (e) {
    return res.status(400).json({ ok: false, message: errText(e) });
  }
  const point = chain[chain.length - 1];
  const info = {
    point: describeDoc(point),
    point_created_at: point.created_at,
    chain: chain.map(describeDoc),
  };

  // 2. Preview: count what would change
  if (action === 'preview') {
    const { data, error } = await db.rpc('ek_restore_apply', { p_data: state, p_mode: mode, p_tables: tables, p_dry_run: true });
    if (error) return res.status(500).json({ ok: false, message: 'Preview failed: ' + error.message });
    return res.status(200).json({ ok: true, ...info, result: data });
  }

  if (body.confirm !== 'RESTORE') return res.status(400).json({ ok: false, message: 'Type RESTORE to confirm.' });

  const runId = randomUUID();
  const now = new Date();
  const who = account.username || 'admin';
  const modeLabel = mode === 'replace' ? 'Replace' : 'Merge';

  // 3. Safety copy of the current database (so this restore can be undone)
  let safetyPath;
  try {
    const snapshot = await snapshotDatabase(db);
    const doc = buildFullDoc(snapshot, { createdAt: now, trigger: 'before-restore', source: process.env.SUPABASE_URL });
    const text = JSON.stringify(doc, null, 2);
    safetyPath = await uploadToCloud(db, 'Full', backupBaseName('Full', now) + '_before-restore', text);
    await insertLogs(db, [{
      run_id: runId, backup_type: 'Full', status: 'Success', destination: 'Cloud',
      location: cloudLocation(safetyPath), storage_path: safetyPath, file_name: safetyPath.split('/').pop(),
      trigger: 'Safety copy before restore', table_count: snapshot.length, row_count: doc.total_rows,
      size_bytes: Buffer.byteLength(text), machine: 'Vercel (cloud)', created_at: now.toISOString(),
      message: `Automatic copy of the database just before a restore by ${who}. Restore this copy to undo that restore.`,
    }]).catch(() => {});
  } catch (e) {
    return res.status(500).json({ ok: false, message: 'The restore was NOT started because the safety copy of the current database could not be saved: ' + errText(e) });
  }

  // 4. Restore (one transaction)
  const restoreLog = {
    run_id: runId, backup_type: 'Restore', destination: 'Database', trigger: `Restore (${modeLabel}) by ${who}`,
    location: 'Supabase database ← ' + info.point, file_name: null, machine: 'Vercel (cloud)',
  };
  const { data, error } = await db.rpc('ek_restore_apply', { p_data: state, p_mode: mode, p_tables: tables, p_dry_run: false });
  if (error) {
    await insertLogs(db, [{ ...restoreLog, status: 'Failed', created_at: new Date().toISOString(),
      message: 'Nothing was changed. ' + error.message }]).catch(() => {});
    return res.status(500).json({ ok: false, message: 'The restore failed and NOTHING was changed: ' + error.message, safety_copy: safetyPath });
  }

  const sum = (k) => (data.tables || []).reduce((n, t) => n + Number(t[k] || 0), 0);
  const added = sum('inserted'), updated = sum('updated'), deleted = sum('deleted');
  await insertLogs(db, [{
    ...restoreLog, status: 'Success', created_at: new Date().toISOString(),
    table_count: (data.tables || []).length, row_count: added + updated + deleted,
    message: `${modeLabel}: ${added} added, ${updated} updated, ${deleted} deleted rows in ${(data.tables || []).length} tables` +
      (chain.length > 1 ? ` (Full + ${chain.length - 1} incremental)` : '') + `. Safety copy: backups/${safetyPath}`,
  }]).catch(() => {});

  if (source.kind === 'upload') await db.storage.from('backups').remove(source.paths).catch(() => {});

  return res.status(200).json({ ok: true, ...info, result: data, added, updated, deleted, safety_copy: safetyPath });
}
