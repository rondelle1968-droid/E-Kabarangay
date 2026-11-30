// One-time copy of the old local uploads into Supabase Storage.
//   Upload/id_pictures/*   -> uploads/id_pictures/*
//   Upload/announcement/*  -> uploads/announcement/*
// (Upload/ordinance is deployed with the website itself.)
//
// Usage (from the cloud/ folder, after `npm install`):
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/upload-files.mjs ../Upload
// PowerShell:
//   $env:SUPABASE_URL="..."; $env:SUPABASE_SERVICE_ROLE_KEY="..."; node scripts/upload-files.mjs ../Upload
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

const root = process.argv[2] || '../Upload';
const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY first.');
  process.exit(1);
}
const db = createClient(url, key, { auth: { persistSession: false } });

const types = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.mp4': 'video/mp4', '.webm': 'video/webm' };

let ok = 0;
let failed = 0;
for (const folder of ['id_pictures', 'announcement']) {
  const dir = path.join(root, folder);
  if (!fs.existsSync(dir)) continue;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    if (!fs.statSync(file).isFile()) continue;
    const { error } = await db.storage.from('uploads').upload(`${folder}/${name}`, fs.readFileSync(file), {
      contentType: types[path.extname(name).toLowerCase()] || 'application/octet-stream',
      upsert: true,
    });
    if (error) { failed++; console.error(`FAILED ${folder}/${name}: ${error.message}`); } else { ok++; console.log(`uploaded ${folder}/${name}`); }
  }
}
console.log(`\nDone: ${ok} uploaded, ${failed} failed.`);
