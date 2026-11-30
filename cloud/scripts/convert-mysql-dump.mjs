// Converts the phpMyAdmin/MySQL dump (bhps_db.sql) into PostgreSQL INSERTs
// for Supabase. Usage:
//   node scripts/convert-mysql-dump.mjs ../bhps_db.sql supabase/data.sql
import fs from 'node:fs';

const [, , src = '../bhps_db.sql', out = 'supabase/data.sql'] = process.argv;
const sql = fs.readFileSync(src, 'utf8');

// Split the dump into statements, respecting quoted strings.
function statements(text) {
  const result = [];
  let cur = '';
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    cur += ch;
    if (inStr) {
      if (ch === '\\') { cur += text[++i]; continue; }
      if (ch === "'") {
        if (text[i + 1] === "'") { cur += text[++i]; continue; }
        inStr = false;
      }
    } else if (ch === "'") {
      inStr = true;
    } else if (ch === ';') {
      result.push(cur.trim());
      cur = '';
    }
  }
  return result;
}

// Rewrite one MySQL INSERT into PostgreSQL syntax.
function convertInsert(stmt) {
  let outStr = '';
  let inStr = false;
  for (let i = 0; i < stmt.length; i++) {
    const ch = stmt[i];
    if (inStr) {
      if (ch === '\\') {
        const nx = stmt[i + 1];
        i++;
        if (nx === "'") outStr += "''";
        else if (nx === '\\') outStr += '\\\\';
        else if (nx === 'n') outStr += '\\n';
        else if (nx === 'r') outStr += '\\r';
        else if (nx === 't') outStr += '\\t';
        else if (nx === '0') outStr += '';
        else if (nx === 'Z') outStr += '\\x1a';
        else if (nx === '"') outStr += '"';
        else outStr += nx;
        continue;
      }
      if (ch === "'") {
        if (stmt[i + 1] === "'") { outStr += "''"; i++; continue; }
        inStr = false;
      }
      outStr += ch;
    } else if (ch === "'") {
      inStr = true;
      outStr += "E'";
    } else if (ch === '`') {
      outStr += '"';
    } else {
      outStr += ch;
    }
  }
  return outStr.replace(/^INSERT INTO "(\w+)"/, 'INSERT INTO public."$1"');
}

const order = ['accounts', 'households', 'family_groups', 'residents', 'address', 'household_info',
  'announcements', 'comments', 'document_requests', 'admin_archived_request', 'archived_requests',
  'archived_residents', 'notifications', 'audit_logs'];

const inserts = statements(sql)
  .map((s) => s.replace(/^(--[^\n]*\n|\/\*[\s\S]*?\*\/;?\s*)+/g, '').trim())
  .filter((s) => /^INSERT INTO/i.test(s));

inserts.sort((a, b) => {
  const ta = a.match(/INSERT INTO `(\w+)`/)[1];
  const tb = b.match(/INSERT INTO `(\w+)`/)[1];
  return order.indexOf(ta) - order.indexOf(tb);
});

const header = `-- Generated from bhps_db.sql by scripts/convert-mysql-dump.mjs
-- Run in Supabase SQL Editor AFTER schema.sql.
-- MySQL timestamps were stored in Philippine time, so they are read as Asia/Manila.
set time zone 'Asia/Manila';
begin;
set constraints all deferred;  -- households <-> residents reference each other
`;
const footer = `
commit;
select public.ek_reset_sequences();
`;

fs.writeFileSync(out, header + inserts.map(convertInsert).join('\n\n') + '\n' + footer);
console.log(`Wrote ${inserts.length} INSERT statements to ${out}`);
