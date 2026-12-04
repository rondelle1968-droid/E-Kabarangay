// Admin "Backup Logs" button (right side of the admin navigation row) + history window.
// Reads public.backup_logs (admins only, RLS). Every backup writes one row per
// destination: Cloud (Supabase Storage) and Local Laptop (C:\E-kabarangay_Backup\...).
// All dates/times are shown in Philippine Time (UTC+8).
(function () {
  'use strict';
  const LIMIT = 300;
  const esc = (v) => (window.EK && EK.esc ? EK.esc(v) : String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));

  const phFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila', month: 'short', day: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
  });
  function phDateTime(v) {
    const p = Object.fromEntries(phFmt.formatToParts(new Date(v)).map((x) => [x.type, x.value]));
    return { date: `${p.month} ${p.day}, ${p.year}`, time: `${p.hour}:${p.minute}:${p.second} ${p.dayPeriod} PHT` };
  }

  // Next 5:00 PM Philippine Time
  function nextScheduled() {
    const nowPh = new Date(Date.now() + 8 * 3600e3);
    const t = new Date(Date.UTC(nowPh.getUTCFullYear(), nowPh.getUTCMonth(), nowPh.getUTCDate(), 17, 0, 0) - 8 * 3600e3);
    if (t.getTime() <= Date.now()) t.setUTCDate(t.getUTCDate() + 1);
    return t;
  }

  function sizeText(b) {
    if (b == null) return '';
    if (b < 1024) return b + ' B';
    if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
    return (b / 1048576).toFixed(2) + ' MB';
  }

  const DEST = {
    'Cloud': { icon: 'fa-cloud', label: 'Cloud / Supabase', cls: 'cloud' },
    'Local Laptop': { icon: 'fa-laptop', label: 'Local Laptop', cls: 'laptop' },
    'Localhost': { icon: 'fa-server', label: 'Localhost', cls: 'localhost' },
    'Database': { icon: 'fa-database', label: 'Database (restored)', cls: 'database' },
  };
  const TYPE_CLS = { Full: 'full', Incremental: 'inc', Restore: 'restore' };

  let overlay, rows = [], filter = 'All', loading = false;

  function build() {
    overlay = document.createElement('div');
    overlay.className = 'bl-overlay';
    overlay.hidden = true;
    overlay.innerHTML =
      '<div class="bl-card" role="dialog" aria-modal="true" aria-labelledby="bl-title">' +
        '<div class="bl-head">' +
          '<div class="bl-head-icon"><i class="fas fa-clock-rotate-left"></i></div>' +
          '<div class="bl-head-text"><h2 id="bl-title">Backup Logs</h2>' +
          '<p>History of full and incremental backups &middot; all times in Philippine Time (UTC+8)</p></div>' +
          '<button type="button" class="bl-close" aria-label="Close"><i class="fas fa-xmark"></i></button>' +
        '</div>' +
        '<div class="bl-summary"></div>' +
        '<div class="bl-toolbar">' +
          '<div class="bl-filters" role="tablist">' +
            '<button type="button" data-f="All" class="is-on">All</button>' +
            '<button type="button" data-f="Full">Full</button>' +
            '<button type="button" data-f="Incremental">Incremental</button>' +
            '<button type="button" data-f="Restore">Restores</button>' +
            '<button type="button" data-f="Failed">Failed only</button>' +
          '</div>' +
          '<div class="bl-tools">' +
            '<button type="button" class="bl-refresh bl-restore-local"><i class="fas fa-laptop-file"></i> Restore from laptop file</button>' +
            '<button type="button" class="bl-refresh bl-reload"><i class="fas fa-rotate"></i> Refresh</button>' +
          '</div>' +
        '</div>' +
        '<div class="bl-body"><div class="bl-table-wrap"></div></div>' +
        '<div class="bl-foot">Full backups: admin <b>Backup</b> button &middot; Incremental backups: automatically every day at 5:00 PM PHT ' +
          '(Task Scheduler on the barangay laptop). Local copies are saved in <code>C:\\E-kabarangay_Backup</code>; cloud copies in the private Supabase Storage bucket <code>backups</code>.</div>' +
      '</div>';
    document.body.appendChild(overlay);

    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('.bl-close').addEventListener('click', close);
    overlay.querySelector('.bl-reload').addEventListener('click', load);
    overlay.querySelector('.bl-restore-local').addEventListener('click', () => EKRestore.openLocal(null));
    overlay.querySelectorAll('.bl-filters button').forEach((b) => b.addEventListener('click', () => {
      filter = b.dataset.f;
      overlay.querySelectorAll('.bl-filters button').forEach((x) => x.classList.toggle('is-on', x === b));
      renderTable();
    }));
    overlay.addEventListener('click', (e) => {
      const dl = e.target.closest('[data-dl]');
      if (dl) download(dl, dl.getAttribute('data-dl'));
      const rs = e.target.closest('[data-restore]');
      if (rs) {
        const row = rows.find((r) => String(r.id) === rs.getAttribute('data-restore'));
        if (row && row.destination === 'Cloud') EKRestore.openCloud(row);
        else if (row) EKRestore.openLocal(row);
      }
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !overlay.hidden && !EKRestore.isOpen()) close(); });
    document.addEventListener('ek:backup-done', () => { if (!overlay.hidden) load(); });
  }

  function open() {
    if (!overlay) build();
    overlay.hidden = false;
    document.body.classList.add('bl-noscroll');
    requestAnimationFrame(() => overlay.classList.add('is-open'));
    load();
  }

  function close() {
    overlay.classList.remove('is-open');
    document.body.classList.remove('bl-noscroll');
    setTimeout(() => { overlay.hidden = true; }, 180);
  }

  async function load() {
    if (loading) return;
    loading = true;
    const wrap = overlay.querySelector('.bl-table-wrap');
    if (!rows.length) wrap.innerHTML = '<div class="bl-empty"><i class="fas fa-spinner fa-spin"></i> Loading backup history...</div>';
    overlay.querySelector('.bl-reload').disabled = true;
    try {
      const { data, error } = await EK.sb.from('backup_logs').select('*').order('created_at', { ascending: false }).order('id', { ascending: false }).limit(LIMIT);
      if (error) throw error;
      rows = data || [];
      renderSummary();
      renderTable();
    } catch (e) {
      wrap.innerHTML = '<div class="bl-empty bl-error"><i class="fas fa-triangle-exclamation"></i> Could not load Backup Logs: ' + esc(e.message || e) + '</div>';
    } finally {
      loading = false;
      overlay.querySelector('.bl-reload').disabled = false;
    }
  }

  function lastOf(type) {
    return rows.find((r) => r.backup_type === type && r.status === 'Success');
  }

  function renderSummary() {
    const card = (icon, title, r, extra) => {
      const when = r ? phDateTime(r.created_at) : null;
      return '<div class="bl-sum"><i class="fas ' + icon + '"></i><div><span>' + title + '</span>' +
        (when ? '<b>' + esc(when.date) + '</b><small>' + esc(when.time) + (extra ? ' &middot; ' + extra : '') + '</small>' : '<b>None yet</b><small>&nbsp;</small>') +
        '</div></div>';
    };
    const nextAt = nextScheduled();
    const next = phDateTime(nextAt);
    // the last 5:00 PM slot is "pending" when no incremental backup succeeded after it (a few minutes of grace)
    const lastSlot = new Date(nextAt.getTime() - 864e5);
    const lastInc = lastOf('Incremental');
    const pendingSlot = Date.now() - lastSlot.getTime() > 10 * 60e3 && (!lastInc || new Date(lastInc.created_at) < lastSlot) ? lastSlot : null;
    const failed = rows.filter((r) => r.status === 'Failed' && Date.now() - new Date(r.created_at) < 7 * 864e5).length;
    overlay.querySelector('.bl-summary').innerHTML =
      card('fa-database', 'Last full backup', lastOf('Full')) +
      card('fa-layer-group', 'Last incremental backup', lastOf('Incremental')) +
      (pendingSlot
        ? '<div class="bl-sum is-warn"><i class="fas fa-hourglass-half"></i><div><span>Incremental pending (catch-up)</span><b>' + esc(phDateTime(pendingSlot).date) + ', 5:00 PM</b>' +
          '<small>Missed — runs automatically as soon as the barangay laptop is on and online</small></div></div>'
        : '<div class="bl-sum"><i class="fas fa-calendar-day"></i><div><span>Next incremental (auto)</span><b>' + esc(next.date) + '</b><small>05:00:00 PM PHT</small></div></div>') +
      '<div class="bl-sum ' + (failed ? 'is-bad' : 'is-good') + '"><i class="fas ' + (failed ? 'fa-circle-exclamation' : 'fa-circle-check') + '"></i><div><span>Failures (last 7 days)</span><b>' + failed + '</b><small>' + (failed ? 'Check the rows marked Failed' : 'All backups succeeded') + '</small></div></div>';
  }

  function renderTable() {
    const wrap = overlay.querySelector('.bl-table-wrap');
    const list = rows.filter((r) => filter === 'All' || (filter === 'Failed' ? r.status === 'Failed' : r.backup_type === filter));
    if (!list.length) {
      wrap.innerHTML = '<div class="bl-empty"><i class="fas fa-box-archive"></i> ' +
        (rows.length ? 'No entries match this filter.' : 'No backups recorded yet. Click <b>Backup</b> to create the first full backup.') + '</div>';
      return;
    }
    let html = '<table class="bl-table"><thead><tr>' +
      '<th>Date &amp; Time (PHT)</th><th>Type</th><th>Status</th><th>Destination</th><th>Location / File</th><th>Details</th><th></th>' +
      '</tr></thead><tbody>';
    let prevRun = null;
    for (const r of list) {
      const when = phDateTime(r.created_at);
      const d = DEST[r.destination] || { icon: 'fa-hard-drive', label: r.destination, cls: 'other' };
      const ok = r.status === 'Success';
      const details = [];
      if (r.message) details.push('<span class="' + (ok ? '' : 'bl-err') + '">' + esc(r.message) + '</span>');
      const meta = [r.trigger, r.machine && r.destination !== 'Cloud' ? 'PC: ' + r.machine : '', sizeText(r.size_bytes)].filter(Boolean);
      if (meta.length) details.push('<small>' + esc(meta.join(' · ')) + '</small>');
      const sameRun = r.run_id && r.run_id === prevRun;
      prevRun = r.run_id;
      html += '<tr class="' + (sameRun ? 'bl-same-run' : '') + '">' +
        '<td class="bl-when"><b>' + esc(when.date) + '</b><small>' + esc(when.time) + '</small></td>' +
        '<td><span class="bl-type bl-type-' + (TYPE_CLS[r.backup_type] || 'inc') + '">' + esc(r.backup_type) + '</span></td>' +
        '<td><span class="bl-status ' + (ok ? 'is-ok' : 'is-fail') + '"><i class="fas ' + (ok ? 'fa-check' : 'fa-xmark') + '"></i> ' + esc(r.status) + '</span></td>' +
        '<td><span class="bl-dest bl-dest-' + d.cls + '"><i class="fas ' + d.icon + '"></i> ' + esc(d.label) + '</span></td>' +
        '<td class="bl-loc"><code>' + esc(r.location || '') + '</code></td>' +
        '<td class="bl-details">' + details.join('') + '</td>' +
        '<td class="bl-act"><div>' +
          (ok && r.storage_path ? '<button type="button" class="bl-dl" title="Download this cloud backup" data-dl="' + esc(r.storage_path) + '"><i class="fas fa-download"></i></button>' : '') +
          (ok && r.backup_type !== 'Restore' && (r.storage_path || r.destination === 'Local Laptop')
            ? '<button type="button" class="bl-dl bl-rs-btn" title="Restore the database to this backup" data-restore="' + esc(r.id) + '"><i class="fas fa-clock-rotate-left"></i></button>' : '') +
        '</div></td>' +
        '</tr>';
    }
    html += '</tbody></table>';
    if (rows.length >= LIMIT) html += '<div class="bl-more">Showing the latest ' + LIMIT + ' entries.</div>';
    wrap.innerHTML = html;
  }

  async function download(btn, storagePath) {
    btn.disabled = true;
    try {
      const name = storagePath.split('/').pop();
      const { data, error } = await EK.sb.storage.from('backups').createSignedUrl(storagePath, 120, { download: name });
      if (error) throw error;
      const a = document.createElement('a');
      a.href = data.signedUrl;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      alert('Could not download the backup: ' + (e.message || e));
    } finally {
      btn.disabled = false;
    }
  }

  // ---------- button in the green area: right side of the navigation row ----------
  function mount() {
    const nav = document.querySelector('.admin-nav');
    if (!nav || document.querySelector('.btn-backup-logs')) return;

    const row = document.createElement('div');
    row.className = 'admin-nav-row';
    nav.parentNode.insertBefore(row, nav);
    row.appendChild(nav);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-backup-logs';
    btn.title = 'View the history of full and incremental backups';
    btn.innerHTML = '<i class="fas fa-clock-rotate-left"></i> Backup Logs';
    btn.addEventListener('click', open);
    row.appendChild(btn);

    // Beside the nav when there is room; below it on narrower screens.
    const fit = () => {
      row.classList.remove('is-stacked');
      if (btn.getBoundingClientRect().left < nav.getBoundingClientRect().right + 16) row.classList.add('is-stacked');
    };
    fit();
    window.addEventListener('resize', fit);
    if (window.ResizeObserver) new ResizeObserver(fit).observe(nav); // nav grows when the pending badge loads
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
