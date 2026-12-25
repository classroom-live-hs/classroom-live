'use strict';
/* مزوّد الذكاء الاصطناعي (Google Gemini). لو ما فيه مفتاح، كل الدوال ترمي ai_disabled
   والمنصة تكمل شغل عادي بدون أي خصائص ذكاء اصطناعي. */

const KEY = process.env.GEMINI_API_KEY || '';
const MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const BASE = (process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
const TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS || 30000);

function enabled() { return !!KEY; }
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

async function gradeAnswer({ question, modelAnswer, answer }) {
  const prompt = RULES + '\n\n' +
    'صحّح إجابة الطالب مقابل السؤال والإجابة النموذجية.\n' +
    'السؤال: ' + question + '\n' +
    (modelAnswer ? 'الإجابة النموذجية: ' + modelAnswer + '\n' : '') +
    'إجابة الطالب: ' + answer + '\n\n' +
    'أعد كائن JSON بالحقول: score (رقم من 0 إلى 100)، verdict (correct أو partial أو wrong)، note (ملاحظة قصيرة للطالب بالعربية، أقل من 140 حرفًا، تشير لما ينقص أو تصحح الخطأ).';
  const out = await generate(prompt, { temperature: 0.2, maxTokens: 400 });
  const score = Math.max(0, Math.min(100, Number(out.score)));
  const verdict = ['correct', 'partial', 'wrong'].includes(out.verdict) ? out.verdict
    : (score >= 70 ? 'correct' : score >= 40 ? 'partial' : 'wrong');
  const note = String(out.note || '').slice(0, 200);
  return { score: Number.isFinite(score) ? score : 0, verdict, note };
}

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

async function summarizeClass(data) {
  const prompt = RULES + '\n\n' +
    'اكتب ملخصًا قصيرًا لحصة صف بناءً على البيانات التالية.\n' +
    JSON.stringify(data) + '\n\n' +
    'أعد JSON بالشكل: {"summary": "٣ إلى ٥ جمل عن مستوى الصف وما لاحظته", "strengths": ["نقطة قوة", "..."], "gaps": ["نقطة ضعف", "..."]}. ' +
    'اجعل strengths و gaps من عنصر إلى ثلاثة عناصر، واذكر أسماء الطلاب فقط لو كانت البيانات تدعم ذلك.';
  const out = await generate(prompt, { temperature: 0.3, maxTokens: 700 });
  const arr = (v) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean).slice(0, 4) : []);
  return {
    summary: String(out.summary || '').trim().slice(0, 900),
    strengths: arr(out.strengths),
    gaps: arr(out.gaps),
  };
}

module.exports = { enabled, modelName, generate, gradeAnswer, generateQuestions, summarizeClass };
