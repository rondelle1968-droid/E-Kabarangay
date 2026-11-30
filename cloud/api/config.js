// GET /api/config — exposes the PUBLIC Supabase settings to the static pages
// as `window.EK_CONFIG`, so no keys are hard-coded in the HTML.
// Only the URL and the anon (public) key are sent; the anon key is safe in
// the browser because every table is protected by Row Level Security.
export default function handler(req, res) {
  const cfg = {
    supabaseUrl: process.env.SUPABASE_URL || '',
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
  };
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.status(200).send(`window.EK_CONFIG = ${JSON.stringify(cfg)};`);
}
