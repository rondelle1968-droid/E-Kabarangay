// E-Kabarangay database backup — laptop side (not Vercel).
//
// Every backup is saved to TWO destinations and each one is recorded in Backup Logs:
//   1. Local Laptop  C:\E-kabarangay_Backup\Full Backup\E-Kabarangay_Full Backup_<date>_<time>.json
//                    C:\E-kabarangay_Backup\Incremental Backup\E-Kabarangay Incremental_Backup_<date>_<time>.json
//   2. Cloud         Supabase Storage, private bucket "backups" (full/ and incremental/)
// Dates/times in file names are Philippine Time (UTC+8).
//
// A small state file (row fingerprints of the last backup) lets the next incremental
// backup contain only rows added, changed or deleted since then.
// Log rows that cannot be sent (no internet) wait in .state\pending-logs.json and
// are sent with the next backup or when the service starts.
//
// Credentials come from cloud/.env.local (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY).
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { promises as fs, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BackupError, backupBaseName, buildFullDoc, buildIncrementalDoc, cloudLocation, errText,
  fingerprints, insertLogs, snapshotDatabase, triggerLabel, uploadToCloud,
} from './backup-core.mjs';

export { BackupError };

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CLOUD_DIR = path.resolve(HERE, '..', '..');

// ---------- configuration ----------

function loadEnvFile(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    process.env[m[1]] = v;
  }
}
loadEnvFile(path.join(CLOUD_DIR, '.env.local'));
loadEnvFile(path.join(CLOUD_DIR, '.env'));

export const BACKUP_ROOT = process.env.EK_BACKUP_ROOT || 'C:\\E-kabarangay_Backup';
export const FULL_DIR = path.join(BACKUP_ROOT, 'Full Backup');
export const INCREMENTAL_DIR = path.join(BACKUP_ROOT, 'Incremental Backup');
const LOCAL_DIR = { Full: FULL_DIR, Incremental: INCREMENTAL_DIR };
const STATE_DIR = path.join(BACKUP_ROOT, '.state');
const STATE_FILE = path.join(STATE_DIR, 'last-backup-state.json');
const PENDING_LOGS_FILE = path.join(STATE_DIR, 'pending-logs.json');
const LOG_FILE = path.join(BACKUP_ROOT, 'backup.log');
const MACHINE = os.hostname();

export function supabaseAdmin() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new BackupError('SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing. Put them in ' + path.join(CLOUD_DIR, '.env.local') + '.');
  }
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

// ---------- folders, logging ----------

export async function ensureWritableDir(dir) {
  try {
    await fs.mkdir(dir, { recursive: true });
  } catch (e) {
    throw new BackupError(`Cannot create folder "${dir}": ${describeFsError(e)}`);
  }
  const probe = path.join(dir, `.write-test-${process.pid}-${Date.now()}`);
  try {
    await fs.writeFile(probe, 'ok');
    await fs.unlink(probe);
  } catch (e) {
    throw new BackupError(`Cannot write to folder "${dir}": ${describeFsError(e)}`);
  }
}

export async function ensureAllDirs() {
  await ensureWritableDir(BACKUP_ROOT);
  await ensureWritableDir(FULL_DIR);
  await ensureWritableDir(INCREMENTAL_DIR);
  await ensureWritableDir(STATE_DIR);
}

function describeFsError(e) {
  switch (e && e.code) {
    case 'EACCES':
    case 'EPERM': return 'permission denied';
    case 'ENOSPC': return 'the disk is full';
    case 'EROFS': return 'the drive is read-only';
    case 'ENOENT': return 'the drive or path does not exist';
    case 'ENOTDIR': return 'a file with that name is in the way';
    default: return errText(e);
  }
}

export async function log(message) {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  process.stdout.write(line);
  try {
    await fs.mkdir(BACKUP_ROOT, { recursive: true });
    await fs.appendFile(LOG_FILE, line);
  } catch { /* logging must never break a backup */ }
}

// Writes via a temp file + rename so a crash never leaves a half-written backup.
async function writeFileAtomic(file, text) {
  const tmp = file + '.tmp';
  try {
    await fs.writeFile(tmp, text, 'utf8');
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.unlink(tmp).catch(() => {});
    throw new BackupError(`Cannot save "${file}": ${describeFsError(e)}`);
  }
}

async function uniqueLocalPath(dir, base) {
  let file = path.join(dir, base + '.json');
  for (let i = 2; existsSync(file); i++) file = path.join(dir, `${base}_${i}.json`);
  return file;
}

