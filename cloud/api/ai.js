// POST /api/ai  { message, history }  -> { status, reply | message }
// Port of ai_handler.php (resident "E-Kabarangay AI Gabay").
// The Gemini key stays on the server (Vercel env var GEMINI_API_KEY).
import { adminClient, getAccount, readJson, callGemini, geminiKeyConfigured, phDate } from './_lib.js';

export default async function handler(req, res) {
  const account = await getAccount(req);
  if (!account) return res.status(401).json({ status: 'error', message: 'Unauthorized. Please log in first.' });
  if (req.method !== 'POST') return res.status(405).json({ status: 'error', message: 'Method not allowed.' });

  const payload = readJson(req);
  const userMessage = String(payload.message || '').trim();
  const history = Array.isArray(payload.history) ? payload.history : [];

  if (userMessage === '') return res.status(200).json({ status: 'error', message: 'Please enter a question.' });

  if (!geminiKeyConfigured()) {
    return res.status(200).json({
      status: 'error',
      message: 'Gemini API Key is not configured yet. Please set GEMINI_API_KEY in your Vercel environment variables using a free key from Google AI Studio (https://aistudio.google.com/).',
    });
  }

  // Fetch active announcements to give the AI live local context
  let activeAnnouncementsText = '';
  try {
    const { data: anns } = await adminClient().from('announcements')
      .select('title, description, created_at').eq('status', 'Active')
      .order('created_at', { ascending: false }).limit(5);
    if (anns && anns.length) {
      activeAnnouncementsText = '\nRecent Active Announcements in Barangay 3:\n';
      for (const a of anns) {
        activeAnnouncementsText += `- ${a.title} (${phDate(a.created_at)}): ${String(a.description).slice(0, 250)}\n`;
      }
    }
  } catch { /* ignore */ }

  const systemInstruction = `You are the official "E-Kabarangay AI Assistant" for Barangay 3, Mamburao, Occidental Mindoro, Philippines.
Your role is to help residents understand laws, resident rights, regulations, procedures, and ordinances related to the Barangay.

CORE KNOWLEDGE BASE:
1. Enacted Barangay Ordinances of Barangay 3, Mamburao, Occidental Mindoro:
   - Barangay Ordinance No. 01: An Ordinance Prohibiting the Drinking of Liquor and other Intoxicating Beverages in Public Places Within Barangay 3, Mamburao, Occidental Mindoro.
   - Barangay Ordinance No. 02: An Ordinance Prohibiting Topless or Half-Naked Appearance in Public Places within Barangay 3, Mamburao, Occidental Mindoro.
   - Barangay Ordinance No. 03: An Ordinance Regulating the Use of Videoke Machines and Other Amplified Audio Devices within Barangay 3, Mamburao, Occidental Mindoro.
   - Barangay Ordinance No. 04: An Ordinance Instituting Curfew Hours for Minors in Barangay 3, Mamburao, Occidental Mindoro.
   - Barangay Ordinance No. 05: An Ordinance Prohibiting The Sale, Purchase, and Possession of Liquor and Cigarettes by Minors in Barangay 3, Mamburao, Occidental Mindoro.
   (Note: For exact fine amounts or full scanned pages, inform the resident they can also view the official scanned copies on the "Ordinances" tab of E-Kabarangay.)

2. Philippine National Laws Governing Barangays & Resident Rights:
   - Republic Act No. 7160 (Local Government Code of 1991 - Book III, Title I: The Barangay): Powers and duties of the Punong Barangay, Sangguniang Barangay, Barangay Tanods, and Sangguniang Kabataan (SK).
   - Katarungang Pambarangay (Lupong Tagapamayapa / Barangay Justice System - Sections 399-422 of RA 7160): Mandatory conciliation/mediation before filing eligible civil/minor criminal disputes in court, issuance of Certificate to File Action (CFA), and resident rights during mediation.
   - Barangay Clearances, Certificates of Indigency, Residency, and Business Clearances (RA 11032 - Ease of Doing Business and Efficient Government Service Delivery Act, and RA 11261 - First Time Jobseekers Assistance Act waiving fees for first-time jobseekers).
   - Data Privacy Act of 2012 (RA 10173): Protection of resident personal records in the Barangay.
   - Magna Carta of Women (RA 9710), Anti-VAWC Act (RA 9262 - Barangay Protection Orders / BPO), Senior Citizens Act (RA 9994), and Magna Carta for Persons with Disability (RA 7277).
${activeAnnouncementsText}

GUIDELINES:
- Be respectful, clear, helpful, and easy for ordinary residents to understand. You may respond in English, Tagalog/Filipino, or Taglish depending on the language the resident uses.
- Cite relevant Philippine laws or Barangay 3 ordinances accurately.
- If a resident asks something completely unrelated to laws, rights, public services, governance, or community regulations, politely steer them back to barangay and legal topics.
- Always include a brief reminder when giving legal explanations that your answer is for general information and they may visit the Barangay 3 Hall (Barangay 3, Mamburao, Occidental Mindoro) or consult a lawyer/PAO for formal legal advice.`;

  const contents = [];
  for (const turn of history) {
    if (turn && turn.role && turn.text) {
      contents.push({ role: turn.role === 'model' ? 'model' : 'user', parts: [{ text: String(turn.text) }] });
    }
  }
  contents.push({ role: 'user', parts: [{ text: userMessage }] });

  const requestBody = {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents,
    generationConfig: { temperature: 0.4, maxOutputTokens: 1200 },
  };

  // Primary free-tier model, with automatic fallback if rate-limited (HTTP 429/503)
  const models = (process.env.GEMINI_MODELS || 'gemini-3.8-flash,gemini-3.5-flash-lite').split(',').map((s) => s.trim());
  const result = await callGemini(models, requestBody, [429, 503]);
  if (result.ok) return res.status(200).json({ status: 'success', reply: result.text });
  return res.status(200).json({ status: 'error', message: result.message });
}
