'use strict';
/**
 * منصة الحصة — النسخة الأون لاين (v0.1)
 * بدون أي مكتبات خارجية: http + node:sqlite + crypto من Node نفسه.
 * التشغيل:  node server.js   (أو npm start)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { q, uid, DATA_DIR, DB_PATH } = require('./src/db');
const { hashSecret, verifySecret, signSession, readSession } = require('./src/auth');
const ai = require('./src/ai');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const SECURE_COOKIES = process.env.COOKIE_SECURE === '1';
const SESSION_MAX_AGE = 30 * 24 * 3600;

/* ------------------------------------------------------------------ */
/* أدوات HTTP صغيرة                                                     */
/* ------------------------------------------------------------------ */
function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}
function fail(res, status, message) { json(res, status, { error: message }); }

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 64 * 1024) { reject(new Error('too_large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('bad_json')); }
    });
    req.on('error', reject);
  });
}

function cookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { out[k] = part.slice(i + 1).trim(); }
  }
  return out;
}

function setSession(res, payload) {
  const token = signSession(payload, SESSION_MAX_AGE * 1000);
  res.setHeader('Set-Cookie', `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE}` + (SECURE_COOKIES ? '; Secure' : ''));
}
function clearSession(res) {
  res.setHeader('Set-Cookie', 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + (SECURE_COOKIES ? '; Secure' : ''));
}

function clean(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/\s+/g, ' ').trim().slice(0, max);
}
function cleanMultiline(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}

const attempts = new Map();
function tooMany(key, limit, windowMs) {
  const now = Date.now();
  const rec = attempts.get(key);
  if (!rec || now > rec.reset) { attempts.set(key, { count: 1, reset: now + (windowMs || 5 * 60 * 1000) }); return false; }
  rec.count += 1;
  return rec.count > (limit || 15);
}
function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket.remoteAddress || 'unknown';
}

/* ------------------------------------------------------------------ */
/* أكواد الصفوف                                                         */
/* ------------------------------------------------------------------ */
// رقم الحصة: خمسة أرقام، سهل على الطفل ينقله من السبورة
function newClassCode() {
  for (let attempt = 0; attempt < 60; attempt++) {
    const code = String(crypto.randomInt(10000, 100000));
    if (!q('SELECT 1 AS x FROM classes WHERE code = ?').get(code)) return code;
  }
  throw new Error('class_code_exhausted');
}

/* ------------------------------------------------------------------ */
/* السبورة: تخزين الخطوط بإحداثيات نسبية 0..1                            */
/* ------------------------------------------------------------------ */
const MAX_STROKES = 400;
const MAX_POINTS = 4000;

