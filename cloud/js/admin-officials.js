// Admin "Barangay Officials" manager (Admin AI Assistance page).
// Edits public.barangay_officials (admins only, RLS). The list is used by:
//   * the resident "AI Gabay" (/api/ai) and the admin AI (/api/admin-ai)
//   * the "Barangay Officials" section of the resident About Us page
// Usage: <button data-ek-officials>...</button> anywhere on the page, or EKOfficials.open().
(function () {
  'use strict';
  if (window.EKOfficials) return;

  const POSITIONS = [
    'Punong Barangay', 'Barangay Kagawad', 'Barangay Secretary', 'SK Chairman', 'SK Kagawad', 'SK Secretary', 'SK Treasurer',
    'Barangay Treasurer', 'Barangay Health Worker', 'Chief Tanod', 'Barangay Tanod', 'Lupon Member',
  ];
  const esc = (v) => EK.esc(v == null ? '' : v);

  const css = ''
    + '.of-card{max-width:900px}'
    + '.of-body{padding:16px 24px;overflow:auto;flex:1}'
    + '.of-table{width:100%;border-collapse:collapse;font-size:.9rem}'
    + '.of-table th{text-align:left;font-size:.72rem;letter-spacing:.6px;text-transform:uppercase;color:#64748b;padding:8px 6px;border-bottom:2px solid #e2e8f0}'
    + '.of-table td{padding:6px;border-bottom:1px solid #eef2f7;vertical-align:middle}'
    + '.of-table input{width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px;font:inherit;font-size:.88rem}'
    + '.of-table input:focus{outline:none;border-color:#1545a2;box-shadow:0 0 0 3px rgba(21,69,162,.12)}'
    + '.of-table input.of-ord{width:64px;text-align:center}'
    + '.of-del{border:none;background:#fee2e2;color:#b91c1c;width:34px;height:34px;border-radius:8px;cursor:pointer}'
    + '.of-del:hover{background:#fecaca}'
    + '.of-empty{text-align:center;color:#64748b;padding:24px}'
    + '.of-foot{display:flex;gap:10px;align-items:center;justify-content:space-between;padding:14px 24px;border-top:1px solid #e8ecf3;background:#f8fafc;flex-wrap:wrap}'
    + '.of-foot small{color:#64748b;flex:1;min-width:220px}'
    + '.of-btn{display:inline-flex;align-items:center;gap:8px;padding:10px 18px;border-radius:10px;border:1px solid #cbd5e1;background:#fff;color:#1545a2;font-weight:600;cursor:pointer;font:inherit}'
    + '.of-btn.primary{background:#1545a2;border-color:#1545a2;color:#fff}'
    + '.of-btn:disabled{opacity:.6;cursor:wait}'
    + '@media (max-width:700px){.of-table thead{display:none}.of-table tr{display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:8px 0;border-bottom:1px solid #e2e8f0}.of-table td{border:none;padding:2px}.of-table td:nth-child(3){grid-column:1/-1}}';

  let overlay, tbody, saveBtn, deleted = [];

  function rowHtml(o) {
    return '<tr data-id="' + (o.id || '') + '">'
      + '<td><input class="of-pos" list="of-positions" value="' + esc(o.position) + '" placeholder="Position" aria-label="Position"></td>'
      + '<td><input class="of-name" value="' + esc(o.full_name) + '" placeholder="Full name (e.g. Hon. Juan D. Cruz)" aria-label="Full name"></td>'
      + '<td><input class="of-com" value="' + esc(o.committee) + '" placeholder="Committee (optional)" aria-label="Committee"></td>'
      + '<td><input class="of-ord" type="number" min="1" value="' + esc(o.sort_order || '') + '" title="Display order" aria-label="Display order"></td>'
      + '<td><button type="button" class="of-del" title="Remove"><i class="fas fa-trash"></i></button></td>'
      + '</tr>';
  }

  function emptyCheck() {
    if (!tbody.querySelector('tr[data-id]')) tbody.innerHTML = '<tr class="of-empty-row"><td colspan="5" class="of-empty">No officials yet. Click <b>Add official</b>.</td></tr>';
  }

  function addRow(o) {
    const er = tbody.querySelector('.of-empty-row');
    if (er) er.remove();
    tbody.insertAdjacentHTML('beforeend', rowHtml(o || { sort_order: tbody.querySelectorAll('tr[data-id]').length + 1 }));
    const last = tbody.lastElementChild;
    if (!o) last.querySelector('.of-pos').focus();
  }

  async function load() {
    deleted = [];
    tbody.innerHTML = '<tr><td colspan="5" class="of-empty"><i class="fas fa-spinner fa-spin"></i> Loading...</td></tr>';
    const { data, error } = await EK.sb.from('barangay_officials').select('*').order('sort_order').order('id');
    if (error) {
      tbody.innerHTML = '<tr><td colspan="5" class="of-empty">Could not load the officials: ' + esc(error.message)
        + '<br><small>If this is the first time, run supabase/fix-009-barangay-officials.sql in Supabase.</small></td></tr>';
      return;
    }
    tbody.innerHTML = '';
    data.forEach(addRow);
    emptyCheck();
  }

  async function save() {
    const rows = [...tbody.querySelectorAll('tr[data-id]')].map((tr, i) => ({
      id: tr.dataset.id ? Number(tr.dataset.id) : null,
      position: tr.querySelector('.of-pos').value.trim(),
      full_name: tr.querySelector('.of-name').value.trim(),
      committee: tr.querySelector('.of-com').value.trim() || null,
      sort_order: Number(tr.querySelector('.of-ord').value) || i + 1,
    }));
    const bad = rows.findIndex((r) => !r.position || !r.full_name);
    if (bad >= 0) { await EKDialog.alert('Row ' + (bad + 1) + ': please fill in both the Position and the Full name (or remove the row).', { title: 'Missing information', variant: 'warning' }); return; }

    saveBtn.disabled = true;
    try {
      const now = new Date().toISOString();
      if (deleted.length) {
        const { error } = await EK.sb.from('barangay_officials').delete().in('id', deleted);
        if (error) throw error;
      }
      for (const r of rows) {
        const fields = { position: r.position, full_name: r.full_name, committee: r.committee, sort_order: r.sort_order, updated_at: now };
        const { error } = r.id
          ? await EK.sb.from('barangay_officials').update(fields).eq('id', r.id)
          : await EK.sb.from('barangay_officials').insert(fields);
        if (error) throw error;
      }
      await load();
      await EKDialog.alert('The list of Barangay Officials was saved. The AI assistants and the About Us page now use this list.', { title: 'Saved', variant: 'success' });
    } catch (e) {
      await EKDialog.alert('Could not save: ' + (e.message || e), { title: 'Save failed', variant: 'danger' });
    } finally {
      saveBtn.disabled = false;
    }
  }

  function build() {
    const st = document.createElement('style');
    st.textContent = css;
    document.head.appendChild(st);

    overlay = document.createElement('div');
    overlay.className = 'bl-overlay';
    overlay.hidden = true;
    overlay.innerHTML =
      '<div class="bl-card of-card" role="dialog" aria-modal="true" aria-labelledby="of-title">'
      + '<div class="bl-head"><div class="bl-head-icon"><i class="fas fa-users"></i></div>'
      + '<div class="bl-head-text"><h2 id="of-title">Barangay Officials</h2>'
      + '<p>Barangay 3, Mamburao, Occidental Mindoro &middot; used by the AI assistants and the About Us page</p></div>'
      + '<button type="button" class="bl-close" aria-label="Close"><i class="fas fa-xmark"></i></button></div>'
      + '<div class="of-body"><table class="of-table"><thead><tr><th style="width:24%">Position</th><th>Full name</th><th style="width:26%">Committee</th><th>Order</th><th></th></tr></thead>'
      + '<tbody></tbody></table>'
      + '<datalist id="of-positions">' + POSITIONS.map((p) => '<option value="' + esc(p) + '">').join('') + '</datalist></div>'
      + '<div class="of-foot"><small>Tip: lower "Order" numbers are shown first (Punong Barangay = 1).</small>'
      + '<button type="button" class="of-btn of-add"><i class="fas fa-plus"></i> Add official</button>'
      + '<button type="button" class="of-btn primary of-save"><i class="fas fa-floppy-disk"></i> Save changes</button></div>'
      + '</div>';
    document.body.appendChild(overlay);
    tbody = overlay.querySelector('tbody');
    saveBtn = overlay.querySelector('.of-save');

    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('.bl-close').addEventListener('click', close);
    overlay.querySelector('.of-add').addEventListener('click', () => addRow(null));
    saveBtn.addEventListener('click', save);
    tbody.addEventListener('click', (e) => {
      const btn = e.target.closest('.of-del');
      if (!btn) return;
      const tr = btn.closest('tr');
      if (tr.dataset.id) deleted.push(Number(tr.dataset.id));
      tr.remove();
      emptyCheck();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !overlay.hidden) close(); });
  }

  function open() {
    if (!overlay) build();
    overlay.hidden = false;
    requestAnimationFrame(() => overlay.classList.add('is-open'));
    load();
  }
  function close() {
    overlay.classList.remove('is-open');
    setTimeout(() => { overlay.hidden = true; }, 180);
  }

  window.EKOfficials = { open };
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-ek-officials]')) { e.preventDefault(); open(); }
  });
})();
