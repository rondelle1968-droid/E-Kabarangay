// Restore tool, opened from the Backup Logs window (js/admin-backup-logs.js).
//
//   EKRestore.openCloud(logRow)   restore from a Cloud copy listed in Backup Logs
//   EKRestore.openLocal(logRow?)  restore from backup files on this laptop (C:\E-kabarangay_Backup\...)
//
// Steps: choose restore point -> preview (what will be added / updated / deleted per table)
// -> choose Merge or Replace and tables -> type RESTORE -> /api/restore.
// The server first saves a safety copy of the current database to the cloud, then restores
// everything in one transaction (all or nothing).
(function () {
  'use strict';
  const esc = (v) => (window.EK && EK.esc ? EK.esc(v) : String(v == null ? '' : v));
  const phFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila', month: 'short', day: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
  });
  const ph = (v) => phFmt.format(new Date(v)) + ' PHT';
  const TABLE_LABELS = {
    accounts: 'Accounts', residents: 'Residents', address: 'Addresses', household_info: 'Household info',
    households: 'Households', family_groups: 'Family groups', document_requests: 'Document requests',
    document_logs: 'Document logs', admin_archived_request: 'Archived requests (admin)',
    archived_requests: 'Archived requests (resident)', archived_residents: 'Archived residents',
    archived_announcements: 'Archived announcements', announcements: 'Announcements', comments: 'Comments',
    notifications: 'Notifications', audit_logs: 'Tracking / audit logs',
  };

  let root, st = null;

  function build() {
    root = document.createElement('div');
    root.className = 'bl-overlay rs-overlay';
    root.hidden = true;
    root.innerHTML =
      '<div class="bl-card rs-card" role="dialog" aria-modal="true" aria-labelledby="rs-title">' +
        '<div class="bl-head rs-head">' +
          '<div class="bl-head-icon"><i class="fas fa-clock-rotate-left"></i></div>' +
          '<div class="bl-head-text"><h2 id="rs-title">Restore database</h2><p>Bring the database back to how it was at a backup</p></div>' +
          '<button type="button" class="bl-close rs-close" aria-label="Close"><i class="fas fa-xmark"></i></button>' +
        '</div>' +
        '<div class="rs-body"></div>' +
      '</div>';
    document.body.appendChild(root);
    root.querySelector('.rs-close').addEventListener('click', close);
    root.addEventListener('click', (e) => { if (e.target === root) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isOpen()) close(); });
  }

  function isOpen() { return !!root && !root.hidden; }

  function show() {
    if (!root) build();
    root.hidden = false;
    requestAnimationFrame(() => root.classList.add('is-open'));
  }

  function close() {
    if (!root || (st && st.busy)) return;
    root.classList.remove('is-open');
    setTimeout(() => { root.hidden = true; }, 180);
    if (st && st.uploaded && !st.done) cleanupUploads(st.uploaded);
    st = null;
  }

  const body = () => root.querySelector('.rs-body');

  function setBody(html) { body().innerHTML = html; body().scrollTop = 0; }

  function loading(text) {
    setBody('<div class="bl-empty"><i class="fas fa-spinner fa-spin"></i> ' + esc(text) + '</div>');
  }

  function errorBox(msg, retry) {
    setBody('<div class="rs-msg rs-msg-bad"><i class="fas fa-triangle-exclamation"></i><div>' + esc(msg).replace(/\n/g, '<br>') + '</div></div>' +
      '<div class="rs-actions"><button type="button" class="rs-btn" data-act="close">Close</button>' +
      (retry ? '<button type="button" class="rs-btn rs-btn-primary" data-act="retry">Try again</button>' : '') + '</div>');
    body().querySelector('[data-act="close"]').onclick = close;
    if (retry) body().querySelector('[data-act="retry"]').onclick = retry;
  }

  async function token() {
    const { data: { session } } = await EK.sb.auth.getSession();
    if (!session) throw new Error('Your session has expired. Please log in again.');
    return session.access_token;
  }

  async function callApi(payload) {
    const res = await fetch('/api/restore', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + (await token()), 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    let data = null;
    try { data = await res.json(); } catch { /* not json */ }
    if (!res.ok || !data || !data.ok) throw new Error((data && data.message) || ('Server error (HTTP ' + res.status + ').'));
    return data;
  }

  // ---------- source: cloud ----------
  function openCloud(row) {
    show();
    st = { source: { kind: 'cloud', logId: row.id }, mode: 'merge', busy: false };
    preview();
  }

  // ---------- source: laptop files ----------
  function openLocal(row) {
    show();
    st = { mode: 'merge', busy: false, files: [] };
    const hint = row && row.location
      ? '<div class="rs-msg rs-msg-info"><i class="fas fa-circle-info"></i><div>Select this file: <code>' + esc(row.location) + '</code>' +
        (row.backup_type === 'Incremental' ? '<br>Because it is an <b>incremental</b> backup, also select the last <b>Full</b> backup before it and every incremental backup in between (selecting all files is fine).' : '') + '</div></div>'
      : '';
    setBody(
      '<h3 class="rs-h">1. Choose backup files from this laptop</h3>' + hint +
      '<p class="rs-p">Open <code>C:\\E-kabarangay_Backup\\Full Backup</code> (and <code>Incremental Backup</code> if needed) and select the files. ' +
      'You can select several files at once (Ctrl+A); you will choose the exact restore point next. Files are only read for this restore.</p>' +
      '<label class="rs-drop"><input type="file" accept=".json,application/json" multiple hidden>' +
        '<i class="fas fa-file-arrow-up"></i><b>Click to choose backup files</b><span>E-Kabarangay_Full Backup_... / E-Kabarangay Incremental_Backup_... (.json)</span></label>' +
      '<div class="rs-files"></div>' +
      '<div class="rs-actions"><button type="button" class="rs-btn" data-act="close">Cancel</button>' +
      '<button type="button" class="rs-btn rs-btn-primary" data-act="next" disabled>Continue <i class="fas fa-arrow-right"></i></button></div>');
    body().querySelector('[data-act="close"]').onclick = close;
    body().querySelector('input[type=file]').addEventListener('change', (e) => readFiles(e.target.files));
    body().querySelector('[data-act="next"]').onclick = uploadAndPreview;
  }

  function isBase(d) { return d.backup_type === 'full' || (d.backup_type === 'incremental' && d.baseline); }

  function chainFor(doc, docs) {
    const byTime = new Map(docs.map((d) => [d.doc.created_at, d]));
    const chain = [byTime.get(doc.created_at)];
    let cur = doc;
    for (let i = 0; i < 1000 && !isBase(cur); i++) {
      const prev = cur.since && byTime.get(cur.since.created_at);
      if (!prev) return null;
      chain.unshift(prev);
      cur = prev.doc;
    }
    return isBase(cur) ? chain : null;
  }

  async function readFiles(fileList) {
    const box = body().querySelector('.rs-files');
    box.innerHTML = '<div class="bl-empty"><i class="fas fa-spinner fa-spin"></i> Reading files...</div>';
    const docs = [], bad = [];
    for (const f of fileList) {
      try {
        const doc = JSON.parse(await f.text());
        if (doc.app !== 'E-Kabarangay' || !['full', 'incremental'].includes(doc.backup_type) || !doc.created_at || typeof doc.tables !== 'object') throw new Error();
        docs.push({ file: f, doc });
      } catch { bad.push(f.name); }
    }
    docs.sort((a, b) => (a.doc.created_at < b.doc.created_at ? 1 : -1));
    st.files = docs;
    let firstOk = -1;
    const items = docs.map((d, i) => {
      const chain = chainFor(d.doc, docs);
      d.chain = chain;
      if (chain && firstOk < 0) firstOk = i;
      const type = d.doc.backup_type === 'full' ? 'Full' : 'Incremental';
      return '<label class="rs-file' + (chain ? '' : ' is-off') + '"><input type="radio" name="rs-point" value="' + i + '"' + (chain ? '' : ' disabled') + '>' +
        '<span class="bl-type bl-type-' + (type === 'Full' ? 'full' : 'inc') + '">' + type + '</span>' +
        '<span class="rs-file-main"><b>' + esc(ph(d.doc.created_at)) + '</b><small>' + esc(d.file.name) + '</small></span>' +
        '<span class="rs-file-note">' + (chain ? (chain.length > 1 ? 'Full + ' + (chain.length - 1) + ' incremental' : '') : 'Missing earlier backup files') + '</span></label>';
    }).join('');
    box.innerHTML =
      (docs.length ? '<h3 class="rs-h">2. Choose the restore point</h3><div class="rs-file-list">' + items + '</div>' : '') +
      (bad.length ? '<div class="rs-msg rs-msg-warn"><i class="fas fa-triangle-exclamation"></i><div>Not E-Kabarangay backup files (ignored): ' + esc(bad.join(', ')) + '</div></div>' : '') +
      (!docs.length ? '<div class="rs-msg rs-msg-bad"><i class="fas fa-triangle-exclamation"></i><div>No backup files were selected.</div></div>' : '');
    const next = body().querySelector('[data-act="next"]');
    box.querySelectorAll('input[name="rs-point"]').forEach((r) => r.addEventListener('change', () => { next.disabled = false; }));
    if (firstOk >= 0) { box.querySelector('input[value="' + firstOk + '"]').checked = true; next.disabled = false; }
    else next.disabled = true;
  }

  async function uploadAndPreview() {
    const sel = body().querySelector('input[name="rs-point"]:checked');
    if (!sel) return;
    const target = st.files[Number(sel.value)];
    loading('Preparing the backup files...');
    try {
      const folder = 'restore-uploads/' + (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2));
      const paths = [];
      let targetPath = null;
      for (let i = 0; i < target.chain.length; i++) {
        const d = target.chain[i];
        const p = folder + '/' + String(i + 1).padStart(3, '0') + '.json';
        const { error } = await EK.sb.storage.from('backups').upload(p, d.file, { contentType: 'application/json', upsert: false });
        if (error) throw new Error('Could not read "' + d.file.name + '": ' + error.message);
        paths.push(p);
        if (d === target) targetPath = p;
      }
      st.uploaded = paths;
      st.source = { kind: 'upload', target: targetPath, paths };
      preview();
    } catch (e) {
      errorBox(e.message || String(e), () => openLocal(null));
    }
  }

  async function cleanupUploads(paths) {
    try { await EK.sb.storage.from('backups').remove(paths); } catch { /* server cleans up after a restore */ }
  }

  // ---------- preview ----------
  async function preview() {
    loading('Comparing the backup with the current database...');
    try {
      st.preview = await callApi({ action: 'preview', source: st.source, mode: 'replace', tables: null });
      st.selected = new Set(st.preview.result.tables.map((t) => t.table));
      renderPreview();
    } catch (e) {
      errorBox(e.message || String(e), preview);
    }
  }

  function renderPreview() {
    const p = st.preview;
    const tables = p.result.tables;
    const replace = st.mode === 'replace';
    const rowsHtml = tables.map((t) => {
      const del = replace ? t.to_delete : 0;
      const changes = t.to_insert + t.to_update + del;
      return '<tr class="' + (changes ? '' : 'rs-nochange') + '">' +
        '<td><input type="checkbox" data-t="' + esc(t.table) + '"' + (st.selected.has(t.table) ? ' checked' : '') + '></td>' +
        '<td><b>' + esc(TABLE_LABELS[t.table] || t.table) + '</b><small>' + esc(t.table) + '</small></td>' +
        '<td class="num">' + t.backup_rows + '</td><td class="num">' + t.current_rows + '</td>' +
        '<td class="num ' + (t.to_insert ? 'rs-add' : '') + '">' + (t.to_insert ? '+' + t.to_insert : '0') + '</td>' +
        '<td class="num ' + (t.to_update ? 'rs-upd' : '') + '">' + t.to_update + '</td>' +
        '<td class="num ' + (del ? 'rs-del' : '') + '">' + (replace ? (del ? '−' + del : '0') + (t.protected_admins ? ' <small title="Administrator accounts are never deleted">(' + t.protected_admins + ' admin kept)</small>' : '') : '<span class="rs-muted">kept</span>') + '</td>' +
        '</tr>';
    }).join('');

    const sel = tables.filter((t) => st.selected.has(t.table));
    const tot = (k) => sel.reduce((n, t) => n + (k === 'to_delete' && !replace ? 0 : t[k]), 0);
    const totalChanges = tot('to_insert') + tot('to_update') + tot('to_delete');

    setBody(
      '<div class="rs-point"><i class="fas fa-flag-checkered"></i><div><span>Restore point</span><b>' + esc(ph(p.point_created_at)) + '</b>' +
        '<small>' + esc(p.chain.length > 1 ? 'Full backup + ' + (p.chain.length - 1) + ' incremental backup(s) applied in order' : p.point.split(' of ')[0]) +
        ' &middot; source: ' + (st.source.kind === 'cloud' ? 'Cloud (Supabase)' : 'Local Laptop file') + '</small></div></div>' +

      '<h3 class="rs-h">How should the backup be restored?</h3>' +
      '<div class="rs-modes">' +
        '<label class="rs-mode' + (!replace ? ' is-on' : '') + '"><input type="radio" name="rs-mode" value="merge"' + (!replace ? ' checked' : '') + '>' +
          '<b><i class="fas fa-code-merge"></i> Merge <em>Recommended</em></b>' +
          '<span>Brings back deleted records and undoes changes, but <b>keeps</b> records added after the backup. Use this after an accidental delete or wrong edit.</span></label>' +
        '<label class="rs-mode is-danger' + (replace ? ' is-on' : '') + '"><input type="radio" name="rs-mode" value="replace"' + (replace ? ' checked' : '') + '>' +
          '<b><i class="fas fa-arrows-rotate"></i> Replace (exact copy)</b>' +
          '<span>Makes the selected tables <b>exactly</b> like the backup. Records added after the backup are <b>deleted</b>. Use this after serious damage or wrong data everywhere.</span></label>' +
      '</div>' +

      '<h3 class="rs-h">Tables <span class="rs-h-tools"><button type="button" data-sel="all">Select all</button> · <button type="button" data-sel="changed">Only changed</button> · <button type="button" data-sel="none">None</button></span></h3>' +
      '<div class="rs-table-wrap"><table class="bl-table rs-table"><thead><tr><th></th><th>Table</th><th class="num">In backup</th><th class="num">Now</th><th class="num">Will add</th><th class="num">Will update</th><th class="num">Will delete</th></tr></thead>' +
      '<tbody>' + rowsHtml + '</tbody></table></div>' +

      '<div class="rs-summary">' +
        (totalChanges
          ? 'Selected: <b class="rs-add">+' + tot('to_insert') + ' added</b> · <b class="rs-upd">' + tot('to_update') + ' updated</b> · <b class="rs-del">' + (replace ? tot('to_delete') : 0) + ' deleted</b> records in ' + sel.length + ' table(s)'
          : sel.length ? 'The selected tables already match this backup — nothing would change.' : 'No tables selected.') +
      '</div>' +

      '<div class="rs-msg rs-msg-info"><i class="fas fa-shield-halved"></i><div>' +
        '<b>Safe to undo:</b> before restoring, a safety copy of the current database is saved to the cloud (shown in Backup Logs as "Safety copy before restore"). ' +
        'The restore runs all-or-nothing: if anything fails, nothing is changed.</div></div>' +
      (replace ? '<div class="rs-msg rs-msg-warn"><i class="fas fa-triangle-exclamation"></i><div>Replace deletes records that are not in the backup. Deleting a resident or account also deletes its related records ' +
        '(addresses, requests, notifications, comments). Administrator accounts are never deleted.</div></div>' : '') +
      '<div class="rs-msg rs-msg-muted"><i class="fas fa-circle-info"></i><div>Not included in backups: login passwords (accounts keep their current login) and uploaded pictures/files.</div></div>' +

      '<div class="rs-confirm"><label>Type <b>RESTORE</b> to confirm</label><input type="text" autocomplete="off" spellcheck="false" placeholder="RESTORE"></div>' +
      '<div class="rs-actions"><button type="button" class="rs-btn" data-act="close">Cancel</button>' +
      '<button type="button" class="rs-btn rs-btn-danger" data-act="go" disabled><i class="fas fa-clock-rotate-left"></i> Restore now</button></div>');

    const b = body();
    b.querySelectorAll('input[name="rs-mode"]').forEach((r) => r.addEventListener('change', () => { st.mode = r.value; renderPreview(); }));
    b.querySelectorAll('input[data-t]').forEach((c) => c.addEventListener('change', () => {
      if (c.checked) st.selected.add(c.dataset.t); else st.selected.delete(c.dataset.t);
      renderPreview();
    }));
    b.querySelectorAll('[data-sel]').forEach((x) => x.addEventListener('click', () => {
      const how = x.dataset.sel;
      st.selected = new Set(how === 'none' ? [] : tables.filter((t) => how === 'all' || t.to_insert + t.to_update + (replace ? t.to_delete : 0) > 0).map((t) => t.table));
      renderPreview();
    }));
    const input = b.querySelector('.rs-confirm input');
    const go = b.querySelector('[data-act="go"]');
    const canGo = () => input.value.trim().toUpperCase() === 'RESTORE' && st.selected.size > 0 && totalChanges > 0;
    input.addEventListener('input', () => { go.disabled = !canGo(); });
    b.querySelector('[data-act="close"]').onclick = close;
    go.onclick = () => { if (canGo()) runRestore(); };
  }

  // ---------- restore ----------
  async function runRestore() {
    st.busy = true;
    root.querySelector('.rs-close').disabled = true;
    loading('Restoring... Saving a safety copy first, then restoring. Please do not close this page.');
    try {
      const allTables = st.preview.result.tables.map((t) => t.table);
      const tables = allTables.every((t) => st.selected.has(t)) ? null : [...st.selected];
      const r = await callApi({ action: 'restore', source: st.source, mode: st.mode, tables, confirm: 'RESTORE' });
      st.done = true;
      setBody(
        '<div class="rs-done"><i class="fas fa-circle-check"></i><h3>Restore complete</h3>' +
        '<p>The database was restored to <b>' + esc(ph(r.point_created_at)) + '</b> (' + (st.mode === 'replace' ? 'Replace' : 'Merge') + ').</p>' +
        '<div class="rs-summary"><b class="rs-add">+' + r.added + ' added</b> · <b class="rs-upd">' + r.updated + ' updated</b> · <b class="rs-del">' + r.deleted + ' deleted</b></div>' +
        '<p class="rs-p">Safety copy of the database before this restore:<br><code>backups/' + esc(r.safety_copy) + '</code><br>' +
        'To undo, restore that copy from Backup Logs.</p></div>' +
        '<div class="rs-actions"><button type="button" class="rs-btn" data-act="close">Close</button>' +
        '<button type="button" class="rs-btn rs-btn-primary" data-act="reload"><i class="fas fa-rotate"></i> Reload page to see restored data</button></div>');
      body().querySelector('[data-act="close"]').onclick = () => { st.busy = false; close(); };
      body().querySelector('[data-act="reload"]').onclick = () => location.reload();
    } catch (e) {
      setBody('');
      errorBox(e.message || String(e), null);
    } finally {
      if (st) st.busy = false;
      root.querySelector('.rs-close').disabled = false;
      document.dispatchEvent(new CustomEvent('ek:backup-done'));
    }
  }

  window.EKRestore = { openCloud, openLocal, isOpen };
})();
