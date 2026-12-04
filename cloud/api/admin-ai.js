// POST /api/admin-ai  { message, history? } -> { response }
// Admin "Barangay AI Assistant": answers questions about the barangay records.
//
// The statistics (totals, PWD list, seniors, pregnant, per street, requests ...) are
// computed HERE, exactly like the Admin Dashboard does, and handed to the model ready-made.
// The model only has to read and present them, so answers such as
// "Ilan ang PWD at sino-sino sila?" are exact and list every name.
import { adminClient, getAccount, readJson, callGemini, geminiKeyConfigured, phDate } from './_lib.js';

const eq = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
const clean = (v) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim());

function ageOf(dob) {
  if (!dob) return null;
  const now = new Date(Date.now() + 8 * 3600e3);           // Philippine date
  const d = new Date(dob + 'T00:00:00Z');
  let a = now.getUTCFullYear() - d.getUTCFullYear();
  const m = now.getUTCMonth() - d.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < d.getUTCDate())) a--;
  return a;
}

function fullName(r) {
  return [r.first_name, clean(r.middle_name), r.last_name].filter(Boolean).join(' ');
}

// { label: count } sorted by count (desc), case-insensitive grouping
function countBy(values) {
  const map = new Map();
  for (const v of values) {
    const label = clean(v) || 'Not specified';
    const key = label.toLowerCase();
    if (!map.has(key)) map.set(key, { label, count: 0 });
    map.get(key).count++;
  }
  return Object.fromEntries([...map.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .map((g) => [g.label, g.count]));
}

const person = (r) => ({ name: r.name, age: r.age, sex: r.sex, street: r.street });

export async function buildContext() {
  const db = adminClient();
  const [resQ, arcQ, hhQ, famQ, docQ, offQ, annQ] = await Promise.all([
    db.from('residents')
      .select('id, first_name, middle_name, last_name, sex, dob, civil_status, religion, place_of_birth, employment_status, educational_attainment, contact_no, family_planning, pregnancy_status, breastfeeding_type, is_pwd, pwd_details, household_id, family_group_id, status, address(street, barangay, municipality, address_type, residence_type), household_info(toilet_type, water_source, iodized_salt, iron_fortified_rice)'),
    db.from('archived_residents').select('resident_id'),
    db.from('households').select('id, household_head_id'),
    db.from('family_groups').select('id, household_id, family_name, family_head_id'),
    db.from('document_requests').select('resident_id, document_type, purpose, status, date_requested').order('date_requested', { ascending: false }),
    db.from('barangay_officials').select('position, full_name, committee, sort_order').order('sort_order').order('id'),
    db.from('announcements').select('title, created_at').eq('status', 'Active').order('created_at', { ascending: false }).limit(10),
  ]);
  if (resQ.error) throw resQ.error;

  const archivedIds = new Set((arcQ.data || []).map((a) => a.resident_id));
  const byId = new Map();
  const all = (resQ.data || []).map((r) => {
    const cur = (r.address || []).find((a) => eq(a.address_type, 'current')) || {};
    const hh = (r.household_info || [])[0] || {};
    const row = {
      id: r.id,
      name: fullName(r),
      sex: r.sex,
      age: ageOf(r.dob),
      birthdate: r.dob,
      civil_status: r.civil_status,
      religion: r.religion,
      place_of_birth: r.place_of_birth,
      employment: r.employment_status,
      education: r.educational_attainment,
      contact_no: r.contact_no,
      street: clean(cur.street),
      residence_type: clean(cur.residence_type),
      is_pwd: eq(r.is_pwd, 'Yes') ? 'Yes' : 'No',
      disability: eq(r.is_pwd, 'Yes') ? (clean(r.pwd_details) || 'Not specified') : null,
      family_planning: clean(r.family_planning),
      pregnancy_status: clean(r.pregnancy_status),
      breastfeeding_type: clean(r.breastfeeding_type),
      toilet_type: clean(hh.toilet_type),
      water_source: clean(hh.water_source),
      iodized_salt: clean(hh.iodized_salt),
      iron_fortified_rice: clean(hh.iron_fortified_rice),
      household_id: r.household_id,
      family_group_id: r.family_group_id,
      account_status: r.status,
    };
    byId.set(r.id, row);
    return row;
  });

  // Same rule as the Admin Dashboard: approved and not archived
  const residents = all.filter((r) => eq(r.account_status, 'Approved') && !archivedIds.has(r.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  const pending = all.filter((r) => eq(r.account_status, 'Pending') && !archivedIds.has(r.id));

  const pwd = residents.filter((r) => r.is_pwd === 'Yes');
  const seniors = residents.filter((r) => r.age !== null && r.age >= 60);
  const minors = residents.filter((r) => r.age !== null && r.age < 18);
  const youth = residents.filter((r) => r.age !== null && r.age >= 15 && r.age <= 30);
  const pregnant = residents.filter((r) => eq(r.pregnancy_status, 'Pregnant'));
  const withInfant = residents.filter((r) => eq(r.pregnancy_status, 'Delivered')
    || (r.breastfeeding_type && !eq(r.breastfeeding_type, 'None')));
  const breastfeeding = residents.filter((r) => r.breastfeeding_type && !eq(r.breastfeeding_type, 'None'));
  const unemployed = residents.filter((r) => /unemploy|walang trabaho/i.test(r.employment || ''));

  const ageBrackets = { '0-3 (infants)': withInfant.length, '4-14': 0, '15-30 (youth)': 0, '31-59': 0, '60+ (seniors)': 0 };
  for (const r of residents) {
    if (r.age === null) continue;
    if (r.age >= 4 && r.age <= 14) ageBrackets['4-14']++;
    else if (r.age >= 15 && r.age <= 30) ageBrackets['15-30 (youth)']++;
    else if (r.age >= 31 && r.age <= 59) ageBrackets['31-59']++;
    else if (r.age >= 60) ageBrackets['60+ (seniors)']++;
  }

  const pct = (n) => (residents.length ? Math.round((n / residents.length) * 1000) / 10 + '%' : '0%');
  const nameOf = (id) => (byId.get(id) ? byId.get(id).name : null);

  const docs = docQ.data || [];
  const families = (famQ.data || []).map((f) => ({
    family_name: f.family_name, household_id: f.household_id, family_head: nameOf(f.family_head_id),
    members: residents.filter((r) => r.family_group_id === f.id).map((r) => r.name),
  }));
  const households = (hhQ.data || []).map((h) => ({
    household_id: h.id, household_head: nameOf(h.household_head_id),
    members: residents.filter((r) => r.household_id === h.id).length,
  }));

  return {
    generated_at_ph: new Date().toLocaleString('en-US', { timeZone: 'Asia/Manila' }),
    barangay: 'Barangay 3, Mamburao, Occidental Mindoro',
    note: 'All statistics count ONLY approved, non-archived residents (same as the Admin Dashboard). They are already computed — use them as-is.',
    summary: {
      total_residents: residents.length,
      total_households: households.length,
      total_families: families.length,
      pending_registrations: pending.length,
      archived_residents: archivedIds.size,
      gender: countBy(residents.map((r) => r.sex)),
      gender_percent: { Male: pct(residents.filter((r) => eq(r.sex, 'Male')).length), Female: pct(residents.filter((r) => eq(r.sex, 'Female')).length) },
      age_brackets: ageBrackets,
      seniors_60_up: seniors.length,
      minors_below_18: minors.length,
      youth_15_30: youth.length,
      civil_status: countBy(residents.map((r) => r.civil_status)),
      employment_status: countBy(residents.map((r) => r.employment)),
      educational_attainment: countBy(residents.map((r) => r.education)),
      religion: countBy(residents.map((r) => r.religion)),
      residents_per_street: countBy(residents.map((r) => r.street)),
      residence_type: countBy(residents.map((r) => r.residence_type)),
      toilet_type: countBy(residents.map((r) => r.toilet_type)),
      water_source: countBy(residents.map((r) => r.water_source)),
      iodized_salt_users: residents.filter((r) => eq(r.iodized_salt, 'Yes')).length,
      iron_fortified_rice_users: residents.filter((r) => eq(r.iron_fortified_rice, 'Yes')).length,
    },
    pwd: {
      total_pwd: pwd.length,
      percent_of_residents: pct(pwd.length),
      by_type_of_disability: countBy(pwd.map((r) => r.disability)),
      list: pwd.map((r) => ({ ...person(r), type_of_disability: r.disability })),
    },
    seniors_list: seniors.map(person),
    pregnant: { total: pregnant.length, list: pregnant.map(person) },
    breastfeeding: { total: breastfeeding.length, by_type: countBy(breastfeeding.map((r) => r.breastfeeding_type)), list: breastfeeding.map((r) => ({ ...person(r), type: r.breastfeeding_type })) },
    mothers_with_infants: { total: withInfant.length, list: withInfant.map(person) },
    unemployed: { total: unemployed.length, list: unemployed.map(person) },
    pending_registrations_list: pending.map((r) => ({ name: r.name, sex: r.sex, age: r.age, street: r.street })),
    document_requests: {
      total: docs.length,
      by_status: countBy(docs.map((d) => d.status)),
      by_type: countBy(docs.map((d) => d.document_type)),
      pending_list: docs.filter((d) => eq(d.status, 'Pending')).slice(0, 60)
        .map((d) => ({ resident: nameOf(d.resident_id), document: d.document_type, purpose: d.purpose, date: phDate(d.date_requested) })),
      recent: docs.slice(0, 25).map((d) => ({ resident: nameOf(d.resident_id), document: d.document_type, status: d.status, date: phDate(d.date_requested) })),
    },
    households,
    families,
    barangay_officials: (offQ.data || []).map((o) => ({ position: o.position, name: o.full_name, committee: o.committee || undefined })),
    active_announcements: (annQ.data || []).map((a) => `${a.title} (${phDate(a.created_at)})`),
    residents_records: residents.map(({ id, account_status, household_id, family_group_id, ...r }) => ({ ...r, household_id, family_group_id })),
  };
}

export default async function handler(req, res) {
  const account = await getAccount(req);
  if (!account || Number(account.is_admin) !== 1) return res.status(200).json({ response: 'Unauthorized access.' });

  const input = readJson(req);
  const userMessage = String(input.message || '').trim();
  if (!userMessage) return res.status(200).json({ response: 'Please provide a question or instruction.' });
  const history = Array.isArray(input.history) ? input.history.slice(-12) : [];

  if (!geminiKeyConfigured()) return res.status(200).json({ response: 'Gemini API Key is not configured in the Vercel environment variables.' });

  let dbContext;
  try {
    dbContext = await buildContext();
  } catch (e) {
    return res.status(200).json({ response: 'Database error retrieving context for AI: ' + e.message });
  }

  const systemInstruction = `You are the "Barangay AI Assistant" of the E-Kabarangay Admin Portal of Barangay 3, Mamburao, Occidental Mindoro.
You help the barangay administrator by answering questions about the barangay's records, using ONLY the BARANGAY DATA (JSON) below.

HOW TO ANSWER
1. Use the pre-computed numbers in "summary", "pwd", "seniors_list", "pregnant", "document_requests", etc. Do NOT recount by hand when a ready-made number exists.
   - PWD / Persons with Disability / may kapansanan  -> "pwd" (total_pwd, by_type_of_disability, list).
   - Senior citizens -> "seniors_list" / summary.seniors_60_up.   Pregnant / buntis -> "pregnant".
   - Unemployed -> "unemployed".   Pending registrations -> "pending_registrations_list".
   - Barangay officials -> "barangay_officials".
2. When the admin asks WHO ("sino", "sino-sino", "list", "pangalan"), give the COMPLETE list: a numbered list of EVERY matching name with the useful details (age, sex, street, and type of disability for PWD). Never shorten it to "and others" / "at iba pa".
3. Always start with a direct answer (the number), then the list or breakdown.
4. For questions about a specific resident, search "residents_records" by name (case-insensitive, partial match allowed) and show the profile. If several match, list them all.
5. For questions the data cannot answer, say clearly that the record is not in the system. Never invent names, numbers or details.
6. Follow-up questions ("sino sila?", "ilan doon ang babae?") refer to the previous answer in the conversation.
7. Reply in the same language the admin uses (English, Tagalog/Filipino or Taglish). Be concise and well-organized; use **bold** for key numbers and "1." numbered lists or "- " bullet lists.

BARANGAY DATA (JSON):
${JSON.stringify(dbContext)}`;

  const contents = [];
  for (const turn of history) {
    if (turn && turn.text && (turn.role === 'user' || turn.role === 'assistant' || turn.role === 'model')) {
      contents.push({ role: turn.role === 'user' ? 'user' : 'model', parts: [{ text: String(turn.text).slice(0, 6000) }] });
    }
  }
  // Gemini requires the conversation to start with a user turn
  while (contents.length && contents[0].role !== 'user') contents.shift();
  contents.push({ role: 'user', parts: [{ text: userMessage }] });

  const requestBody = {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents,
    generationConfig: { temperature: 0.2, maxOutputTokens: 8192 },
  };

  const models = (process.env.GEMINI_ADMIN_MODELS
    || 'gemini-3.8-flash,gemini-3.5-flash-lite,gemini-1.5-flash,gemini-1.5-pro,gemini-pro').split(',').map((s) => s.trim());
  const result = await callGemini(models, requestBody, [429, 500, 503, 404]);
  if (result.ok) return res.status(200).json({ response: result.text.trim() });
  return res.status(200).json({ response: `Sorry, an error occurred while communicating with the AI service. (${result.message})` });
}
