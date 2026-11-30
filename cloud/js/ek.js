/*
 * E-Kabarangay shared browser helpers (replaces config.php on the client).
 * Requires, in this order:
 *   <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
 *   <script src="/api/config"></script>   (sets window.EK_CONFIG)
 *   <script src="js/ek.js"></script>
 */
(function () {
  'use strict';
  const cfg = window.EK_CONFIG || {};

  // "Remember me" → session survives browser restarts (localStorage);
  // otherwise it ends with the browser session like the PHP session cookie.
  const pick = () => (localStorage.getItem('ek_remember') === '1' ? localStorage : sessionStorage);
  const authStorage = {
    getItem: (k) => pick().getItem(k),
    setItem: (k, v) => pick().setItem(k, v),
    removeItem: (k) => { localStorage.removeItem(k); sessionStorage.removeItem(k); },
  };

  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: { storage: authStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });
  window.sb = sb;

  const TZ = 'Asia/Manila';
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  // Calendar parts of a value in Philippine time (dates "YYYY-MM-DD" are taken as-is)
  function parts(value) {
    if (value === null || value === undefined || value === '') value = 0;
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      const [y, m, d] = value.split('-').map(Number);
      const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      return { y, m, d, H: 0, i: 0, s: 0, dow };
    }
    const date = new Date(value);
    const f = new Intl.DateTimeFormat('en-US', {
      timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23', weekday: 'short',
    }).formatToParts(date);
    const o = {};
    f.forEach((p) => { o[p.type] = p.value; });
    return {
      y: +o.year, m: +o.month, d: +o.day, H: +o.hour % 24, i: +o.minute, s: +o.second,
      dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(o.weekday),
    };
  }

  const pad = (n) => String(n).padStart(2, '0');
  const suffix = (d) => (d % 10 === 1 && d !== 11 ? 'st' : d % 10 === 2 && d !== 12 ? 'nd' : d % 10 === 3 && d !== 13 ? 'rd' : 'th');

  // PHP date($format, strtotime($value)) equivalent
  function phpDate(format, value) {
    const p = parts(value);
    const h12 = p.H % 12 === 0 ? 12 : p.H % 12;
    let out = '';
    for (let i = 0; i < format.length; i++) {
      const c = format[i];
      if (c === '\\') { out += format[++i] || ''; continue; }
      switch (c) {
        case 'd': out += pad(p.d); break;
        case 'j': out += p.d; break;
        case 'S': out += suffix(p.d); break;
        case 'm': out += pad(p.m); break;
        case 'n': out += p.m; break;
        case 'M': out += MONTHS[p.m - 1].slice(0, 3); break;
        case 'F': out += MONTHS[p.m - 1]; break;
        case 'Y': out += p.y; break;
        case 'y': out += String(p.y).slice(-2); break;
        case 'D': out += DAYS[p.dow].slice(0, 3); break;
        case 'l': out += DAYS[p.dow]; break;
        case 'H': out += pad(p.H); break;
        case 'G': out += p.H; break;
        case 'h': out += pad(h12); break;
        case 'g': out += h12; break;
        case 'i': out += pad(p.i); break;
        case 's': out += pad(p.s); break;
        case 'a': out += p.H < 12 ? 'am' : 'pm'; break;
        case 'A': out += p.H < 12 ? 'AM' : 'PM'; break;
        default: out += c;
      }
    }
    return out;
  }

  // date_diff(date_create($dob), date_create('today'))->y
  function age(dob) {
    if (!dob) return 0;
    const b = parts(dob);
    const t = parts(new Date());
    let a = t.y - b.y;
    if (t.m < b.m || (t.m === b.m && t.d < b.d)) a--;
    return a;
  }

  // htmlspecialchars()
  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  }

  // Public URL for a file that used to live under Upload/ on disk
  function uploadUrl(relPath) {
    if (!relPath) return '';
    if (/^https?:\/\//i.test(relPath)) return relPath;
    const key = String(relPath).replace(/^\/?Upload\//, '');
    if (key.startsWith('ordinance/')) return 'Upload/' + key;   // shipped with the site
    const enc = key.split('/').map(encodeURIComponent).join('/');
    return `${cfg.supabaseUrl}/storage/v1/object/public/uploads/${enc}`;
  }
  const idPicUrl = (file) => uploadUrl('Upload/id_pictures/' + (file ?? ''));

  function reveal() { document.documentElement.classList.remove('ek-loading'); }

  // PHP die("...")
  function die(msg) {
    document.body.innerHTML = '';
    document.body.removeAttribute('style');
    document.body.removeAttribute('class');
    document.body.textContent = msg;
    reveal();
    throw new Error('EK_DIE');
  }

  function redirect(url) {
    window.location.replace(url);
    throw new Error('EK_REDIRECT');
  }

  // Current account (== $_SESSION['account_id'], 'username', 'is_admin')
  async function currentAccount() {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return null;
    const { data } = await sb.from('accounts')
      .select('id, username, email, is_admin')
      .eq('auth_user_id', session.user.id).maybeSingle();
    return data || null;
  }

  // if (!isset($_SESSION['account_id'])) header("Location: login.php")
  async function requireLogin() {
    const acc = await currentAccount();
    if (!acc) redirect('login.html');
    return acc;
  }

  // if (!isset($_SESSION['account_id']) || $_SESSION['is_admin'] != 1) header("Location: login.php")
  async function requireAdmin() {
    const acc = await currentAccount();
    if (!acc || Number(acc.is_admin) !== 1) redirect('login.html');
    return acc;
  }

  // Resident row for the logged-in account, with optional embedded relations
  async function myResident(accountId, select = '*') {
    const { data, error } = await sb.from('residents').select(select).eq('account_id', accountId).maybeSingle();
    if (error) throw error;
    return data;
  }

  const addr = (rows, type) => (rows || []).find((a) => String(a.address_type).toLowerCase() === type) || null;
  const hhInfo = (rows) => (Array.isArray(rows) ? rows[0] : rows) || null;

  async function unreadCount(residentId) {
    const { count } = await sb.from('notifications').select('id', { count: 'exact', head: true })
      .eq('resident_id', residentId).eq('is_read', 0);
    return count || 0;
  }

  async function pendingCount() {
    const { count } = await sb.from('residents').select('id', { count: 'exact', head: true }).eq('status', 'Pending');
    return count || 0;
  }

  // Fills <span data-ek="pending-badge"> in the admin nav
  async function adminNavBadge() {
    const n = await pendingCount();
    document.querySelectorAll('[data-ek="pending-badge"]').forEach((el) => {
      if (n > 0) { el.className = 'badge'; el.textContent = n; } else { el.remove(); }
    });
    return n;
  }

  // Resident pages: fills the shared header (avatar, name, unread badge).
  // Returns the resident row, or die("Profile not found.") like the PHP pages.
  async function residentHeader(account, select = '*', notFoundMsg = 'Profile not found.') {
    const user = await myResident(account.id, select);
    if (!user) die(notFoundMsg);
    document.querySelectorAll('[data-ek="avatar"]').forEach((img) => { img.src = idPicUrl(user.id_picture); });
    document.querySelectorAll('[data-ek="fullname"]').forEach((el) => { el.textContent = user.first_name + ' ' + user.last_name; });
    const badges = document.querySelectorAll('[data-ek="unread-badge"]');
    if (badges.length) {
      const n = await unreadCount(user.id);
      badges.forEach((el) => { if (n > 0) { el.className = 'badge'; el.textContent = n; } else { el.remove(); } });
    }
    return user;
  }

  // Insert a comment and return it joined with the username
  // (the "submit_comment" POST handler in dashboard.php / announcements.php)
  async function postComment(formData, senderType) {
    const acc = await currentAccount();
    const parent = formData.get('parent_id');
    const { data, error } = await sb.from('comments').insert({
      announcement_id: Number(formData.get('announcement_id')),
      account_id: acc.id,
      comment_text: String(formData.get('comment_text') || ''),
      parent_id: parent ? Number(parent) : null,
      sender_type: senderType,
    }).select('id').single();
    if (error) throw error;
    const { data: row, error: e2 } = await sb.from('comments_with_user').select('*').eq('id', data.id).single();
    if (e2) throw e2;
    return row;
  }

  // "edit_comment" handler: UPDATE comments SET comment_text = ? WHERE id = ? AND account_id = ?
  async function editComment(id, text) {
    const acc = await currentAccount();
    const { error } = await sb.from('comments').update({ comment_text: text }).eq('id', id).eq('account_id', acc.id);
    if (error) throw error;
    return { status: 'success' };
  }

  // Active announcements + all comments grouped by announcement
  async function announcementsWithComments(status) {
    const [{ data: anns, error: e1 }, { data: comments, error: e2 }] = await Promise.all([
      sb.from('announcements').select('*').eq('status', status).order('created_at', { ascending: false }),
      sb.from('comments_with_user').select('*').order('created_at', { ascending: true }),
    ]);
    if (e1) throw e1;
    if (e2) throw e2;
    const byAnn = {};
    (comments || []).forEach((c) => { (byAnn[c.announcement_id] = byAnn[c.announcement_id] || []).push(c); });
    return { announcements: anns || [], comments: byAnn };
  }

  // Replaces a <template> with its content when `show` is true, else removes it
  function showTemplate(id, show) {
    const t = document.getElementById(id);
    if (!t) return;
    if (show) t.replaceWith(document.importNode(t.content, true));
    else t.remove();
  }

  // id -> { first_name, middle_name, last_name, full_address } for joining
  // request tables with residents (JOIN residents r ... LEFT JOIN address a ...
  // CONCAT(a.street, ', ', a.barangay, ', ', a.municipality) AS full_address)
  async function residentIndex() {
    const { data, error } = await sb.from('residents')
      .select('id, first_name, middle_name, last_name, address(street, barangay, municipality, address_type)');
    if (error) throw error;
    const map = new Map();
    (data || []).forEach((r) => {
      const a = addr(r.address, 'current');
      const full = a && a.street != null && a.barangay != null && a.municipality != null
        ? `${a.street}, ${a.barangay}, ${a.municipality}` : null;
      map.set(r.id, { first_name: r.first_name, middle_name: r.middle_name, last_name: r.last_name, full_address: full });
    });
    return map;
  }

  async function rpc(name, args) {
    const { data, error } = await sb.rpc(name, args);
    if (error) throw error;
    return data;
  }

  // fetch() to our Vercel API with the Supabase access token
  async function api(url, body) {
    const { data: { session } } = await sb.auth.getSession();
    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(session ? { Authorization: 'Bearer ' + session.access_token } : {}),
      },
      body: JSON.stringify(body || {}),
    });
  }

  // One-time "flash" messages (replaces $_SESSION['update_success'])
  function flash(key, value) {
    if (value !== undefined) { sessionStorage.setItem('ek_flash_' + key, value); return; }
    const v = sessionStorage.getItem('ek_flash_' + key);
    sessionStorage.removeItem('ek_flash_' + key);
    return v;
  }

  // Runs a page loader; shows unexpected errors instead of a blank page
  function run(fn) {
    const go = () => Promise.resolve().then(fn).then(reveal).catch((e) => {
      if (e && (e.message === 'EK_DIE' || e.message === 'EK_REDIRECT')) return;
      console.error(e);
      reveal();
      alert('Error: ' + (e && e.message ? e.message : e));
    });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go);
    else go();
  }

  window.EK = {
    sb, phpDate, age, esc, uploadUrl, idPicUrl, reveal, die, redirect, currentAccount, requireLogin,
    requireAdmin, myResident, addr, hhInfo, unreadCount, pendingCount, adminNavBadge, residentHeader, postComment, editComment, announcementsWithComments, showTemplate, residentIndex, rpc, api, flash, run,
  };
})();
