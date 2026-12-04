// E-Kabarangay backup core: no file-system access, so it is shared by
//   * the laptop tools (backup-lib.mjs: Backup button service + daily 5:00 PM task)
//   * the Vercel function api/backup.js (cloud-only fallback when the laptop service is off)
//
// Every function takes a Supabase client created with the service_role key.
import { createHash } from 'node:crypto';

export const CLOUD_BUCKET = 'backups';
export const CLOUD_FOLDER = { Full: 'full', Incremental: 'incremental' };
const PAGE_SIZE = 1000;

export class BackupError extends Error {}

// ---------- names and labels ----------

// Philippine Time (UTC+8), safe for Windows file names: 2026-12-01_17-00-00
export function phStamp(d = new Date()) {
  const p = new Date(d.getTime() + 8 * 3600 * 1000).toISOString();
  return p.slice(0, 10) + '_' + p.slice(11, 19).replace(/:/g, '-');
}

// Base names (without .json) — the exact formats requested:
//   E-Kabarangay_Full Backup_<date>_<time>
//   E-Kabarangay Incremental_Backup_<date>_<time>
export function backupBaseName(type, d = new Date()) {
  return type === 'Full'
    ? `E-Kabarangay_Full Backup_${phStamp(d)}`
    : `E-Kabarangay Incremental_Backup_${phStamp(d)}`;
}

const TRIGGER_LABELS = {
  'backup-button': 'Backup button',
  'backup-button-cloud-only': 'Backup button (laptop service offline)',
  scheduled: 'Daily 5:00 PM schedule',
  'catch-up': 'Daily 5:00 PM schedule (catch-up)',
  manual: 'Manual (command line)',
};
export const triggerLabel = (t) => TRIGGER_LABELS[t] || t || 'Manual';

export const errText = (e) => (e && e.message ? e.message : String(e));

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

export async function snapshotDatabase(db) {
  const tables = await listTables(db);
  const out = [];
  for (const t of tables) out.push({ ...t, rows: await readTable(db, t) });
  return out;
}

// ---------- fingerprints (incremental backups) ----------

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

