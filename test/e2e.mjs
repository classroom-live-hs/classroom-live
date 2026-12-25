import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const BASE = process.env.BASE || 'http://127.0.0.1:3100';
const OUT = '/downloads';
const t0 = Date.now();
const step = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
const errors = [];

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar'],
  defaultViewport: { width: 1440, height: 950, deviceScaleFactor: 2 },
});

async function drawOnPad(page, shape) {
  const box = await page.$eval('#pad', (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  await page.mouse.move(box.x + shape[0][0] * box.w, box.y + shape[0][1] * box.h);
  await page.mouse.down();
  for (const [nx, ny] of shape.slice(1)) {
    await page.mouse.move(box.x + nx * box.w, box.y + ny * box.h, { steps: 4 });
    await new Promise((r) => setTimeout(r, 18));
  }
  await page.mouse.up();
  await new Promise((r) => setTimeout(r, 250));
}

try {
  /* 1) المعلم */
  const tctx = await browser.createBrowserContext();
  const tp = await tctx.newPage();
  tp.on('pageerror', (e) => errors.push('teacher pageerror: ' + e.message));
  tp.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('401')) errors.push('teacher console: ' + m.text()); });

  await tp.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await new Promise((r) => setTimeout(r, 400));
  await tp.screenshot({ path: OUT + '/01-landing.png' });

  await tp.click('#tabRegister');
  await tp.type('#tName', 'أ. سارة العتيبي');
  await tp.type('#tEmail', 'sara' + Date.now() + '@school.sa');
  await tp.type('#tPass', 'test1234');
  await tp.click('#tSubmit');
  await tp.waitForFunction(() => location.pathname === '/teacher', { timeout: 15000 });
  await tp.waitForSelector('.modal input', { timeout: 10000 });
  const inputs = await tp.$$('.modal input');
  await inputs[0].type('٣/٢ — الصف الثالث');
  await inputs[1].type('علوم');
  await inputs[2].type('الثالث المتوسط');
  await tp.evaluate(() => [...document.querySelectorAll('.modal .btn')].find((b) => b.textContent.includes('إنشاء')).click());
  await tp.waitForFunction(() => document.getElementById('classCode').textContent.trim().length === 5, { timeout: 10000 });
  const code = await tp.$eval('#classCode', (el) => el.textContent.trim());
  step('lesson number = ' + code);

  await tp.click('#qrBtn');
  await tp.waitForSelector('.qr-box svg', { timeout: 6000 });
  step('QR ok');
  await tp.screenshot({ path: OUT + '/02-teacher-qr.png' });
  await tp.evaluate(() => document.querySelector('.overlay').remove());

  /* 2) الطالب: رقم + اسم + صورة رمزية */
  const sctx = await browser.createBrowserContext();
  const sp = await sctx.newPage();
  sp.on('pageerror', (e) => errors.push('student pageerror: ' + e.message));
  sp.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('401')) errors.push('student console: ' + m.text()); });
  await sp.setViewport({ width: 420, height: 900, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

  await sp.goto(BASE + '/?code=' + code, { waitUntil: 'domcontentloaded' });
  const prefill = await sp.$eval('#sCode', (el) => el.value);
  await sp.type('#sName', 'عبدالله الحربي');
  await sp.evaluate(() => document.querySelectorAll('#avatars button')[2].click());
  await sp.type('#sPin', '1234');
  await sp.click('#sSubmit');
  await sp.waitForFunction(() => location.pathname === '/student', { timeout: 10000 });
  const myAvatar = await sp.$eval('#myAvatar', (el) => el.className + ' / ' + el.textContent.trim());
  step('student joined: prefill=' + prefill + ' avatar=' + myAvatar);
  await new Promise((r) => setTimeout(r, 500));
  await sp.screenshot({ path: OUT + '/03-student-waiting.png' });

  /* 3) طلاب إضافيون */
  const names = ['نورة القحطاني', 'محمد الزهراني', 'ليان العسيري', 'آدم الشهري', 'جنى الدوسري', 'سيف العمري', 'تالا الغامدي', 'يوسف المطيري'];
  const cookies = {};
  const avatars = ['c1', 'c2', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9'];
  for (let i = 0; i < names.length; i++) {
    const r = await fetch(BASE + '/api/student/join', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, name: names[i], pin: '', avatar: avatars[i] }),
    });
    cookies[names[i]] = /sid=([^;]+)/.exec(r.headers.getSetCookie().join('; '))?.[1];
    if (!r.ok) step('join failed ' + names[i]);
  }
  step('seeded 8 students');

  /* 4) المعلم يرسل سؤالًا */
  await tp.type('#qText', 'اكتب تعريف الخلية في سطرين.');
  await tp.click('#sendQ');
  await sp.waitForFunction(() => (document.querySelector('#questionBody .q-text') || {}).textContent?.includes('الخلية'), { timeout: 10000 });
  step('question reached the student live ✓');

  /* 5) الطالب يرسم على السبورة */
  await drawOnPad(sp, [[0.18, 0.3], [0.35, 0.25], [0.5, 0.35], [0.62, 0.28], [0.72, 0.4], [0.55, 0.55], [0.35, 0.58], [0.2, 0.45], [0.18, 0.3]]);
  await drawOnPad(sp, [[0.3, 0.62], [0.45, 0.68], [0.6, 0.64], [0.72, 0.72]]);
  await sp.type('#padNote', 'الخلية: وحدة البناء والوظيفة');
  await sp.click('#padSend');
  await sp.waitForFunction(() => document.getElementById('padStatus').textContent.includes('محفوظة'), { timeout: 8000 });
  step('student drew + saved board ✓');
  await sp.evaluate(() => document.getElementById('padCard').scrollIntoView({ block: 'center' }));
  await new Promise((r) => setTimeout(r, 400));
  await sp.screenshot({ path: OUT + '/04-student-board.png' });

  /* 6) المعلم يرى السبورات */
  await tp.click('#tabBoards');
  await tp.waitForSelector('.bcard.has svg polyline', { timeout: 8000 });
  const strokeCount = await tp.$$eval('.bcard.has svg polyline', (els) => els.length);
  step('teacher board grid shows ' + strokeCount + ' strokes ✓');

  /* 7) بقية الطلاب يجاوبون نصيًا */
  const stateT = await tp.evaluate((cid) => fetch('/api/classes/' + cid + '/state').then((r) => r.json()), await tp.$eval('#classSelect', (e) => e.value));
  const qid = stateT.question.id;
  const texts = {
    'نورة القحطاني': 'الخلية وحدة تركيبية ووظيفية في الكائن الحي.',
    'محمد الزهراني': 'أصغر جزء في جسم الكائن الحي.',
    'ليان العسيري': 'الخلية هي اللبنة الأساسية للكائن الحي، وتحتوي على السيتوبلازم والنواة.',
    'آدم الشهري': 'ما أدري بصراحة.',
    'جنى الدوسري': 'الخلية: وحدة البناء والوظيفة، وتتكاثر بالانقسام.',
  };
  for (const [n, text] of Object.entries(texts)) {
    await fetch(BASE + '/api/student/answers', {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie: 'sid=' + cookies[n] },
      body: JSON.stringify({ questionId: qid, text }),
    });
  }
  const liveStart = Date.now();
  await tp.waitForFunction(() => document.querySelectorAll('.bcard.has').length >= 6, { timeout: 10000 });
  step('teacher boards updated live (~' + (Date.now() - liveStart) + 'ms)');
  await new Promise((r) => setTimeout(r, 400));
  await tp.screenshot({ path: OUT + '/05-teacher-boards.png', fullPage: true });

  /* 8) نجمة + تصحيح → احتفال الطالب */
  await tp.evaluate(() => {
    const card = [...document.querySelectorAll('.bcard')].find((c) => c.textContent.includes('عبدالله'));
    card.querySelector('.star-btn').click();
  });
  await sp.waitForSelector('.celebrate', { timeout: 8000 });
  step('star → student celebration ✓');
  await sp.screenshot({ path: OUT + '/06-student-celebrate.png' });
  await new Promise((r) => setTimeout(r, 2800));

  await tp.evaluate(() => {
    const card = [...document.querySelectorAll('.bcard')].find((c) => c.textContent.includes('عبدالله'));
    card.querySelector('.ok-btn').click();
  });
  await sp.waitForFunction(() => document.body.textContent.includes('إجابتك صحيحة'), { timeout: 8000 });
  step('correct → student sees the result ✓');
  await sp.screenshot({ path: OUT + '/07-student-correct.png' });

  /* 9) عرض إجابة للكل */
  await tp.evaluate(() => {
    const card = [...document.querySelectorAll('.bcard')].find((c) => c.textContent.includes('نورة'));
    [...card.querySelectorAll('.btn')].find((b) => b.textContent.includes('اعرض')).click();
  });
  await sp.waitForSelector('#spotlight:not([hidden])', { timeout: 8000 });
  step('showcase reached the student ✓');
  await sp.screenshot({ path: OUT + '/08-student-showcase.png' });

  /* 10) المؤقت */
  await tp.click('[data-sec="120"]');
  await sp.waitForSelector('#timerChip:not([hidden])', { timeout: 6000 });
  const timerText = await sp.$eval('#timerText', (el) => el.textContent);
  step('timer running on student screen: ' + timerText);

  /* 11) قفل الكتابة للكل */
  await tp.click('#lockAllBtn');
  await sp.waitForSelector('#padLock:not([hidden])', { timeout: 6000 });
  const lockMsg = await sp.$eval('#padLock', (el) => el.textContent.trim());
  step('lock all → student blocked: ' + lockMsg);
  await sp.evaluate(() => document.getElementById('padCard').scrollIntoView({ block: 'center' }));
  await new Promise((r) => setTimeout(r, 300));
  await sp.screenshot({ path: OUT + '/09-student-locked.png' });
  await tp.click('#lockAllBtn');
  await sp.waitForFunction(() => document.getElementById('padLock').textContent.includes('تم تصحيح إجابتك'), { timeout: 8000 });
  step('unlock all ✓ (pad still closed because the answer was already reviewed)');

  /* 12) قفل طالب واحد */
  await tp.evaluate(() => {
    const card = [...document.querySelectorAll('.bcard')].find((c) => c.textContent.includes('عبدالله'));
    [...card.querySelectorAll('button')].find((b) => b.textContent.trim() === 'قفل').click();
  });
  await sp.waitForFunction(() => document.getElementById('padLock').textContent.includes('عندك'), { timeout: 8000 });
  step('per-student lock ✓: ' + (await sp.$eval('#padLock', (el) => el.textContent.trim())));

  /* 13) كشف الحضور */
  const csv = await tp.evaluate(async (cid) => {
    const r = await fetch('/api/classes/' + cid + '/attendance.csv', { credentials: 'same-origin' });
    const text = await r.text();
    return { status: r.status, type: r.headers.get('content-type'), rows: text.trim().split('\r\n').length, head: text.slice(0, 90) };
  }, await tp.$eval('#classSelect', (e) => e.value));
  step('attendance csv: ' + JSON.stringify(csv));

  /* 14) لقطات نهائية + الحفظ بعد إعادة التحميل */
  await tp.click('#tabAnswers');
  await new Promise((r) => setTimeout(r, 500));
  await tp.screenshot({ path: OUT + '/10-teacher-answers.png', fullPage: true });

  await tp.reload({ waitUntil: 'domcontentloaded' });
  await tp.waitForFunction(() => document.querySelectorAll('.answer').length >= 6, { timeout: 12000 });
  const after = await tp.evaluate(() => ({
    answers: document.querySelectorAll('.answer').length,
    roster: document.querySelectorAll('.student-row').length,
    code: document.getElementById('classCode').textContent.trim(),
    boards: document.querySelectorAll('.answer-board svg').length,
  }));
  step('after reload: ' + JSON.stringify(after));

  const clean = errors.filter((e) => !e.includes('favicon'));
  step('page errors: ' + (clean.length ? JSON.stringify(clean.slice(0, 6)) : 'none'));
  fs.writeFileSync('/tmp/verify2.json', JSON.stringify({ code, csv, after, errors: clean, timerText }, null, 2));
} catch (err) {
  console.error('VERIFY FAILED:', err.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}
