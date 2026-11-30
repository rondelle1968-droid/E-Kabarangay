// E-Kabarangay database backup (runs on the barangay PC, not on Vercel).
//
//   Full backup         -> C:\E-kabarangay_Backup\Full Backup\ekabarangay_full_<date>_<time>.json
//   Incremental backup  -> C:\E-kabarangay_Backup\Incremental Backup\ekabarangay_incremental_<date>_<time>.json
//
// Every backup also refreshes a small state file (row fingerprints of the last
// backup) so the next incremental backup contains only rows that were added,
// changed or deleted since then.
//
// Credentials come from cloud/.env.local (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY).
import { createClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import { promises as fs, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
const STATE_DIR = path.join(BACKUP_ROOT, '.state');
const STATE_FILE = path.join(STATE_DIR, 'last-backup-state.json');
const LOG_FILE = path.join(BACKUP_ROOT, 'backup.log');

const PAGE_SIZE = 1000;

export function supabaseAdmin() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new BackupError('SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing. Put them in ' + path.join(CLOUD_DIR, '.env.local') + '.');
  }
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export class BackupError extends Error {}

// ---------- folders, logging ----------

// Creates the folder (and parents) and checks that files can be written there.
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
    default: return e && e.message ? e.message : String(e);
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

// ---------- reading the database ----------

async function listTables(db) {
  const { data, error } = await db.rpc('ek_backup_catalog');
  if (error) throw new BackupError('Cannot list database tables: ' + error.message);
  if (!data || !data.length) throw new BackupError('The database returned no tables to back up.');
  return data.map((t) => ({ name: t.table_name, pk: t.pk_columns || [] }));
}

async function readTable(db, table) {
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    let q = db.from(table.name).select('*').range(from, from + PAGE_SIZE - 1);
    for (const col of table.pk) q = q.order(col, { ascending: true });
    const { data, error } = await q;
    if (error) throw new BackupError(`Cannot read table "${table.name}": ${error.message}`);
    rows.push(...data);
    if (data.length < PAGE_SIZE) break;
  }
  return rows;
}

export async function snapshotDatabase() {
  const db = supabaseAdmin();
  const tables = await listTables(db);
  const out = [];
  for (const t of tables) out.push({ ...t, rows: await readTable(db, t) });
  return out;
}

// ---------- fingerprints for incremental backups ----------

const sha1 = (s) => createHash('sha1').update(s).digest('hex');

function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
}

// Row key: primary key values, or (no primary key) the row's own hash.
function rowKey(table, row, hash) {
  return table.pk.length ? JSON.stringify(table.pk.map((c) => row[c])) : 'h:' + hash;
}

function fingerprints(snapshot) {
  const state = {};
  for (const t of snapshot) {
    const m = {};
    for (const row of t.rows) {
      const h = sha1(stableStringify(row));
      m[rowKey(t, row, h)] = h;
    }
    state[t.name] = m;
  }
  return state;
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

function stamp(d = new Date()) {
  // Philippine time (UTC+8) for the file name, e.g. 2026-11-30_170000
  const p = new Date(d.getTime() + 8 * 3600 * 1000).toISOString();
  return p.slice(0, 10) + '_' + p.slice(11, 19).replace(/:/g, '');
}

async function uniquePath(dir, base) {
  let file = path.join(dir, base + '.json');
  for (let i = 2; existsSync(file); i++) file = path.join(dir, `${base}_${i}.json`);
  return file;
}

export async function runFullBackup({ trigger = 'manual' } = {}) {
  await ensureAllDirs();
  const createdAt = new Date();
  const snapshot = await snapshotDatabase();
  const file = await uniquePath(FULL_DIR, 'ekabarangay_full_' + stamp(createdAt));
  const totalRows = snapshot.reduce((n, t) => n + t.rows.length, 0);
  const doc = {
    backup_type: 'full',
    app: 'E-Kabarangay',
    created_at: createdAt.toISOString(),
    trigger,
    source: process.env.SUPABASE_URL,
    table_count: snapshot.length,
    total_rows: totalRows,
    tables: Object.fromEntries(snapshot.map((t) => [t.name, { primary_key: t.pk, row_count: t.rows.length, rows: t.rows }])),
  };
  await writeFileAtomic(file, JSON.stringify(doc, null, 2));
  await saveState(snapshot, 'full', createdAt, file);
  await log(`FULL backup OK (${trigger}): ${snapshot.length} tables, ${totalRows} rows -> ${file}`);
  return { file, tables: snapshot.length, rows: totalRows };
}

export async function runIncrementalBackup({ trigger = 'scheduled' } = {}) {
  await ensureAllDirs();
  const createdAt = new Date();
  const prev = await readState();
  const snapshot = await snapshotDatabase();
  const prevTables = (prev && prev.tables) || {};

  const tables = {};
  let changed = 0, deleted = 0;
  for (const t of snapshot) {
    const before = prevTables[t.name] || {};
    const seen = new Set();
    const upserted = [];
    for (const row of t.rows) {
      const h = sha1(stableStringify(row));
      const k = rowKey(t, row, h);
      seen.add(k);
      if (before[k] !== h) upserted.push(row);
    }
    const removed = Object.keys(before).filter((k) => !seen.has(k)).map((k) => (k.startsWith('h:') ? { row_hash: k.slice(2) } : JSON.parse(k)));
    if (upserted.length || removed.length) {
      tables[t.name] = { primary_key: t.pk, upserted, deleted_keys: removed };
      changed += upserted.length;
      deleted += removed.length;
    }
  }
  // tables that no longer exist
  for (const name of Object.keys(prevTables)) {
    if (!snapshot.some((t) => t.name === name)) tables[name] = { table_dropped: true };
  }

  const file = await uniquePath(INCREMENTAL_DIR, 'ekabarangay_incremental_' + stamp(createdAt));
  const doc = {
    backup_type: 'incremental',
    app: 'E-Kabarangay',
    created_at: createdAt.toISOString(),
    trigger,
    source: process.env.SUPABASE_URL,
    // when there is no earlier backup, this file holds every row (baseline)
    baseline: !prev,
    since: prev ? { backup_type: prev.backup_type, created_at: prev.created_at, file: prev.file } : null,
    changed_rows: changed,
    deleted_rows: deleted,
    tables,
  };
  await writeFileAtomic(file, JSON.stringify(doc, null, 2));
  await saveState(snapshot, 'incremental', createdAt, file);
  await log(`INCREMENTAL backup OK (${trigger}): ${changed} added/changed, ${deleted} deleted rows${prev ? '' : ' (baseline: no earlier backup)'} -> ${file}`);
  return { file, changed, deleted, baseline: !prev };
}

async function saveState(snapshot, type, createdAt, file) {
  const state = { backup_type: type, created_at: createdAt.toISOString(), file, tables: fingerprints(snapshot) };
  await writeFileAtomic(STATE_FILE, JSON.stringify(state));
}
