// Admin "Backup" button: sits under the Log out button in the admin header.
// Clicking it asks the local E-Kabarangay Backup service on this PC
// (scripts/backup/backup-agent.mjs) to save a full database backup to
// C:\E-kabarangay_Backup\Full Backup AND Supabase Storage (cloud).
// If that service is not running, /api/backup saves the cloud copy only.
// Every result is recorded in Backup Logs.
(function () {
  const SERVICE = 'http://127.0.0.1:47615';
  const NOT_RUNNING_MSG =
    'The E-Kabarangay Backup service is not running on this computer, so the backup could not be saved to ' +
    'C:\\E-kabarangay_Backup\\Full Backup.\n\n' +
    'On the barangay PC, run this once from the cloud folder (PowerShell):\n' +
    '  powershell -ExecutionPolicy Bypass -File scripts\\backup\\setup-backup.ps1\n\n' +
    'After that the service starts automatically whenever Windows starts.\n' +
    'If your browser asked for permission to access devices on your local network, choose Allow and try again.';

  function fetchWithTimeout(url, opts, ms) {
    const ctrl = new AbortController();
    const t = setTimeout(function () { ctrl.abort(); }, ms);
    return fetch(url, Object.assign({}, opts, { signal: ctrl.signal })).finally(function () { clearTimeout(t); });
  }

  function setBusy(btn, busy) {
    btn.disabled = busy;
    btn.classList.toggle('is-busy', busy);
    btn.innerHTML = busy
      ? '<i class="fas fa-spinner fa-spin"></i> Backing up...'
      : '<i class="fas fa-database"></i> Backup';
  }

  function summary(data) {
    const lines = [];
    if (data.cloud) {
      lines.push(data.cloud.ok
        ? '✔ Cloud (Supabase Storage): backups/' + data.cloud.path
        : '✘ Cloud (Supabase Storage): ' + data.cloud.message);
    }
    if (data.local) {
      lines.push(data.local.ok
        ? '✔ Local Laptop: ' + data.local.file
        : '✘ Local Laptop: ' + data.local.message);
    } else if (data.file) {
      lines.push('✔ Local Laptop: ' + data.file);
    }
    lines.push('', 'Tables: ' + data.tables + '   Rows: ' + data.rows);
    return lines.join('\n');
  }

  function notifyDone() {
    document.dispatchEvent(new CustomEvent('ek:backup-done'));
  }

  // Laptop service is off: save the cloud copy through Vercel and log the local copy as failed.
  async function cloudOnlyBackup(session, reason) {
    let res, data;
    try {
      res = await fetchWithTimeout('/api/backup', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ localError: reason })
      }, 2 * 60 * 1000);
      data = await res.json();
    } catch (e) {
      alert('The cloud backup could not be completed: ' + (e.name === 'AbortError' ? 'it took too long.' : e.message) + '\n\n' + NOT_RUNNING_MSG);
      return;
    }
    notifyDone();
    if (res.ok && data.ok) {
      await EKDialog.alert('The cloud copy was saved, but the local copy was NOT saved.\n\n' + summary(data) + '\n\n' + NOT_RUNNING_MSG,
        { title: 'Backup saved to cloud only', variant: 'warning' });
    } else {
      alert('Backup failed: ' + (data && data.message ? data.message : 'unknown error (HTTP ' + res.status + ').'));
    }
  }

  async function runBackup(btn) {
    if (!(await EKDialog.confirm('Create a FULL database backup now?\n\nIt will be saved to:\n• Cloud: Supabase Storage (backups/full)\n• Local Laptop: C:\\E-kabarangay_Backup\\Full Backup', { title: 'Full database backup', okText: 'Start backup' }))) return;
    setBusy(btn, true);
    try {
      const { data: { session } } = await EK.sb.auth.getSession();
      if (!session) { alert('Your session has expired. Please log in again.'); return; }

      try {
        const st = await fetchWithTimeout(SERVICE + '/status', {}, 4000);
        if (!st.ok) throw new Error('status ' + st.status);
      } catch (e) {
        await cloudOnlyBackup(session, 'The E-Kabarangay Backup service was not running on the computer used to click Backup, so no file was saved to C:\\E-kabarangay_Backup\\Full Backup.');
        return;
      }

      let res, data;
      try {
        res = await fetchWithTimeout(SERVICE + '/backup/full', {
          method: 'POST',
          headers: { 'Authorization': 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
          body: '{}'
        }, 10 * 60 * 1000);
        data = await res.json();
      } catch (e) {
        alert('The backup could not be completed: ' + (e.name === 'AbortError' ? 'it took too long.' : e.message));
        return;
      }
      notifyDone();

      if (res.ok && data.ok) {
        const partial = (data.cloud && !data.cloud.ok) || (data.local && !data.local.ok);
        await EKDialog.alert((partial ? 'Full backup finished, but one destination failed.' : 'Full backup saved successfully.') + '\n\n' + summary(data),
          { title: partial ? 'Backup partly saved' : 'Backup complete', variant: partial ? 'warning' : 'success' });
      } else {
        alert('Backup failed: ' + (data && data.message ? data.message : 'unknown error (HTTP ' + res.status + ').'));
      }
    } finally {
      setBusy(btn, false);
    }
  }

  function mount() {
    const logout = document.querySelector('.admin-header .btn-logout');
    if (!logout || document.querySelector('.btn-backup')) return;

    const col = document.createElement('div');
    col.className = 'header-actions';
    logout.parentNode.insertBefore(col, logout);
    col.appendChild(logout);

    const sep = document.createElement('div');
    sep.className = 'header-actions-sep';
    sep.setAttribute('aria-hidden', 'true');
    col.appendChild(sep);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-backup';
    btn.title = 'Full database backup to Supabase (cloud) and C:\\E-kabarangay_Backup\\Full Backup';
    setBusy(btn, false);
    btn.addEventListener('click', function () { runBackup(btn); });
    col.appendChild(btn);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
