// Shared helpers for the Vercel serverless functions.
// Files starting with "_" are not exposed as routes by Vercel.
import { createClient } from '@supabase/supabase-js';

export const SUPABASE_URL = process.env.SUPABASE_URL;
export const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

const noSession = { auth: { persistSession: false, autoRefreshToken: false } };

// Full-access client (server only — never send this key to the browser).
export function adminClient() {
  return createClient(SUPABASE_URL, SERVICE_KEY, noSession);
}

// Public client, used to sign users in.
export function anonClient() {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, noSession);
}

// Replaces `if (!isset($_SESSION['account_id']))`: reads the Supabase
// access token sent by the browser and returns the matching accounts row.
export async function getAccount(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return null;
  const db = adminClient();
  const { data: userData, error } = await db.auth.getUser(token);
  if (error || !userData?.user) return null;
  const { data: account } = await db
    .from('accounts')
    .select('id, username, email, is_admin')
    .eq('auth_user_id', userData.user.id)
    .maybeSingle();
  return account || null;
}

export function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  try { return JSON.parse(req.body || '{}'); } catch { return {}; }
}

// Same model-fallback loop as callGeminiModel() in ai_handler.php / admin_ai_api.php.
export async function callGemini(models, requestBody, retryStatuses) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  let lastErrorMessage = 'Failed to get a response from Gemini AI.';
  for (const model of models) {
    let httpCode = 0;
    let decoded = null;
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 30000);
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      httpCode = resp.status;
      decoded = await resp.json().catch(() => null);
    } catch (e) {
      lastErrorMessage = 'Connection error: ' + e.message;
      continue;
    }
    // Newer models may split the answer into several parts (and may add "thought" parts):
    // join every visible text part instead of reading only parts[0].
    const parts = decoded?.candidates?.[0]?.content?.parts || [];
    const text = parts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('');
    if (httpCode === 200 && text.trim() !== '') return { ok: true, text };
    if (httpCode === 200) {
      const reason = decoded?.candidates?.[0]?.finishReason || decoded?.promptFeedback?.blockReason || 'empty response';
      lastErrorMessage = `The AI returned no answer (${reason}).`;
      continue;   // try the next model
    }
    if (decoded?.error?.message) lastErrorMessage = decoded.error.message;
    if (!retryStatuses.includes(httpCode)) break;
  }
  return { ok: false, message: lastErrorMessage };
}

export function geminiKeyConfigured() {
  const k = (process.env.GEMINI_API_KEY || '').trim();
  return k !== '' && k !== 'YOUR_GEMINI_API_KEY_HERE';
}

// PHP date('M d, Y') in Philippine time
export function phDate(value) {
  return new Date(value).toLocaleDateString('en-US', {
    timeZone: 'Asia/Manila', month: 'short', day: '2-digit', year: 'numeric',
  });
}