function normalizeStrokes(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  let total = 0;
  for (const stroke of input.slice(0, MAX_STROKES)) {
    if (!stroke || !Array.isArray(stroke.p)) continue;
    const color = typeof stroke.c === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(stroke.c) ? stroke.c : '#0f172a';
    const width = Math.max(0.001, Math.min(0.2, Number(stroke.w) || 0.012));
    const pts = [];
    for (const point of stroke.p.slice(0, 800)) {
      if (!Array.isArray(point)) continue;
      const x = Number(point[0]);
      const y = Number(point[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      pts.push([Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);
      total++;
      if (total >= MAX_POINTS) break;
    }
    if (pts.length) out.push({ c: color, w: width, p: pts });
    if (total >= MAX_POINTS) break;
  }
  return out;
}
function parseBoard(raw) {
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; } catch { return []; }
}

/* ------------------------------------------------------------------ */
/* حالة الصف (snapshot)                                                 */
/* ------------------------------------------------------------------ */
function totalsByStudent(classId) {
  const rows = q(`SELECT a.student_id AS sid,
                         SUM(a.stars + CASE WHEN a.review = 'correct' THEN 2 ELSE 0 END) AS pts,
                         COUNT(*) AS answered
                  FROM answers a JOIN questions qn ON qn.id = a.question_id
                  WHERE qn.class_id = ?
                  GROUP BY a.student_id`).all(classId);
  const map = new Map();
  for (const r of rows) map.set(r.sid, { points: Number(r.pts || 0), answered: Number(r.answered || 0) });
  return map;
}

function teacherState(cls) {
  const students = q('SELECT id, name, avatar, locked FROM students WHERE class_id = ? ORDER BY created_at, name').all(cls.id);
  const question = q('SELECT * FROM questions WHERE class_id = ? ORDER BY created_at DESC LIMIT 1').get(cls.id);
  const answers = question
    ? q(`SELECT a.id, a.student_id, a.text, a.board, a.stars, a.review, a.note, a.created_at,
                a.ai_score, a.ai_note, a.ai_verdict, a.ai_state, s.name AS student_name, s.avatar
         FROM answers a JOIN students s ON s.id = a.student_id
         WHERE a.question_id = ? ORDER BY a.created_at`).all(question.id)
    : [];
  const totals = totalsByStudent(cls.id);
  const online = onlineStudents(cls.id);
  const byStudent = new Map(answers.map((a) => [a.student_id, a]));
  const recentQs = q('SELECT id FROM questions WHERE class_id = ? ORDER BY created_at DESC LIMIT 10').all(cls.id).reverse();
  const dotRows = q(`SELECT a.student_id AS sid, a.question_id AS qid, a.review, a.stars
                     FROM answers a JOIN questions qn ON qn.id = a.question_id
                     WHERE qn.class_id = ?`).all(cls.id);
  const dotMap = new Map();
  for (const row of dotRows) {
    if (!dotMap.has(row.sid)) dotMap.set(row.sid, new Map());
    dotMap.get(row.sid).set(row.qid, row.review === 'correct' ? 'ok' : row.review === 'wrong' ? 'no' : 'half');
  }
  const shownRow = q('SELECT answer_id FROM showcase WHERE class_id = ?').get(cls.id);
  const shownId = shownRow && answers.some((a) => a.id === shownRow.answer_id) ? shownRow.answer_id : null;

  return {
    role: 'teacher',
    now: new Date().toISOString(),
    klass: { id: cls.id, name: cls.name, subject: cls.subject || '', grade: cls.grade || '', code: cls.code, locked: !!cls.locked, timerEndsAt: cls.timer_ends_at || null },
    question: question
      ? { id: question.id, text: question.text, status: question.status, createdAt: question.created_at }
      : null,
    showcase: shownId,
    answers: answers.map((a) => ({
      id: a.id, studentId: a.student_id, studentName: a.student_name, avatar: a.avatar || '', text: a.text,
      stars: Number(a.stars || 0), review: a.review, note: a.note || '', createdAt: a.created_at,
      shown: a.id === shownId, board: parseBoard(a.board),
      aiScore: a.ai_score == null ? null : Number(a.ai_score), aiNote: a.ai_note || '',
      aiVerdict: a.ai_verdict || '', aiState: a.ai_state || '',
    })),
    roster: students.map((s) => {
      const a = byStudent.get(s.id);
      const t = totals.get(s.id) || { points: 0, answered: 0 };
      const mineDots = dotMap.get(s.id);
      return {
        id: s.id, name: s.name, avatar: s.avatar || '', locked: !!s.locked,
        points: t.points, answered: t.answered, online: online.has(s.id),
        dots: recentQs.map((qq) => (mineDots && mineDots.get(qq.id)) || ''),
        current: a ? { id: a.id, stars: Number(a.stars || 0), review: a.review, hasBoard: !!a.board } : null,
      };
    }),
    ai: { enabled: ai.enabled(), model: ai.enabled() ? ai.modelName() : null },
    stats: {
      total: students.length,
      online: online.size,
      answered: answers.length,
      pending: answers.filter((a) => a.review === 'pending').length,
      correct: answers.filter((a) => a.review === 'correct').length,
    },
  };
}

function studentState(cls, studentId) {
  const student = q('SELECT id, name, avatar, locked FROM students WHERE id = ? AND class_id = ?').get(studentId, cls.id);
  if (!student) return null;
  const question = q("SELECT * FROM questions WHERE class_id = ? AND status = 'open' ORDER BY created_at DESC LIMIT 1").get(cls.id)
    || q('SELECT * FROM questions WHERE class_id = ? ORDER BY created_at DESC LIMIT 1').get(cls.id);
  const mine = question
    ? q('SELECT * FROM answers WHERE question_id = ? AND student_id = ?').get(question.id, studentId)
    : null;
  const totals = totalsByStudent(cls.id);
  const students = q('SELECT id, name FROM students WHERE class_id = ?').all(cls.id);
  const board = students
    .map((s) => ({ id: s.id, name: s.name, points: (totals.get(s.id) || {}).points || 0 }))
    .sort((a, b) => b.points - a.points || a.name.localeCompare(b.name, 'ar'));
  const minePoints = (totals.get(studentId) || {}).points || 0;
  const rank = board.findIndex((b) => b.id === studentId) + 1;
  const answeredNow = question
    ? Number((q('SELECT COUNT(*) AS n FROM answers WHERE question_id = ?').get(question.id) || {}).n || 0)
    : 0;
  const shown = question
    ? q(`SELECT a.id, a.text, st.name AS student_name
         FROM showcase sc
         JOIN answers a ON a.id = sc.answer_id AND a.question_id = ?
         JOIN students st ON st.id = a.student_id
         WHERE sc.class_id = ?`).get(question.id, cls.id)
    : null;

  return {
    role: 'student',
    now: new Date().toISOString(),
    klass: { id: cls.id, name: cls.name, subject: cls.subject || '', grade: cls.grade || '' },
    me: { id: student.id, name: student.name, avatar: student.avatar || '', points: minePoints, rank },
    canWrite: !cls.locked && !student.locked,
    lockedReason: cls.locked ? 'المعلم أوقف الكتابة مؤقتًا' : (student.locked ? 'المعلم أوقف الكتابة عندك' : ''),
    timerEndsAt: cls.timer_ends_at || null,
    question: question ? { id: question.id, text: question.text, status: question.status } : null,
    myAnswer: mine
      ? {
          id: mine.id, text: mine.text, stars: Number(mine.stars || 0), review: mine.review,
          note: mine.note || '', board: parseBoard(mine.board),
          editable: question.status === 'open' && mine.review === 'pending',
        }
      : null,
    leaderboard: board.slice(0, 10),
    classSize: students.length,
    showcase: shown ? { studentName: shown.student_name, text: shown.text, mine: !!mine && shown.id === mine.id } : null,
    stats: { answered: answeredNow, total: students.length },
  };
}

/* ------------------------------------------------------------------ */
/* البث اللحظي (SSE)                                                     */
/* ------------------------------------------------------------------ */
const rooms = new Map(); // classId -> Set<{ res, role, studentId }>

function room(classId) {
  let set = rooms.get(classId);
  if (!set) { set = new Set(); rooms.set(classId, set); }
  return set;
}
function onlineStudents(classId) {
  const set = new Set();
  for (const e of room(classId)) if (e.role === 's') set.add(e.studentId);
  return set;
}
function writeEvent(res, event, data) {
  try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* dropped */ }
}
function broadcastBoard(classId, answerId, strokes) {
  const set = rooms.get(classId);
  if (!set || !set.size) return;
  for (const entry of set) {
    if (entry.role !== 't') continue;
    try { writeEvent(entry.res, 'board', { answerId, strokes }); } catch { set.delete(entry); }
  }
}

function sendStudentState(classId, studentId) {
  const set = rooms.get(classId);
  if (!set) return;
  const cls = q('SELECT * FROM classes WHERE id = ?').get(classId);
  if (!cls) return;
  for (const entry of set) {
    if (entry.role !== 's' || entry.studentId !== studentId) continue;
    const st = studentState(cls, studentId);
    if (st) writeEvent(entry.res, 'state', st);
  }
}

function broadcast(classId) {
  const set = rooms.get(classId);
  if (!set || !set.size) return;
  const cls = q('SELECT * FROM classes WHERE id = ?').get(classId);
  if (!cls) return;
  for (const entry of [...set]) {
    try {
      if (entry.role === 't') {
        writeEvent(entry.res, 'state', teacherState(cls));
      } else {
        const state = studentState(cls, entry.studentId);
        if (!state) { writeEvent(entry.res, 'kicked', { reason: 'تم حذف حسابك من الصف' }); entry.res.end(); set.delete(entry); continue; }
        writeEvent(entry.res, 'state', state);
      }
    } catch { set.delete(entry); }
  }
}

setInterval(() => {
  for (const set of rooms.values()) {
    for (const entry of set) {
      try { entry.res.write(': ping\n\n'); } catch { set.delete(entry); }
    }
  }
}, 25000).unref();

/* ------------------------------------------------------------------ */
/* جلسات                                                                */
/* ------------------------------------------------------------------ */
function sessionOf(req) { return readSession(cookies(req).sid); }

function authTeacher(req, res) {
  const s = sessionOf(req);
  if (!s || s.r !== 't') { fail(res, 401, 'سجّل دخول المعلم أول'); return null; }
  const t = q('SELECT id, name, email FROM teachers WHERE id = ?').get(s.id);
  if (!t) { fail(res, 401, 'الحساب غير موجود'); return null; }
  return t;
}
function authStudent(req, res) {
  const s = sessionOf(req);
  if (!s || s.r !== 's') { fail(res, 401, 'سجّل دخول الطالب أول'); return null; }
  const st = q('SELECT id, name, class_id FROM students WHERE id = ?').get(s.id);
  if (!st) { fail(res, 401, 'الحساب غير موجود'); return null; }
  return st;
}
function ownedClass(teacherId, classId) {
  return q('SELECT * FROM classes WHERE id = ? AND teacher_id = ?').get(classId, teacherId) || null;
}
function teacherAnswer(teacherId, answerId) {
  return q(`SELECT a.*, qn.class_id
            FROM answers a
            JOIN questions qn ON qn.id = a.question_id
            JOIN classes c ON c.id = qn.class_id
            WHERE a.id = ? AND c.teacher_id = ?`).get(answerId, teacherId) || null;
}
function classesOf(teacherId) {
  return q(`SELECT c.id, c.name, c.subject, c.grade, c.code,
                   (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id) AS students
            FROM classes c WHERE c.teacher_id = ? ORDER BY c.created_at`).all(teacherId)
    .map((c) => ({ id: c.id, name: c.name, subject: c.subject || '', grade: c.grade || '', code: c.code, students: Number(c.students || 0) }));
}

/* ------------------------------------------------------------------ */
/* الراوتر                                                              */
/* ------------------------------------------------------------------ */
const routes = [];
function route(method, pattern, handler) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:[A-Za-z]+/g, (m) => { keys.push(m.slice(1)); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler });
}

