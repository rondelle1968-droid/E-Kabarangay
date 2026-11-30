/*
 * E-Kabarangay custom dialogs — replaces the browser's native alert(),
 * confirm() and prompt() with an accessible, animated modal.
 *
 *   await EKDialog.alert(message [, opts])            -> undefined
 *   await EKDialog.confirm(message [, opts])          -> true | false
 *   await EKDialog.prompt(message, default [, opts])  -> string | null
 *
 * opts: { title, okText, cancelText, variant: 'info'|'success'|'warning'|'danger'|'question' }
 *
 * Inline handlers that used `return confirm('...')`:
 *   <button type="submit" onclick="return EKDialog.confirmClick(event, '...')">
 *   <form onsubmit="return EKDialog.confirmSubmit(event, '...')">
 * The original submit only goes through when the user presses OK.
 *
 * window.alert is routed to EKDialog.alert (non-blocking; callers that must
 * wait before navigating await EKDialog.alert directly).
 */
(function () {
  'use strict';
  if (window.EKDialog) return;

  const CSS = `
.ekd-overlay{position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;padding:16px;
  background:rgba(15,23,42,.55);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);opacity:0;transition:opacity .18s ease}
.ekd-overlay.ekd-open{opacity:1}
.ekd-card{width:100%;max-width:420px;background:#fff;border-radius:16px;box-shadow:0 24px 60px rgba(15,23,42,.3);
  font-family:'Segoe UI',system-ui,-apple-system,Arial,sans-serif;color:#1e293b;overflow:hidden;
  transform:translateY(12px) scale(.96);opacity:0;transition:transform .2s cubic-bezier(.2,.9,.3,1.2),opacity .18s ease}
.ekd-open .ekd-card{transform:none;opacity:1}
.ekd-body{padding:26px 26px 18px;display:flex;gap:16px;align-items:flex-start}
.ekd-icon{flex:0 0 44px;height:44px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:20px;font-weight:700}
.ekd-info .ekd-icon,.ekd-question .ekd-icon{background:#e0ecff;color:#1d4ed8}
.ekd-success .ekd-icon{background:#dcfce7;color:#15803d}
.ekd-warning .ekd-icon{background:#fef3c7;color:#b45309}
.ekd-danger .ekd-icon{background:#fee2e2;color:#b91c1c}
.ekd-text{flex:1;min-width:0}
.ekd-title{margin:2px 0 6px;font-size:1.1rem;font-weight:700;color:#0f172a;line-height:1.3}
.ekd-msg{margin:0;font-size:.95rem;line-height:1.55;color:#475569;white-space:pre-line;overflow-wrap:anywhere}
.ekd-input{width:100%;box-sizing:border-box;margin-top:14px;padding:10px 12px;border:1.5px solid #cbd5e1;border-radius:10px;
  font:inherit;font-size:.95rem;color:#0f172a;resize:vertical;min-height:44px;transition:border-color .15s,box-shadow .15s}
.ekd-input:focus{outline:none;border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.2)}
.ekd-actions{display:flex;justify-content:flex-end;gap:10px;padding:14px 26px 22px;flex-wrap:wrap}
.ekd-btn{appearance:none;border:0;border-radius:10px;padding:10px 20px;font:inherit;font-size:.92rem;font-weight:600;cursor:pointer;
  min-width:96px;transition:background-color .15s,box-shadow .15s,transform .05s}
.ekd-btn:active{transform:translateY(1px)}
.ekd-btn:focus-visible{outline:none;box-shadow:0 0 0 3px #fff,0 0 0 5px #2563eb}
.ekd-cancel{background:#f1f5f9;color:#334155}
.ekd-cancel:hover{background:#e2e8f0}
.ekd-ok{background:#1d4ed8;color:#fff}
.ekd-ok:hover{background:#1e40af}
.ekd-success .ekd-ok{background:#15803d}.ekd-success .ekd-ok:hover{background:#166534}
.ekd-danger .ekd-ok{background:#dc2626}.ekd-danger .ekd-ok:hover{background:#b91c1c}
.ekd-danger .ekd-btn:focus-visible{box-shadow:0 0 0 3px #fff,0 0 0 5px #dc2626}
@media (max-width:480px){.ekd-body{padding:22px 20px 14px}.ekd-actions{padding:12px 20px 20px}.ekd-btn{flex:1}}
@media (prefers-reduced-motion:reduce){.ekd-overlay,.ekd-card{transition:none}}

/* Shared skin for the site's existing confirmation-style modals */
.modal-overlay,.admin-modal-overlay{backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);background:rgba(15,23,42,.55)!important;padding:16px;box-sizing:border-box}
.modal-overlay .modal-card,.admin-modal-card{border-radius:16px!important;box-shadow:0 24px 60px rgba(15,23,42,.3)!important;
  box-sizing:border-box;font-family:'Segoe UI',system-ui,Arial,sans-serif;animation:ekdPop .22s cubic-bezier(.2,.9,.3,1.2)}
@keyframes ekdPop{from{transform:translateY(12px) scale(.96);opacity:0}to{transform:none;opacity:1}}
.modal-overlay .modal-header h3,.admin-modal-header h3{font-size:1.15rem;font-weight:700}
.modal-overlay .close-modal,.admin-close-modal{width:32px;height:32px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;
  line-height:1;transition:background-color .15s,color .15s}
.modal-overlay .close-modal:hover,.admin-close-modal:hover{background:#f1f5f9;color:#0f172a}
.modal-overlay textarea,.modal-overlay select,.admin-modal-card textarea{border:1.5px solid #cbd5e1!important;border-radius:10px!important;
  font-family:inherit;transition:border-color .15s,box-shadow .15s}
.modal-overlay textarea:focus,.modal-overlay select:focus,.admin-modal-card textarea:focus{outline:none;border-color:#2563eb!important;box-shadow:0 0 0 3px rgba(37,99,235,.2)}
.modal-overlay .btn-submit,.admin-modal-footer button{border-radius:10px!important;transition:background-color .15s,box-shadow .15s}
.modal-overlay .btn-submit:focus-visible,.admin-modal-footer button:focus-visible{outline:none;box-shadow:0 0 0 3px #fff,0 0 0 5px #2563eb}
.admin-modal-footer .btn-cancel:hover{background:#e2e8f0}
.admin-modal-footer .btn-confirm-decline:hover{background:#b91c1c}
.modal-overlay .btn-submit:hover{background:#003d82}
`;

  const ICONS = { info: 'i', success: '✓', warning: '!', danger: '!', question: '?' };
  const DANGER_RE = /\b(delete|remove|permanently|cannot be undone)\b/i;

  function injectStyles() {
    if (document.getElementById('ekd-styles')) return;
    const s = document.createElement('style');
    s.id = 'ekd-styles';
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }
  if (document.head) injectStyles();
  else document.addEventListener('DOMContentLoaded', injectStyles);

  function whenBody() {
    return document.body ? Promise.resolve()
      : new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));
  }

  // One dialog at a time, in call order
  let queue = Promise.resolve();
  let uid = 0;

  function open(kind, message, opts) {
    opts = opts || {};
    const run = () => whenBody().then(() => new Promise((resolve) => {
      injectStyles();
      const msg = message === undefined || message === null ? '' : String(message);
      let variant = opts.variant;
      if (!variant) {
        if (kind === 'confirm') variant = DANGER_RE.test(msg) ? 'danger' : 'question';
        else if (kind === 'prompt') variant = 'info';
        else if (/^(error|.*failed|.*could not|an error)/i.test(msg)) variant = 'danger';
        else if (/success/i.test(msg)) variant = 'success';
        else variant = 'info';
      }
      const title = opts.title || (kind === 'confirm' ? (variant === 'danger' ? 'Are you sure?' : 'Please confirm')
        : kind === 'prompt' ? 'Input needed'
          : variant === 'danger' ? 'Something went wrong' : variant === 'success' ? 'Success' : 'Notice');
      const okText = opts.okText || (kind === 'confirm' ? (variant === 'danger' ? 'Yes, continue' : 'Confirm') : kind === 'prompt' ? 'Save' : 'OK');
      const cancelText = opts.cancelText || 'Cancel';

      const id = 'ekd-' + (++uid);
      const prevFocus = document.activeElement;
      const overlay = document.createElement('div');
      overlay.className = 'ekd-overlay ekd-' + variant;
      overlay.innerHTML =
        '<div class="ekd-card" role="' + (kind === 'alert' ? 'alertdialog' : 'dialog') + '" aria-modal="true"'
        + ' aria-labelledby="' + id + '-t" aria-describedby="' + id + '-m">'
        + '<div class="ekd-body"><div class="ekd-icon" aria-hidden="true"></div><div class="ekd-text">'
        + '<h2 class="ekd-title" id="' + id + '-t"></h2><p class="ekd-msg" id="' + id + '-m"></p></div></div>'
        + '<div class="ekd-actions"></div></div>';
      overlay.querySelector('.ekd-icon').textContent = ICONS[variant] || 'i';
      overlay.querySelector('.ekd-title').textContent = title;
      overlay.querySelector('.ekd-msg').textContent = msg;

      let input = null;
      if (kind === 'prompt') {
        const def = opts.defaultValue === undefined || opts.defaultValue === null ? '' : String(opts.defaultValue);
        input = document.createElement(def.length > 60 || def.includes('\n') ? 'textarea' : 'input');
        input.className = 'ekd-input';
        if (input.tagName === 'INPUT') input.type = 'text';
        else input.rows = 3;
        input.value = def;
        input.setAttribute('aria-labelledby', id + '-m');
        overlay.querySelector('.ekd-text').appendChild(input);
      }

      const actions = overlay.querySelector('.ekd-actions');
      let cancelBtn = null;
      if (kind !== 'alert') {
        cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'ekd-btn ekd-cancel';
        cancelBtn.textContent = cancelText;
        actions.appendChild(cancelBtn);
      }
      const okBtn = document.createElement('button');
      okBtn.type = 'button';
      okBtn.className = 'ekd-btn ekd-ok';
      okBtn.textContent = okText;
      actions.appendChild(okBtn);

      let done = false;
      function close(result) {
        if (done) return;
        done = true;
        document.removeEventListener('keydown', onKey, true);
        overlay.classList.remove('ekd-open');
        setTimeout(() => overlay.remove(), 180);
        if (prevFocus && typeof prevFocus.focus === 'function' && document.contains(prevFocus)) {
          try { prevFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
        }
        resolve(result);
      }
      const cancelValue = kind === 'confirm' ? false : kind === 'prompt' ? null : undefined;
      const okValue = () => (kind === 'confirm' ? true : kind === 'prompt' ? input.value : undefined);

      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(cancelValue); return; }
        if (e.key === 'Enter' && input && input.tagName === 'INPUT' && document.activeElement === input) {
          e.preventDefault(); close(okValue()); return;
        }
        if (e.key === 'Tab') {   // keep focus inside the dialog
          const f = Array.from(overlay.querySelectorAll('button, input, textarea'));
          const first = f[0], last = f[f.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
          else if (!overlay.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
        }
      }
      okBtn.addEventListener('click', () => close(okValue()));
      if (cancelBtn) cancelBtn.addEventListener('click', () => close(cancelValue));
      overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(cancelValue); });
      document.addEventListener('keydown', onKey, true);

      document.body.appendChild(overlay);
      requestAnimationFrame(() => overlay.classList.add('ekd-open'));
      const focusTarget = input || (variant === 'danger' && cancelBtn ? cancelBtn : okBtn);
      setTimeout(() => {
        focusTarget.focus();
        if (input && input.select) input.select();
      }, 30);
    }));
    const p = queue.then(run, run);
    queue = p.catch(() => {});
    return p;
  }

  const EKDialog = {
    alert: (message, opts) => open('alert', message, opts),
    confirm: (message, opts) => open('confirm', message, opts),
    prompt: (message, defaultValue, opts) => open('prompt', message, Object.assign({}, opts, { defaultValue })),

    // onclick="return EKDialog.confirmClick(event, 'msg')" on a submit button
    confirmClick(event, message, opts) {
      const btn = event.currentTarget || event.target;
      const form = btn && btn.form;
      event.preventDefault();
      open('confirm', message, opts).then((ok) => {
        if (!ok || !form) return;
        if (typeof form.requestSubmit === 'function') form.requestSubmit(btn);
        else form.submit();
      });
      return false;
    },

    // onsubmit="return EKDialog.confirmSubmit(event, 'msg')" on a form
    confirmSubmit(event, message, opts) {
      const form = event.currentTarget || event.target;
      if (form.dataset.ekdConfirmed === '1') { delete form.dataset.ekdConfirmed; return true; }
      event.preventDefault();
      const submitter = event.submitter || null;
      open('confirm', message, opts).then((ok) => {
        if (!ok) return;
        form.dataset.ekdConfirmed = '1';
        if (typeof form.requestSubmit === 'function') form.requestSubmit(submitter);
        else form.submit();
      });
      return false;
    },
  };

  window.EKDialog = EKDialog;
  window.alert = function (message) { EKDialog.alert(message); };
})();