export function fingerprints(snapshot) {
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

// ---------- backup documents ----------

export function buildFullDoc(snapshot, { createdAt, trigger, source }) {
  const totalRows = snapshot.reduce((n, t) => n + t.rows.length, 0);
  return {
    backup_type: 'full',
    app: 'E-Kabarangay',
    created_at: createdAt.toISOString(),
    created_at_pht: phStamp(createdAt),
    trigger,
    source,
    table_count: snapshot.length,
    total_rows: totalRows,
    tables: Object.fromEntries(snapshot.map((t) => [t.name, { primary_key: t.pk, row_count: t.rows.length, rows: t.rows }])),
  };
}

// prev = state saved by the previous backup ({ backup_type, created_at, file, tables: fingerprints }) or null
export function buildIncrementalDoc(snapshot, prev, { createdAt, trigger, source }) {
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
  for (const name of Object.keys(prevTables)) {
    if (!snapshot.some((t) => t.name === name)) tables[name] = { table_dropped: true };
  }
  return {
    backup_type: 'incremental',
    app: 'E-Kabarangay',
    created_at: createdAt.toISOString(),
    created_at_pht: phStamp(createdAt),
    trigger,
    source,
    // when there is no earlier backup, this file holds every row (baseline)
    baseline: !prev,
    since: prev ? { backup_type: prev.backup_type, created_at: prev.created_at, file: prev.file } : null,
    changed_rows: changed,
    deleted_rows: deleted,
    tables,
  };
}

// ---------- cloud copy (Supabase Storage, private bucket "backups") ----------

export async function uploadToCloud(db, type, baseName, text) {
  const folder = CLOUD_FOLDER[type];
  const body = new Blob([text], { type: 'application/json' });
  for (let i = 1; i <= 5; i++) {
    const objectPath = `${folder}/${baseName}${i > 1 ? '_' + i : ''}.json`;
    const { error } = await db.storage.from(CLOUD_BUCKET).upload(objectPath, body, { contentType: 'application/json', upsert: false });
    if (!error) return objectPath;
    const exists = /exist|duplicate/i.test(error.message || '') || String(error.statusCode) === '409';
    if (!exists) throw new BackupError('Cloud upload failed: ' + error.message);
  }
  throw new BackupError('Cloud upload failed: a file with that name already exists.');
}

export const cloudLocation = (objectPath) => `Supabase Storage › ${CLOUD_BUCKET}/${objectPath}`;

// ---------- restore ----------

export async function downloadCloudDoc(db, objectPath) {
  const { data, error } = await db.storage.from(CLOUD_BUCKET).download(objectPath);
  if (error) throw new BackupError(`Cannot download "${objectPath}" from the cloud: ${error.message || error}`);
  try {
    return JSON.parse(await data.text());
  } catch {
    throw new BackupError(`"${objectPath}" is not a valid E-Kabarangay backup file.`);
  }
}

export function isBaseDoc(doc) {
  return doc && (doc.backup_type === 'full' || (doc.backup_type === 'incremental' && doc.baseline));
}

export function validateDoc(doc, label) {
  if (!doc || doc.app !== 'E-Kabarangay' || !['full', 'incremental'].includes(doc.backup_type) || !doc.created_at || typeof doc.tables !== 'object') {
    throw new BackupError(`${label} is not an E-Kabarangay backup file.`);
  }
}

// Builds the restore chain ending at `target` from a pool of backup documents:
// the target, then the backup named in its "since", and so on, back to a Full backup.
export function chainFromPool(target, pool) {
  const byTime = new Map(pool.map((d) => [d.created_at, d]));
  const chain = [target];
  let cur = target;
  for (let i = 0; i < 1000 && !isBaseDoc(cur); i++) {
    const prevAt = cur.since && cur.since.created_at;
    const prev = prevAt && byTime.get(prevAt);
    if (!prev) {
      throw new BackupError('This incremental backup needs the backup made before it' +
        (prevAt ? ` (${phStamp(new Date(prevAt))} PHT)` : '') + ', which was not found. Choose a Full backup, or include all backups from the last Full backup up to this one.');
    }
    chain.unshift(prev);
    cur = prev;
  }
  if (!isBaseDoc(chain[0])) throw new BackupError('Could not find the Full backup this restore point is based on.');
  return chain;
}

// State of every table at the restore point: { table: [rows] }
export function reconstructState(chain) {
  const tables = {};
  for (const doc of chain) {
    if (doc.backup_type === 'full') {
      for (const [name, t] of Object.entries(doc.tables)) {
        const m = new Map();
        for (const row of t.rows || []) m.set(rowKey({ pk: t.primary_key || [] }, row, sha1(stableStringify(row))), row);
        tables[name] = { pk: t.primary_key || [], rows: m };
      }
      continue;
    }
    for (const [name, t] of Object.entries(doc.tables)) {
      if (t.table_dropped) { delete tables[name]; continue; }
      const pk = t.primary_key || [];
      const entry = tables[name] || (tables[name] = { pk, rows: new Map() });
      for (const row of t.upserted || []) entry.rows.set(rowKey({ pk }, row, sha1(stableStringify(row))), row);
      for (const k of t.deleted_keys || []) entry.rows.delete(Array.isArray(k) ? JSON.stringify(k) : 'h:' + k.row_hash);
    }
  }
  return Object.fromEntries(Object.entries(tables).map(([n, t]) => [n, [...t.rows.values()]]));
}

export function describeDoc(doc) {
  return `${doc.backup_type === 'full' ? 'Full' : 'Incremental'} backup of ${phStamp(new Date(doc.created_at))} PHT`;
}

// ---------- Backup Logs ----------

export async function insertLogs(db, rows) {
  if (!rows.length) return;
  const { error } = await db.from('backup_logs').insert(rows);
  if (error) throw new BackupError('Cannot write backup log: ' + error.message);
}