/* ---- المعلم: حساب ---- */
route('POST', '/api/teacher/register', async (req, res) => {
  if (tooMany('reg:' + clientIp(req), 30)) return fail(res, 429, 'محاولات كثيرة، جرب بعد شوية');
  const body = await readJson(req);
  const name = clean(body.name, 60);
  const email = clean(body.email, 140).toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';
  if (name.length < 2) return fail(res, 400, 'اكتب اسمك');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(res, 400, 'البريد الإلكتروني غير صحيح');
  if (password.length < 6) return fail(res, 400, 'كلمة المرور ٦ أحرف على الأقل');
  if (q('SELECT 1 AS x FROM teachers WHERE email = ?').get(email)) return fail(res, 409, 'هذا البريد مسجّل من قبل، سجّل دخول');
  const id = uid('t');
  q('INSERT INTO teachers (id, name, email, pass_hash, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, name, email, hashSecret(password), new Date().toISOString());
  setSession(res, { r: 't', id });
  json(res, 200, { ok: true, teacher: { id, name, email } });
});

route('POST', '/api/teacher/login', async (req, res) => {
  if (tooMany('login:' + clientIp(req), 60)) return fail(res, 429, 'محاولات كثيرة، جرب بعد شوية');
  const body = await readJson(req);
  const email = clean(body.email, 140).toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';
  const t = q('SELECT * FROM teachers WHERE email = ?').get(email);
  if (!t || !verifySecret(password, t.pass_hash)) return fail(res, 401, 'البريد أو كلمة المرور غير صحيحة');
  setSession(res, { r: 't', id: t.id });
  json(res, 200, { ok: true, teacher: { id: t.id, name: t.name, email: t.email } });
});

route('POST', '/api/teacher/logout', async (req, res) => {
  clearSession(res);
  json(res, 200, { ok: true });
});

route('GET', '/api/teacher/me', async (req, res) => {
  const t = authTeacher(req, res);
  if (!t) return;
  json(res, 200, { teacher: { id: t.id, name: t.name, email: t.email }, classes: classesOf(t.id) });
});

/* ---- المعلم: الصفوف ---- */
route('POST', '/api/classes', async (req, res) => {
  const t = authTeacher(req, res);
  if (!t) return;
  const body = await readJson(req);
  const name = clean(body.name, 60);
  if (name.length < 2) return fail(res, 400, 'اكتب اسم الصف');
  const id = uid('c');
  const code = newClassCode();
  q('INSERT INTO classes (id, teacher_id, name, subject, grade, code, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, t.id, name, clean(body.subject, 40), clean(body.grade, 40), code, new Date().toISOString());
  json(res, 200, { ok: true, klass: { id, name, subject: clean(body.subject, 40), grade: clean(body.grade, 40), code, students: 0 } });
});

route('PATCH', '/api/classes/:id', async (req, res) => {
  const t = authTeacher(req, res);
  if (!t) return;
  const cls = ownedClass(t.id, req.params.id);
  if (!cls) return fail(res, 404, 'الصف غير موجود');
  const body = await readJson(req);
  const name = body.name === undefined ? cls.name : clean(body.name, 60);
  if (!name) return fail(res, 400, 'اكتب اسم الصف');
  q('UPDATE classes SET name = ?, subject = ?, grade = ? WHERE id = ?')
    .run(name, body.subject === undefined ? cls.subject : clean(body.subject, 40), body.grade === undefined ? cls.grade : clean(body.grade, 40), cls.id);
  broadcast(cls.id);
  json(res, 200, { ok: true });
});

route('DELETE', '/api/classes/:id', async (req, res) => {
  const t = authTeacher(req, res);
  if (!t) return;
  const cls = ownedClass(t.id, req.params.id);
  if (!cls) return fail(res, 404, 'الصف غير موجود');
  for (const entry of [...room(cls.id)]) { try { writeEvent(entry.res, 'kicked', { reason: 'تم حذف الصف' }); entry.res.end(); } catch {} }
  rooms.delete(cls.id);
  q('DELETE FROM classes WHERE id = ?').run(cls.id);
  json(res, 200, { ok: true });
});

route('GET', '/api/classes/:id/state', async (req, res) => {
  const t = authTeacher(req, res);
  if (!t) return;
  const cls = ownedClass(t.id, req.params.id);
  if (!cls) return fail(res, 404, 'الصف غير موجود');
  json(res, 200, teacherState(cls));
});

/* ---- المعلم: الطلاب ---- */
route('POST', '/api/classes/:id/students', async (req, res) => {
  const t = authTeacher(req, res);
  if (!t) return;
  const cls = ownedClass(t.id, req.params.id);
  if (!cls) return fail(res, 404, 'الصف غير موجود');
  const body = await readJson(req);
  const name = clean(body.name, 60);
  const pin = String(body.pin || '').trim();
  if (name.length < 2) return fail(res, 400, 'اكتب اسم الطالب');
  if (pin.length < 4) return fail(res, 400, 'الرقم السري ٤ أرقام على الأقل');
  if (q('SELECT 1 AS x FROM students WHERE class_id = ? AND name = ?').get(cls.id, name)) return fail(res, 409, 'الاسم موجود في الصف');
  q('INSERT INTO students (id, class_id, name, pin_hash, avatar, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(uid('s'), cls.id, name, hashSecret(pin), clean(body.avatar, 8), new Date().toISOString());
  broadcast(cls.id);
  json(res, 200, { ok: true });
});

route('DELETE', '/api/students/:id', async (req, res) => {
  const t = authTeacher(req, res);
  if (!t) return;
  const row = q(`SELECT s.id, s.class_id FROM students s JOIN classes c ON c.id = s.class_id
                 WHERE s.id = ? AND c.teacher_id = ?`).get(req.params.id, t.id);
  if (!row) return fail(res, 404, 'الطالب غير موجود');
  q('DELETE FROM students WHERE id = ?').run(row.id);
  broadcast(row.class_id);
  json(res, 200, { ok: true });
});

route('POST', '/api/classes/:id/reset-points', async (req, res) => {
  const t = authTeacher(req, res);
  if (!t) return;
  const cls = ownedClass(t.id, req.params.id);
  if (!cls) return fail(res, 404, 'الصف غير موجود');
  q(`UPDATE answers SET stars = 0, review = 'pending', note = NULL, reviewed_at = NULL
     WHERE question_id IN (SELECT id FROM questions WHERE class_id = ?)`).run(cls.id);
  broadcast(cls.id);
  json(res, 200, { ok: true });
});

/* ---- المعلم: الأسئلة ---- */
route('POST', '/api/classes/:id/questions', async (req, res) => {
  const t = authTeacher(req, res);
  if (!t) return;
  const cls = ownedClass(t.id, req.params.id);
  if (!cls) return fail(res, 404, 'الصف غير موجود');
  const body = await readJson(req);
  const text = cleanMultiline(body.text, 800);
  if (text.length < 3) return fail(res, 400, 'اكتب السؤال');
  const now = new Date().toISOString();
  q("UPDATE questions SET status = 'closed', closed_at = ? WHERE class_id = ? AND status = 'open'").run(now, cls.id);
  q('DELETE FROM showcase WHERE class_id = ?').run(cls.id);
  const id = uid('q');
  q('INSERT INTO questions (id, class_id, text, status, created_at) VALUES (?, ?, ?, ?, ?)').run(id, cls.id, text, 'open', now);
  broadcast(cls.id);
  json(res, 200, { ok: true, questionId: id });
});

route('POST', '/api/questions/:id/close', async (req, res) => {
  const t = authTeacher(req, res);
  if (!t) return;
  const row = q(`SELECT qn.id, qn.class_id FROM questions qn JOIN classes c ON c.id = qn.class_id
                 WHERE qn.id = ? AND c.teacher_id = ?`).get(req.params.id, t.id);
  if (!row) return fail(res, 404, 'السؤال غير موجود');
  q("UPDATE questions SET status = 'closed', closed_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
  broadcast(row.class_id);
  json(res, 200, { ok: true });
});

/* ---- المعلم: التصحيح والنجوم ---- */
route('POST', '/api/answers/:id/star', async (req, res) => {
  const t = authTeacher(req, res);
  if (!t) return;
  const a = teacherAnswer(t.id, req.params.id);
  if (!a) return fail(res, 404, 'الإجابة غير موجودة');
  const body = await readJson(req);
  const delta = body.delta === -1 ? -1 : 1;
  const stars = Math.max(0, Math.min(9, Number(a.stars || 0) + delta));
  q('UPDATE answers SET stars = ? WHERE id = ?').run(stars, a.id);
  broadcast(a.class_id);
  json(res, 200, { ok: true, stars });
});

const REVIEWS = new Set(['pending', 'correct', 'wrong']);
route('POST', '/api/answers/:id/review', async (req, res) => {
  const t = authTeacher(req, res);
  if (!t) return;
  const a = teacherAnswer(t.id, req.params.id);
  if (!a) return fail(res, 404, 'الإجابة غير موجودة');
  const body = await readJson(req);
  const review = REVIEWS.has(body.review) ? body.review : 'pending';
  const note = cleanMultiline(body.note, 300);
  q('UPDATE answers SET review = ?, note = ?, reviewed_at = ? WHERE id = ?')
    .run(review, note, new Date().toISOString(), a.id);
  broadcast(a.class_id);
  json(res, 200, { ok: true });
});

// عرض إجابة على شاشات كل الطلاب (معرض الإجابات)
route('POST', '/api/classes/:id/showcase', async (req, res) => {
  const t = authTeacher(req, res);
  if (!t) return;
  const cls = ownedClass(t.id, req.params.id);
  if (!cls) return fail(res, 404, 'الصف غير موجود');
  const body = await readJson(req);
  const answerId = clean(body.answerId, 60);
  if (!answerId) {
    q('DELETE FROM showcase WHERE class_id = ?').run(cls.id);
    broadcast(cls.id);
    return json(res, 200, { ok: true, showcase: null });
  }
  const ok = q(`SELECT a.id FROM answers a JOIN questions qn ON qn.id = a.question_id
                WHERE a.id = ? AND qn.class_id = ?`).get(answerId, cls.id);
  if (!ok) return fail(res, 404, 'الإجابة غير موجودة');
  q(`INSERT INTO showcase (class_id, answer_id, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(class_id) DO UPDATE SET answer_id = excluded.answer_id, updated_at = excluded.updated_at`)
    .run(cls.id, answerId, new Date().toISOString());
  broadcast(cls.id);
  json(res, 200, { ok: true, showcase: answerId });
});

/* ---- الطالب: السبورة ---- */
route('POST', '/api/student/board', async (req, res) => {
  const s = authStudent(req, res);
  if (!s) return;
  const body = await readJson(req);
  const questionId = clean(body.questionId, 60);
  const qn = q('SELECT * FROM questions WHERE id = ? AND class_id = ?').get(questionId, s.class_id);
  if (!qn) return fail(res, 404, 'السؤال غير موجود');
  if (qn.status !== 'open') return fail(res, 409, 'السؤال مغلق');
  const cls = q('SELECT * FROM classes WHERE id = ?').get(s.class_id);
  const st = q('SELECT * FROM students WHERE id = ?').get(s.id);
  if (!cls || !st) return fail(res, 401, 'الحساب غير موجود');
  if (cls.locked || st.locked) return fail(res, 423, cls.locked ? 'المعلم أوقف الكتابة مؤقتًا' : 'المعلم أوقف الكتابة عندك');

  const strokes = normalizeStrokes(body.strokes);
  const jsonBoard = JSON.stringify(strokes);
  if (jsonBoard.length > 200000) return fail(res, 413, 'الرسم كبير');
  const text = cleanMultiline(body.text, 400);
  const now = new Date().toISOString();
  const existing = q('SELECT * FROM answers WHERE question_id = ? AND student_id = ?').get(questionId, s.id);
  let answerId;
  const isNew = !existing;
  if (existing) {
    if (existing.review !== 'pending') return fail(res, 409, 'تم تصحيح إجابتك، ما يمكن تعديلها');
    q('UPDATE answers SET board = ?, text = ?, created_at = ? WHERE id = ?').run(jsonBoard, text, now, existing.id);
    answerId = existing.id;
  } else {
    answerId = uid('a');
    q('INSERT INTO answers (id, question_id, student_id, text, board, stars, review, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)')
      .run(answerId, questionId, s.id, text, jsonBoard, 'pending', now);
  }
  if (isNew) broadcast(s.class_id);
  else {
    broadcastBoard(s.class_id, answerId, strokes);
    sendStudentState(s.class_id, s.id);
  }
  json(res, 200, { ok: true, answerId });
});

/* ---- المعلم: قفل الكتابة والمؤقت وكشف الحضور ---- */
// تحفيز الجميع: تظهر «أحسنت!» على شاشات كل الطلاب
route('POST', '/api/classes/:id/cheer', async (req, res) => {
  const t = authTeacher(req, res);
  if (!t) return;
  const cls = ownedClass(t.id, req.params.id);
  if (!cls) return fail(res, 404, 'الصف غير موجود');
  const body = await readJson(req);
  const text = clean(body.text, 80) || 'أحسنت للجميع!';
  for (const entry of room(cls.id)) {
    if (entry.role === 's') writeEvent(entry.res, 'cheer', { text });
  }
  json(res, 200, { ok: true });
});

route('POST', '/api/classes/:id/lock', async (req, res) => {
  const t = authTeacher(req, res);
  if (!t) return;
  const cls = ownedClass(t.id, req.params.id);
  if (!cls) return fail(res, 404, 'الصف غير موجود');
  const body = await readJson(req);
  q('UPDATE classes SET locked = ? WHERE id = ?').run(body.locked ? 1 : 0, cls.id);
  broadcast(cls.id);
  json(res, 200, { ok: true, locked: !!body.locked });
});

route('POST', '/api/students/:id/lock', async (req, res) => {
  const t = authTeacher(req, res);
  if (!t) return;
  const row = q(`SELECT s.id, s.class_id FROM students s JOIN classes c ON c.id = s.class_id
                 WHERE s.id = ? AND c.teacher_id = ?`).get(req.params.id, t.id);
  if (!row) return fail(res, 404, 'الطالب غير موجود');
  const body = await readJson(req);
  q('UPDATE students SET locked = ? WHERE id = ?').run(body.locked ? 1 : 0, row.id);
  broadcast(row.class_id);
  json(res, 200, { ok: true, locked: !!body.locked });
});

route('POST', '/api/classes/:id/timer', async (req, res) => {
  const t = authTeacher(req, res);
  if (!t) return;
  const cls = ownedClass(t.id, req.params.id);
  if (!cls) return fail(res, 404, 'الصف غير موجود');
  const body = await readJson(req);
  const seconds = Math.max(0, Math.min(3600, Number(body.seconds) || 0));
  const endsAt = seconds ? new Date(Date.now() + seconds * 1000).toISOString() : null;
  q('UPDATE classes SET timer_ends_at = ? WHERE id = ?').run(endsAt, cls.id);
  broadcast(cls.id);
  json(res, 200, { ok: true, timerEndsAt: endsAt });
});

/* ---- الذكاء الاصطناعي (Gemini) ---- */
route('GET', '/api/ai/status', async (req, res) => {
  json(res, 200, { enabled: ai.enabled(), model: ai.enabled() ? ai.modelName() : null });
});

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}

route('POST', '/api/classes/:id/ai/questions', async (req, res) => {
  const t = authTeacher(req, res); if (!t) return;
  const cls = ownedClass(t.id, req.params.id); if (!cls) return fail(res, 404, 'الصف غير موجود');
  if (!ai.enabled()) return fail(res, 503, 'الذكاء الاصطناعي غير مفعّل على هذه النسخة');
  const body = await readJson(req);
  const source = cleanMultiline(body.source, 4000);
  if (source.length < 15) return fail(res, 400, 'الصق نص الدرس أو عنوانه (١٥ حرفًا على الأقل)');
  try {
    const questions = await ai.generateQuestions({ source, subject: cls.subject || '', grade: cls.grade || '', count: 5 });
    if (!questions.length) return fail(res, 502, 'المزوّد رجّع بدون أسئلة، جرّب تاني');
    json(res, 200, { ok: true, questions });
  } catch (e) {
    fail(res, 502, 'تعذّر توليد الأسئلة: ' + e.message);
  }
});

route('POST', '/api/classes/:id/ai/grade', async (req, res) => {
  const t = authTeacher(req, res); if (!t) return;
  const cls = ownedClass(t.id, req.params.id); if (!cls) return fail(res, 404, 'الصف غير موجود');
  if (!ai.enabled()) return fail(res, 503, 'الذكاء الاصطناعي غير مفعّل على هذه النسخة');
  const body = await readJson(req);
  const modelAnswer = cleanMultiline(body.modelAnswer, 1500);
  const question = q('SELECT * FROM questions WHERE class_id = ? ORDER BY created_at DESC LIMIT 1').get(cls.id);
  if (!question) return fail(res, 400, 'ما فيه سؤال لإجاباته');
  const rows = q(`SELECT a.id, a.text, s.name AS student_name FROM answers a JOIN students s ON s.id = a.student_id
                  WHERE a.question_id = ? AND TRIM(COALESCE(a.text, '')) <> '' ORDER BY a.created_at LIMIT 25`).all(question.id);
  if (!rows.length) return fail(res, 400, 'ما فيه إجابات مكتوبة لتصحيحها (السبورات ما تنصحح آليًا)');
  const results = await mapLimit(rows, 4, async (r) => {
    try {
      const g = await ai.gradeAnswer({ question: question.text, modelAnswer, answer: r.text });
      q("UPDATE answers SET ai_score = ?, ai_note = ?, ai_verdict = ?, ai_state = 'suggested' WHERE id = ?")
        .run(Math.round(g.score), g.note, g.verdict, r.id);
      return { id: r.id, studentName: r.student_name, score: Math.round(g.score), verdict: g.verdict, note: g.note };
    } catch (e) {
      return { id: r.id, studentName: r.student_name, error: e.message };
    }
  });
  broadcast(cls.id);
  const okCount = results.filter((x) => !x.error).length;
  json(res, 200, { ok: okCount > 0, graded: okCount, failed: results.length - okCount, results });
});

route('POST', '/api/answers/:id/ai/apply', async (req, res) => {
  const t = authTeacher(req, res); if (!t) return;
  const a = teacherAnswer(t.id, req.params.id); if (!a) return fail(res, 404, 'الإجابة غير موجودة');
  const body = await readJson(req);
  if (body.dismiss) {
    q("UPDATE answers SET ai_state = 'dismissed' WHERE id = ?").run(a.id);
    broadcast(a.class_id);
    return json(res, 200, { ok: true, dismissed: true });
  }
  const review = REVIEWS.has(body.review) ? body.review : 'correct';
  const note = cleanMultiline(body.note, 300);
  q("UPDATE answers SET review = ?, note = ?, reviewed_at = ?, ai_state = 'applied' WHERE id = ?")
    .run(review, note, new Date().toISOString(), a.id);
  broadcast(a.class_id);
  json(res, 200, { ok: true });
});

function classSnapshot(cls) {
  const students = q(`SELECT s.id, s.name,
      COALESCE(SUM(a.stars + CASE WHEN a.review = 'correct' THEN 2 ELSE 0 END), 0) AS points,
      COUNT(a.id) AS answered
    FROM students s LEFT JOIN answers a ON a.student_id = s.id
    WHERE s.class_id = ? GROUP BY s.id ORDER BY points DESC`).all(cls.id);
  const questions = q('SELECT id, text, status FROM questions WHERE class_id = ? ORDER BY created_at DESC LIMIT 8').all(cls.id);
  const answers = q(`SELECT a.text, a.review, a.ai_verdict, s.name AS student_name, qn.text AS question_text
    FROM answers a JOIN students s ON s.id = a.student_id JOIN questions qn ON qn.id = a.question_id
    WHERE qn.class_id = ? ORDER BY a.created_at DESC LIMIT 30`).all(cls.id);
  return {
    className: cls.name, subject: cls.subject || '', grade: cls.grade || '',
    students: students.map((s) => ({ name: s.name, points: Number(s.points || 0), answered: Number(s.answered || 0) })),
    questions: questions.map((x) => x.text),
    answers: answers.map((a) => ({
      student: a.student_name, question: a.question_text, text: String(a.text || '').slice(0, 200),
      review: a.review, aiVerdict: a.ai_verdict || '',
    })),
  };
}

route('POST', '/api/classes/:id/ai/summary', async (req, res) => {
  const t = authTeacher(req, res); if (!t) return;
  const cls = ownedClass(t.id, req.params.id); if (!cls) return fail(res, 404, 'الصف غير موجود');
  if (!ai.enabled()) return fail(res, 503, 'الذكاء الاصطناعي غير مفعّل على هذه النسخة');
  const snap = classSnapshot(cls);
  if (!snap.answers.length && !snap.students.length) return fail(res, 400, 'ما فيه بيانات كافية بعد');
  try {
    const summary = await ai.summarizeClass(snap);
    q('INSERT INTO ai_summaries (class_id, payload, created_at) VALUES (?, ?, ?) ON CONFLICT(class_id) DO UPDATE SET payload = excluded.payload, created_at = excluded.created_at')
      .run(cls.id, JSON.stringify(summary), new Date().toISOString());
    json(res, 200, { ok: true, summary });
  } catch (e) {
    fail(res, 502, 'تعذّر إعداد الملخص: ' + e.message);
  }
});

route('GET', '/api/classes/:id/ai/summary', async (req, res) => {
  const t = authTeacher(req, res); if (!t) return;
  const cls = ownedClass(t.id, req.params.id); if (!cls) return fail(res, 404, 'الصف غير موجود');
  const row = q('SELECT payload, created_at FROM ai_summaries WHERE class_id = ?').get(cls.id);
  json(res, 200, { ok: true, summary: row ? JSON.parse(row.payload) : null, createdAt: row ? row.created_at : null });
});

route('GET', '/api/classes/:id/attendance.csv', async (req, res) => {
  const t = authTeacher(req, res);
  if (!t) return;
  const cls = ownedClass(t.id, req.params.id);
  if (!cls) return fail(res, 404, 'الصف غير موجود');
  const rows = q(`SELECT s.name AS name, s.created_at AS joined,
                         COUNT(a.id) AS answers,
                         COALESCE(SUM(a.stars), 0) AS stars,
                         COALESCE(SUM(CASE WHEN a.review = 'correct' THEN 1 ELSE 0 END), 0) AS correct,
                         COALESCE(SUM(CASE WHEN a.review = 'wrong' THEN 1 ELSE 0 END), 0) AS wrong,
                         MAX(a.created_at) AS last_at
                  FROM students s
                  LEFT JOIN answers a ON a.student_id = s.id
                  LEFT JOIN questions qn ON qn.id = a.question_id AND qn.class_id = s.class_id
                  WHERE s.class_id = ?
                  GROUP BY s.id ORDER BY s.created_at`).all(cls.id);
  const esc = (v) => '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"';
  const lines = ['الاسم,الانضمام,عدد الإجابات,النجوم,الصحيحة,الخطأ,آخر إجابة'];
  for (const r of rows) {
    lines.push([esc(r.name), esc(r.joined), r.answers, r.stars, r.correct, r.wrong, esc(r.last_at || '')].join(','));
  }
  const csv = '\ufeff' + lines.join('\r\n') + '\r\n';
  const name = 'attendance-' + cls.code + '.csv';
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="' + name + '"',
    'Cache-Control': 'no-store',
  });
  res.end(csv);
});

/* ---- الطالب ---- */
route('POST', '/api/student/join', async (req, res) => {
  if (tooMany('join:' + clientIp(req), 400)) return fail(res, 429, 'محاولات كثيرة، جرب بعد شوية');
  const body = await readJson(req);
  const code = clean(body.code, 12).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const name = clean(body.name, 60);
  const pin = String(body.pin || '').trim();
  const avatar = clean(body.avatar, 8);
  if (!/^[0-9]{5}$/.test(code)) return fail(res, 400, 'رقم الحصة خمسة أرقام');
  if (name.length < 2) return fail(res, 400, 'اكتب اسمك');
  if (pin && pin.length < 4) return fail(res, 400, 'الرقم السري ٤ أرقام على الأقل، أو اتركه فاضي');
  const cls = q('SELECT * FROM classes WHERE code = ?').get(code);
  if (!cls) return fail(res, 404, 'رقم الحصة غير صحيح، تأكد منه مع المعلم');
  let student = q('SELECT * FROM students WHERE class_id = ? AND name = ?').get(cls.id, name);
  if (student) {
    if (student.pin_hash && !verifySecret(pin, student.pin_hash)) {
      return fail(res, 401, 'هذا الاسم مسجّل، والرقم السري غير صحيح');
    }
    if (avatar && avatar !== student.avatar) {
      q('UPDATE students SET avatar = ? WHERE id = ?').run(avatar, student.id);
      broadcast(cls.id);
    }
  } else {
    const sid = uid('s');
    q('INSERT INTO students (id, class_id, name, pin_hash, avatar, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(sid, cls.id, name, pin ? hashSecret(pin) : '', avatar, new Date().toISOString());
    student = { id: sid, name, class_id: cls.id };
    broadcast(cls.id);
  }
  setSession(res, { r: 's', id: student.id, c: cls.id });
  json(res, 200, { ok: true, student: { id: student.id, name: student.name }, klass: { id: cls.id, name: cls.name } });
});

route('POST', '/api/student/avatar', async (req, res) => {
  const s = authStudent(req, res);
  if (!s) return;
  const body = await readJson(req);
  const avatar = clean(body.avatar, 8);
  q('UPDATE students SET avatar = ? WHERE id = ?').run(avatar, s.id);
  broadcast(s.class_id);
  json(res, 200, { ok: true });
});

route('POST', '/api/student/logout', async (req, res) => {
  clearSession(res);
  json(res, 200, { ok: true });
});

route('GET', '/api/student/me', async (req, res) => {
  const s = authStudent(req, res);
  if (!s) return;
  const cls = q('SELECT * FROM classes WHERE id = ?').get(s.class_id);
  if (!cls) { clearSession(res); return fail(res, 401, 'الصف غير موجود'); }
  json(res, 200, { student: { id: s.id, name: s.name }, state: studentState(cls, s.id) });
});

route('POST', '/api/student/answers', async (req, res) => {
  const s = authStudent(req, res);
  if (!s) return;
  const body = await readJson(req);
  const questionId = clean(body.questionId, 60);
  const text = cleanMultiline(body.text, 1200);
  if (text.length < 1) return fail(res, 400, 'اكتب إجابتك');
  const qn = q('SELECT * FROM questions WHERE id = ? AND class_id = ?').get(questionId, s.class_id);
  if (!qn) return fail(res, 404, 'السؤال غير موجود');
  if (qn.status !== 'open') return fail(res, 409, 'السؤال مغلق الآن');
  const existing = q('SELECT * FROM answers WHERE question_id = ? AND student_id = ?').get(questionId, s.id);
  const now = new Date().toISOString();
  if (existing) {
    if (existing.review !== 'pending') return fail(res, 409, 'تم تصحيح إجابتك، ما يمكن تعديلها');
    q('UPDATE answers SET text = ?, created_at = ? WHERE id = ?').run(text, now, existing.id);
  } else {
    q('INSERT INTO answers (id, question_id, student_id, text, stars, review, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)')
      .run(uid('a'), questionId, s.id, text, 'pending', now);
  }
  broadcast(s.class_id);
  json(res, 200, { ok: true });
});

/* ------------------------------------------------------------------ */
/* SSE                                                                  */
/* ------------------------------------------------------------------ */
function handleEvents(req, res, url) {
  const s = sessionOf(req);
  if (!s) { fail(res, 401, 'سجّل دخول أول'); return; }

  let cls = null;
  let role = null;
  if (s.r === 't') {
    const wanted = clean(url.searchParams.get('class'), 60);
    cls = wanted ? ownedClass(s.id, wanted) : q('SELECT * FROM classes WHERE teacher_id = ? ORDER BY created_at LIMIT 1').get(s.id);
    role = 't';
  } else {
    const st = q('SELECT class_id FROM students WHERE id = ?').get(s.id);
    if (st) { cls = q('SELECT * FROM classes WHERE id = ?').get(st.class_id); role = 's'; }
  }
  if (!cls) { fail(res, 404, 'لا يوجد صف'); return; }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 2500\n\n');
  // حشوة تمنع الوسائط (Cloudflare/nginx) من تخزين البث
  res.write(':' + ' '.repeat(2048) + '\n\n');

  const entry = { res, role, studentId: role === 's' ? s.id : null };
  room(cls.id).add(entry);

  if (role === 't') writeEvent(res, 'state', teacherState(cls));
  else {
    const state = studentState(cls, s.id);
    if (state) writeEvent(res, 'state', state);
  }
  if (role === 's') broadcast(cls.id); // تحديث قائمة المتصلين عند المعلم

  req.on('close', () => {
    room(cls.id).delete(entry);
    if (role === 's') broadcast(cls.id);
  });
}

/* ------------------------------------------------------------------ */
/* الملفات الثابتة                                                      */
/* ------------------------------------------------------------------ */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};
const PAGES = { '/': 'index.html', '/teacher': 'teacher.html', '/student': 'student.html' };

function serveStatic(pathname, res) {
  if (pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  let rel = PAGES[pathname];
  if (!rel) {
    try { rel = decodeURIComponent(pathname).replace(/^\/+/, ''); } catch { return notFound(res); }
  }
  if (!rel || rel.includes('\0')) return notFound(res);
  const full = path.resolve(PUBLIC_DIR, rel);
  if (full !== PUBLIC_DIR && !full.startsWith(PUBLIC_DIR + path.sep)) return notFound(res);
  fs.readFile(full, (err, buf) => {
    if (err) return notFound(res);
    const type = MIME[path.extname(full).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}
function notFound(res) {
  res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><body style="font-family:sans-serif;padding:40px;text-align:center"><h1>٤٠٤</h1><p>الصفحة غير موجودة. <a href="/">الرئيسية</a></p></body></html>');
}

/* ------------------------------------------------------------------ */
/* الخادم                                                               */
/* ------------------------------------------------------------------ */
const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://' + (req.headers.host || 'localhost')); }
  catch { return fail(res, 400, 'طلب غير صحيح'); }
  const pathname = url.pathname;

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');

  if (pathname === '/api/events') { try { return handleEvents(req, res, url); } catch (e) { console.error(e); return fail(res, 500, 'خطأ في البث'); } }

  if (pathname.startsWith('/api/')) {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(pathname);
      if (!m) continue;
      const params = {};
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      req.params = params;
      try {
        return await r.handler(req, res, params);
      } catch (err) {
        if (err && (err.message === 'bad_json' || err.message === 'too_large')) return fail(res, 400, 'الطلب غير صحيح');
        console.error('[api]', pathname, err);
        return fail(res, 500, 'صار خطأ غير متوقع');
      }
    }
    return fail(res, 404, 'مسار غير معروف');
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'غير مسموح');
  return serveStatic(pathname, res);
});

server.listen(PORT, HOST, () => {
  console.log(`منصة الحصة تعمل على http://localhost:${PORT}`);
  console.log(`قاعدة البيانات: ${DB_PATH}`);
});
