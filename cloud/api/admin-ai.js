// POST /api/admin-ai  { message } -> { response }
// Port of admin_ai_api.php (admin "Barangay AI Assistant").
import { adminClient, getAccount, readJson, callGemini, geminiKeyConfigured } from './_lib.js';

// SELECT x, COUNT(*) ... GROUP BY x  (MariaDB returns groups sorted by key)
function groupCount(rows, key) {
  const map = new Map();
  for (const r of rows) {
    const k = r[key] ?? null;
    const norm = k === null ? null : String(k).toLowerCase();
    if (!map.has(norm)) map.set(norm, { [key]: k, count: 0 });
    map.get(norm).count++;
  }
  return [...map.values()].sort((a, b) => String(a[key] ?? '').localeCompare(String(b[key] ?? '')));
}

export default async function handler(req, res) {
  const account = await getAccount(req);
  if (!account || Number(account.is_admin) !== 1) return res.status(200).json({ response: 'Unauthorized access.' });

  const input = readJson(req);
  const userMessage = String(input.message || '').trim();
  if (!userMessage) return res.status(200).json({ response: 'Please provide a question or instruction.' });

  let dbContext;
  try {
    const db = adminClient();
    const [{ count: totalHouseholds }, { count: totalFamilies }, { data: residents, error }] = await Promise.all([
      db.from('households').select('*', { count: 'exact', head: true }),
      db.from('family_groups').select('*', { count: 'exact', head: true }),
      db.from('residents')
        .select('id, first_name, middle_name, last_name, sex, dob, civil_status, employment_status, educational_attainment, contact_no, pregnancy_status, breastfeeding_type, address(street, barangay, municipality, address_type)')
        .eq('status', 'Approved'),
    ]);
    if (error) throw error;

    const allResidents = residents.map((r) => {
      const cur = (r.address || []).find((a) => String(a.address_type).toLowerCase() === 'current') || {};
      const { address, ...rest } = r;
      return { ...rest, street: cur.street ?? null, barangay: cur.barangay ?? null, municipality: cur.municipality ?? null };
    });

    dbContext = {
      total_residents: residents.length,
      total_households: totalHouseholds || 0,
      total_families: totalFamilies || 0,
      gender_breakdown: groupCount(residents, 'sex'),
      employment_breakdown: groupCount(residents, 'employment_status'),
      pregnancy_breakdown: groupCount(residents, 'pregnancy_status'),
      residents_records: allResidents,
    };
  } catch (e) {
    return res.status(200).json({ response: 'Database error retrieving context for AI: ' + e.message });
  }

  if (!geminiKeyConfigured()) return res.status(200).json({ response: 'Gemini API Key is not configured in the Vercel environment variables.' });

  const systemInstruction = 'You are an intelligent Barangay Admin AI Assistant for E-Kabarangay. '
    + 'You have direct access to the system database records provided in JSON format below. '
    + "Your task is to answer the administrator's natural-language queries accurately based exclusively on this database data (such as calculating the percentage of male and female residents, counting total residents or unemployed individuals, retrieving complete profile details of a specific resident, or summarizing any other available records). "
    + 'CRITICAL REQUIREMENT: Detect the exact language used by the administrator (such as English or Tagalog/Filipino) and respond fluently in that exact same language. '
    + 'Database Context: ' + JSON.stringify(dbContext);

  const requestBody = {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [{ role: 'user', parts: [{ text: userMessage }] }],
    generationConfig: { temperature: 0.4, maxOutputTokens: 1200 },
  };

  const models = (process.env.GEMINI_ADMIN_MODELS
    || 'gemini-3.8-flash,gemini-3.5-flash-lite,gemini-1.5-flash,gemini-1.5-pro,gemini-pro').split(',').map((s) => s.trim());
  const result = await callGemini(models, requestBody, [429, 503, 404]);
  if (result.ok) return res.status(200).json({ response: result.text.trim() });
  return res.status(200).json({ response: `Sorry, an error occurred while communicating with the AI service. (${result.message})` });
}
