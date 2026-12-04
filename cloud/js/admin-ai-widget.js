// Floating "Barangay AI Assistant" for every Admin page (replaces the
// "AI Assistance" button that used to sit in the admin top navigation).
// Talks to the same endpoint as admin_ai.html (/api/admin-ai). The
// conversation is kept in sessionStorage so it follows the admin from page to page.
(function () {
  if (window.__ekAdminAi) return;
  window.__ekAdminAi = true;

  var STORE = 'ek_admin_ai_chat';
  var OPEN = 'ek_admin_ai_open';
  var GREETING = 'Magandang araw, Admin! Handa akong tumulong sa paghahanap ng datos at impormasyon sa ating barangay. Ano ang kailangan mong i-check ngayon?';

  var css = ''
    + '.ek-aai-fab{position:fixed;right:28px;bottom:28px;z-index:9990;width:62px;height:62px;border-radius:50%;border:3px solid #fff;'
    + 'background:linear-gradient(135deg,#1545a2 0%,#0b2a66 100%);color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;'
    + 'box-shadow:0 10px 28px rgba(11,42,102,.45),0 0 0 4px rgba(255,204,0,.25);transition:transform .25s cubic-bezier(.34,1.56,.64,1),box-shadow .25s;font-size:1.5rem}'
    + '.ek-aai-fab:hover{transform:translateY(-3px) scale(1.06);box-shadow:0 14px 34px rgba(11,42,102,.55),0 0 0 6px rgba(255,204,0,.4)}'
    + '.ek-aai-fab .ek-aai-dot{position:absolute;bottom:2px;right:2px;width:14px;height:14px;border-radius:50%;background:#28a745;border:2.5px solid #fff}'
    + '.ek-aai-tip{position:fixed;right:102px;bottom:44px;z-index:9990;background:#0b2a66;color:#fff;padding:7px 14px;border-radius:20px;font:600 .82rem "Segoe UI",Arial,sans-serif;'
    + 'box-shadow:0 6px 18px rgba(0,0,0,.2);opacity:0;transform:translateX(8px);transition:all .2s;pointer-events:none;white-space:nowrap}'
    + '.ek-aai-fab:hover + .ek-aai-tip{opacity:1;transform:none}'
    + '.ek-aai-panel{position:fixed;right:28px;bottom:104px;z-index:9991;width:380px;max-width:calc(100vw - 32px);height:540px;max-height:calc(100vh - 130px);'
    + 'background:#fff;border-radius:18px;box-shadow:0 20px 50px rgba(0,0,0,.3);display:none;flex-direction:column;overflow:hidden;font-family:"Segoe UI",Roboto,Arial,sans-serif;color:#1e293b}'
    + '.ek-aai-panel.open{display:flex;animation:ekAaiIn .2s ease-out}'
    + '@keyframes ekAaiIn{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}'
    + '.ek-aai-head{display:flex;align-items:center;gap:10px;padding:14px 16px;background:linear-gradient(135deg,#1545a2 0%,#2f6fd6 100%);color:#fff}'
    + '.ek-aai-head .ek-aai-av{width:34px;height:34px;border-radius:50%;background:rgba(255,255,255,.2);display:flex;align-items:center;justify-content:center}'
    + '.ek-aai-head strong{display:block;font-size:.95rem}.ek-aai-head small{opacity:.85;font-size:.75rem}'
    + '.ek-aai-head .ek-aai-actions{margin-left:auto;display:flex;gap:4px}'
    + '.ek-aai-head button,.ek-aai-head a{background:rgba(255,255,255,.15);border:none;color:#fff;width:30px;height:30px;border-radius:8px;cursor:pointer;display:flex;align-items:center;justify-content:center;text-decoration:none;font-size:.85rem}'
    + '.ek-aai-head button:hover,.ek-aai-head a:hover{background:rgba(255,255,255,.3)}'
    + '.ek-aai-body{flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:12px;background:#f6f8fc}'
    + '.ek-aai-msg{max-width:86%;padding:10px 14px;border-radius:14px;font-size:.88rem;line-height:1.55;word-break:break-word}'
    + '.ek-aai-msg.assistant{align-self:flex-start;background:#fff;border:1px solid #e3e8f2;border-top-left-radius:4px;border-left:3px solid #1545a2}'
    + '.ek-aai-msg.user{align-self:flex-end;background:#1545a2;color:#fff;border-top-right-radius:4px}'
    + '.ek-aai-msg strong{color:#1545a2;background:#e0eafc;padding:1px 5px;border-radius:4px}'
    + '.ek-aai-msg em{color:#e74c3c;font-style:normal;font-weight:bold}'
    + '.ek-aai-typing{font-style:italic;color:#64748b;font-size:.8rem;padding:0 16px 6px;display:none;background:#f6f8fc}'
    + '.ek-aai-form{display:flex;align-items:flex-end;gap:8px;padding:12px;border-top:1px solid #e8ecf3;background:#fff}'
    + '.ek-aai-form textarea{flex:1;border:1px solid #cbd5e1;border-radius:18px;padding:9px 14px;font:inherit;font-size:.9rem;resize:none;max-height:110px;outline:none;line-height:1.4}'
    + '.ek-aai-form textarea:focus{border-color:#1545a2}'
    + '.ek-aai-form button{width:40px;height:40px;border-radius:50%;border:none;background:#1545a2;color:#fff;cursor:pointer;flex-shrink:0}'
    + '.ek-aai-form button:hover{background:#0f3482}'
    + '@media (max-width:600px){.ek-aai-fab{right:18px;bottom:18px;width:56px;height:56px}.ek-aai-tip{display:none}.ek-aai-panel{right:16px;bottom:86px}}';

  var style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  var root = document.createElement('div');
  root.innerHTML = ''
    + '<button type="button" class="ek-aai-fab" aria-label="Open Barangay AI Assistant" title="Barangay AI Assistant">'
    + '<i class="fas fa-robot"></i><span class="ek-aai-dot"></span></button>'
    + '<div class="ek-aai-tip">AI Assistance</div>'
    + '<div class="ek-aai-panel" role="dialog" aria-label="Barangay AI Assistant">'
    + '  <div class="ek-aai-head">'
    + '    <div class="ek-aai-av"><i class="fas fa-robot"></i></div>'
    + '    <div><strong>Barangay AI Assistant</strong><small>Admin</small></div>'
    + '    <div class="ek-aai-actions">'
    + '      <button type="button" data-aai="officials" title="Barangay Officials"><i class="fas fa-users"></i></button>'
    + '      <button type="button" data-aai="clear" title="Clear conversation"><i class="fas fa-rotate-left"></i></button>'
    + '      <a href="admin_ai.html" title="Open full page"><i class="fas fa-up-right-from-square"></i></a>'
    + '      <button type="button" data-aai="close" title="Close"><i class="fas fa-xmark"></i></button>'
    + '    </div>'
    + '  </div>'
    + '  <div class="ek-aai-body"></div>'
    + '  <div class="ek-aai-typing">Sinusuri ang mga talaan ng Barangay...</div>'
    + '  <form class="ek-aai-form"><textarea rows="1" placeholder="Magtanong dito tungkol sa Barangay..." required></textarea>'
    + '  <button type="submit" title="Send"><i class="fas fa-paper-plane"></i></button></form>'
    + '</div>';
  while (root.firstChild) document.body.appendChild(root.firstChild);

  var fab = document.querySelector('.ek-aai-fab');
  var panel = document.querySelector('.ek-aai-panel');
  var body = panel.querySelector('.ek-aai-body');
  var typing = panel.querySelector('.ek-aai-typing');
  var form = panel.querySelector('.ek-aai-form');
  var input = form.querySelector('textarea');

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  // Markdown-lite formatting shared with admin_ai.html (text is escaped first)
  function format(text) {
    return esc(text).replace(/database/gi, 'Barangay')
      .replace(/^\s*[\*\-]\s+/gm, '• ')                     // "* item" / "- item" bullets
      .replace(/^#{1,6}\s*(.+)$/gm, '<b>$1</b>')             // headings
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
      .replace(/\n/g, '<br>');
  }
  // last turns sent to the server so follow-up questions ("sino sila?") work
  function historyFor(list) {
    return list.slice(-12).map(function (m) { return { role: m.role === 'user' ? 'user' : 'model', text: m.text }; });
  }
  function load() {
    try { return JSON.parse(sessionStorage.getItem(STORE)) || []; } catch (e) { return []; }
  }
  function save(list) { try { sessionStorage.setItem(STORE, JSON.stringify(list.slice(-40))); } catch (e) {} }
  function render() {
    var list = load();
    body.innerHTML = '<div class="ek-aai-msg assistant">' + format(GREETING) + '</div>'
      + list.map(function (m) {
        return '<div class="ek-aai-msg ' + (m.role === 'user' ? 'user' : 'assistant') + '">'
          + (m.role === 'user' ? esc(m.text).replace(/\n/g, '<br>') : format(m.text)) + '</div>';
      }).join('');
    body.scrollTop = body.scrollHeight;
  }
  function push(role, text) { var l = load(); l.push({ role: role, text: text }); save(l); render(); }
  function setOpen(open) {
    panel.classList.toggle('open', open);
    try { sessionStorage.setItem(OPEN, open ? '1' : '0'); } catch (e) {}
    if (open) { render(); setTimeout(function () { input.focus(); }, 50); }
  }

  fab.addEventListener('click', function () { setOpen(!panel.classList.contains('open')); });
  panel.querySelector('[data-aai="close"]').addEventListener('click', function () { setOpen(false); });
  panel.querySelector('[data-aai="clear"]').addEventListener('click', function () { save([]); render(); });
  // Barangay Officials manager (js/admin-officials.js, loaded on first use)
  panel.querySelector('[data-aai="officials"]').addEventListener('click', function () {
    setOpen(false);
    if (window.EKOfficials) { window.EKOfficials.open(); return; }
    var s = document.createElement('script');
    s.src = 'js/admin-officials.js';
    s.onload = function () { window.EKOfficials.open(); };
    s.onerror = function () { alert('Could not open the Barangay Officials manager.'); };
    document.head.appendChild(s);
  });

  input.addEventListener('input', function () { this.style.height = 'auto'; this.style.height = this.scrollHeight + 'px'; });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
  });
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var text = input.value.trim();
    if (!text) return;
    var history = historyFor(load());
    push('user', text);
    input.value = '';
    input.style.height = 'auto';
    typing.style.display = 'block';
    EK.api('/api/admin-ai', { message: text, history: history })
      .then(function (res) { return res.json(); })
      .then(function (data) { push('assistant', data.response || 'Pasensya na, walang sagot mula sa AI.'); })
      .catch(function () { push('assistant', 'Pasensya na, nagkaroon ng error sa pagkonekta sa AI.'); })
      .then(function () { typing.style.display = 'none'; });
  });

  if (sessionStorage.getItem(OPEN) === '1') setOpen(true);
})();
