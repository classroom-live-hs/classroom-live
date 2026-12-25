'use strict';
/* مزوّد الذكاء الاصطناعي (Google Gemini). لو ما فيه مفتاح، كل الدوال ترمي ai_disabled
   والمنصة تكمل شغل عادي بدون أي خصائص ذكاء اصطناعي. */

const KEY = process.env.GEMINI_API_KEY || '';
/* مفتاح تشغيل صريح: حتى لو المفتاح موجود، ما تشتغل أي خاصية قبل AI_ENABLED=1 */
const FLAG = process.env.AI_ENABLED === '1';
const MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const BASE = (process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
const TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS || 30000);

function enabled() { return !!KEY && FLAG; }
function configured() { return !!KEY; }
function modelName() { return MODEL; }

function parseJson(text) {
  if (!text) throw new Error('رد فارغ من المزوّد');
  let s = String(text).trim();
  s = s.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = s.search(/[[{]/);
  if (start < 0) throw new Error('الرد ليس JSON');
  const openCh = s[start];
  const closeCh = openCh === '{' ? '}' : ']';
  const end = s.lastIndexOf(closeCh);
  const slice = s.slice(start, end + 1);
  try { return JSON.parse(slice); } catch (e) { throw new Error('تعذّر قراءة رد المزوّد'); }
}

async function generate(prompt, { temperature = 0.3, maxTokens = 1200 } = {}) {
  if (!KEY) { const e = new Error('ai_disabled'); e.code = 'ai_disabled'; throw e; }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(BASE + '/models/' + encodeURIComponent(MODEL) + ':generateContent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': KEY },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature, maxOutputTokens: maxTokens, responseMimeType: 'application/json' },
      }),
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = (data && data.error && data.error.message) || ('HTTP ' + res.status);
      const err = new Error(msg); err.status = res.status; throw err;
    }
    const cand = data && data.candidates && data.candidates[0];
    const parts = (cand && cand.content && cand.content.parts) || [];
    const text = parts.map((p) => p.text || '').join('').trim();
    return parseJson(text);
  } finally { clearTimeout(timer); }
}

const RULES = 'أنت مساعد تعليمي داخل منصة حصة عربية. اكتب بالعربية الفصحى المبسطة. ' +
  'لا تخترع معلومات خارج ما أُعطي لك. أعد JSON فقط بدون أي نص إضافي.';

async function generateQuestions({ source, subject = '', grade = '', count = 5 }) {
  const prompt = RULES + '\n\n' +
    'اقترح ' + count + ' أسئلة قصيرة مناسبة للفصل من النص التالي.\n' +
    (subject ? 'المادة: ' + subject + '\n' : '') +
    (grade ? 'الصف: ' + grade + '\n' : '') +
    'النص:\n' + source + '\n\n' +
    'أعد JSON بالشكل: {"questions": ["سؤال ١", "سؤال ٢", ...]} — كل سؤال سطر واحد، صياغة واضحة، وبدون ترقيم داخل النص.';
  const out = await generate(prompt, { temperature: 0.5, maxTokens: 800 });
  const list = Array.isArray(out) ? out : (out.questions || out.items || []);
  return list.map((x) => String(typeof x === 'string' ? x : (x && x.text) || '').trim())
    .filter((x) => x.length > 3).slice(0, count);
}

module.exports = { enabled, configured, modelName, generate, generateQuestions };
