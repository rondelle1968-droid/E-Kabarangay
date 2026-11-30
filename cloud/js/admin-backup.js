// Admin "Backup" button: sits under the Log out button in the admin header.
// Clicking it asks the local E-Kabarangay Backup service on this PC
// (scripts/backup/backup-agent.mjs) to save a full database backup to
// C:\E-kabarangay_Backup\Full Backup.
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

  async function runBackup(btn) {
    if (!(await EKDialog.confirm('Create a FULL database backup now?\n\nIt will be saved to C:\\E-kabarangay_Backup\\Full Backup.', { title: 'Full database backup', okText: 'Start backup' }))) return;
    setBusy(btn, true);
    try {
      try {
        const st = await fetchWithTimeout(SERVICE + '/status', {}, 4000);
        if (!st.ok) throw new Error('status ' + st.status);
      } catch (e) {
        alert(NOT_RUNNING_MSG);
        return;
      }

      const { data: { session } } = await EK.sb.auth.getSession();
      if (!session) { alert('Your session has expired. Please log in again.'); return; }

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

      if (res.ok && data.ok) {
        alert('Full backup saved successfully.\n\nFile: ' + data.file + '\nTables: ' + data.tables + '   Rows: ' + data.rows);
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
    btn.title = 'Full database backup to C:\\E-kabarangay_Backup\\Full Backup';
    setBusy(btn, false);
    btn.addEventListener('click', function () { runBackup(btn); });
    col.appendChild(btn);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