// Sends log rows to the Backup Logs table. Rows that cannot be sent are kept on disk
// and retried next time, so offline runs still show up in Backup Logs later.
export async function recordLogs(rows) {
  let pending = [];
  try { pending = JSON.parse(await fs.readFile(PENDING_LOGS_FILE, 'utf8')); } catch { /* none */ }
  const all = [...pending, ...rows];
  if (!all.length) return;
  try {
    await insertLogs(supabaseAdmin(), all);
    if (pending.length) {
      await fs.unlink(PENDING_LOGS_FILE).catch(() => {});
      await log(`Sent ${pending.length} delayed Backup Log entr${pending.length === 1 ? 'y' : 'ies'}.`);
    }
  } catch (e) {
    try {
      await fs.mkdir(STATE_DIR, { recursive: true });
      await fs.writeFile(PENDING_LOGS_FILE, JSON.stringify(all));
    } catch { /* nothing more we can do */ }
    await log('WARNING: Backup Logs could not be updated now, will retry next time (' + errText(e) + ').');
  }
}

async function readState() {
  try {
    return JSON.parse(await fs.readFile(STATE_FILE, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    await log('WARNING: backup state file is unreadable, the next incremental backup will contain all rows (' + e.message + ').');
    return null;
  }
}

// ---------- backups ----------

async function runBackup(type, trigger, note = '') {
  const runId = randomUUID();
  const createdAt = new Date();
  const baseName = backupBaseName(type, createdAt);
  const common = { run_id: runId, backup_type: type, trigger: triggerLabel(trigger), machine: MACHINE, created_at: createdAt.toISOString() };
  const localRow = (r) => ({ ...common, destination: 'Local Laptop', ...r });
  const cloudRow = (r) => ({ ...common, destination: 'Cloud', ...r });

  // 1. Read the database
  let db, snapshot, prev = null;
  try {
    db = supabaseAdmin();
    if (type === 'Incremental') prev = await readState();
    snapshot = await snapshotDatabase(db);
  } catch (e) {
    const message = 'Could not read the database: ' + errText(e);
    await recordLogs([
      localRow({ status: 'Failed', location: LOCAL_DIR[type], message }),
      cloudRow({ status: 'Failed', location: 'Supabase Storage › backups', message }),
    ]);
    throw new BackupError(message);
  }

  const meta = { createdAt, trigger, source: process.env.SUPABASE_URL };
  const doc = type === 'Full' ? buildFullDoc(snapshot, meta) : buildIncrementalDoc(snapshot, prev, meta);
  const text = JSON.stringify(doc, null, 2);
  const size = Buffer.byteLength(text);
  const tableCount = snapshot.length;
  const rowCount = type === 'Full' ? doc.total_rows : doc.changed_rows + doc.deleted_rows;
  const stats = { table_count: tableCount, row_count: rowCount, size_bytes: size };

  // 2. Local Laptop copy
  const local = {};
  try {
    await ensureAllDirs();
    local.file = await uniqueLocalPath(LOCAL_DIR[type], baseName);
    await writeFileAtomic(local.file, text);
    local.ok = true;
  } catch (e) {
    local.ok = false;
    local.message = errText(e);
  }

  // 3. Cloud copy (Supabase Storage)
  const cloud = {};
  try {
    cloud.path = await uploadToCloud(db, type, baseName, text);
    cloud.ok = true;
  } catch (e) {
    cloud.ok = false;
    cloud.message = errText(e);
  }

  // 4. Remember what was backed up, for the next incremental backup
  if (local.ok || cloud.ok) {
    try {
      await fs.mkdir(STATE_DIR, { recursive: true });
      await writeFileAtomic(STATE_FILE, JSON.stringify({
        backup_type: type.toLowerCase(), created_at: createdAt.toISOString(),
        file: local.ok ? local.file : cloud.path, tables: fingerprints(snapshot),
      }));
    } catch (e) {
      await log('WARNING: could not save backup state (' + errText(e) + ').');
    }
  }

  const extra = type === 'Incremental'
    ? ` ${doc.changed_rows} added/changed, ${doc.deleted_rows} deleted rows${doc.baseline ? ' (baseline: no earlier backup)' : ''}.`
    : ` ${tableCount} tables, ${rowCount} rows.`;

  await recordLogs([
    local.ok
      ? localRow({ status: 'Success', location: local.file, file_name: path.basename(local.file), ...stats, message: (note ? note + ' ' : '') + extra.trim() })
      : localRow({ status: 'Failed', location: LOCAL_DIR[type], file_name: baseName + '.json', message: local.message }),
    cloud.ok
      ? cloudRow({ status: 'Success', location: cloudLocation(cloud.path), storage_path: cloud.path, file_name: path.basename(cloud.path), ...stats, message: (note ? note + ' ' : '') + extra.trim() })
      : cloudRow({ status: 'Failed', location: 'Supabase Storage › backups', file_name: baseName + '.json', message: cloud.message }),
  ]);

  const label = `${type.toUpperCase()} backup (${trigger}):`;
  await log(`${label} local ${local.ok ? 'OK -> ' + local.file : 'FAILED: ' + local.message}; cloud ${cloud.ok ? 'OK -> ' + cloud.path : 'FAILED: ' + cloud.message};${extra}`);

  if (!local.ok && !cloud.ok) throw new BackupError(`Local copy: ${local.message}\nCloud copy: ${cloud.message}`);
  return {
    file: local.ok ? local.file : null,
    local, cloud,
    tables: tableCount, rows: rowCount,
    changed: doc.changed_rows, deleted: doc.deleted_rows, baseline: doc.baseline,
  };
}

export const runFullBackup = ({ trigger = 'manual' } = {}) => runBackup('Full', trigger);
export const runIncrementalBackup = ({ trigger = 'scheduled', note = '' } = {}) => runBackup('Incremental', trigger, note);

// ---------- daily 5:00 PM PHT incremental, with catch-up ----------
//
// The daily incremental belongs to the most recent 5:00 PM Philippine Time ("slot").
// If the laptop was off/asleep or offline at 5:00 PM, the backup runs as soon as the laptop
// is on AND the internet works again (e.g. 7:30 PM, or 10:00 AM the next day).
// Called every minute by the backup service, and by Task Scheduler (5:00 PM, log-on, wake-up).
// A lock file and the "last done slot" record make sure each slot is backed up only once.

const SCHEDULE_FILE = path.join(STATE_DIR, 'schedule.json');
const LOCK_FILE = path.join(STATE_DIR, 'incremental.lock');
const SLOT_HOUR_PHT = 17;
const PHT_MS = 8 * 3600 * 1000;
const ON_TIME_MINUTES = 15; // started within 15 min of 5:00 PM = "on time", later = catch-up

export function currentSlot(now = new Date()) {
  const ph = new Date(now.getTime() + PHT_MS);
  let slot = Date.UTC(ph.getUTCFullYear(), ph.getUTCMonth(), ph.getUTCDate(), SLOT_HOUR_PHT) - PHT_MS;
  if (slot > now.getTime()) slot -= 24 * 3600 * 1000;
  return new Date(slot);
}

async function lastDoneSlot() {
  try {
    const s = JSON.parse(await fs.readFile(SCHEDULE_FILE, 'utf8'));
    return s.last_slot ? new Date(s.last_slot) : null;
  } catch { return null; }
}

export async function isIncrementalDue(now = new Date()) {
  const done = await lastDoneSlot();
  return !done || done.getTime() < currentSlot(now).getTime();
}

// true when Supabase can be reached (any HTTP answer counts)
export async function isOnline() {
  const url = process.env.SUPABASE_URL;
  if (!url) return false;
  try {
    await fetch(url.replace(/\/$/, '') + '/auth/v1/health', {
      headers: { apikey: process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '' },
      signal: AbortSignal.timeout(8000),
    });
    return true;
  } catch { return false; }
}

async function acquireLock() {
  await fs.mkdir(STATE_DIR, { recursive: true });
  try {
    const h = await fs.open(LOCK_FILE, 'wx');
    await h.writeFile(String(process.pid));
    await h.close();
    return true;
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    try {
      const st = await fs.stat(LOCK_FILE);
      if (Date.now() - st.mtimeMs > 30 * 60 * 1000) { // stale lock (crashed run)
        await fs.unlink(LOCK_FILE).catch(() => {});
        return acquireLock();
      }
    } catch { /* lock vanished meanwhile */ }
    return false;
  }
}

const phLabel = (d) => {
  const p = new Date(d.getTime() + PHT_MS).toISOString();
  return p.slice(0, 10) + ' 5:00 PM PHT';
};

// Runs the daily incremental if its 5:00 PM slot has not been backed up yet.
// Returns { status: 'not-due' | 'offline' | 'busy' | 'done' | 'failed', ... }
export async function runDueIncremental({ source = 'service' } = {}) {
  const now = new Date();
  if (!(await isIncrementalDue(now))) return { status: 'not-due' };
  if (!(await isOnline())) return { status: 'offline' };
  if (!(await acquireLock())) return { status: 'busy' };
  try {
    if (!(await isIncrementalDue(new Date()))) return { status: 'not-due' }; // done by another runner meanwhile
    const slot = currentSlot(new Date());
    const late = Date.now() - slot.getTime() > ON_TIME_MINUTES * 60 * 1000;
    const trigger = late ? 'catch-up' : 'scheduled';
    const note = late ? `Catch-up for the missed ${phLabel(slot)} backup (laptop was off, asleep or offline at 5:00 PM).` : '';
    try {
      const r = await runIncrementalBackup({ trigger, note });
      await writeFileAtomic(SCHEDULE_FILE, JSON.stringify({ last_slot: slot.toISOString(), done_at: new Date().toISOString(), trigger, source }));
      return { status: 'done', slot, trigger, ...r };
    } catch (e) {
      return { status: 'failed', slot, message: errText(e) };
    }
  } finally {
    await fs.unlink(LOCK_FILE).catch(() => {});
  }
}
