(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };

  function h(tag, props) {
    var el = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2).toLowerCase(), v);
        else el.setAttribute(k, v);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var kid = arguments[i];
      if (kid === null || kid === undefined || kid === false) continue;
      if (Array.isArray(kid)) { kid.forEach(function (k2) { if (k2) el.append(k2); }); continue; }
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  function api(url, method, body) {
    return fetch(url, {
      method: method || 'GET',
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (res) {
      if (res.status === 401) { location.href = '/'; return Promise.reject(new Error('unauth')); }
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error(data.error || 'صار خطأ، جرب مرة ثانية');
        return data;
      });
    });
  }

  function toAr(n) { try { return Number(n).toLocaleString('ar-EG'); } catch (e) { return String(n); } }
  function avatarClass(av) { return /^c([1-9]|1[0-2])$/.test(av || '') ? 'av-' + av : 'av-c0'; }

  var toastTimer = null;
  function toast(msg) {
    var el = $('toast');
    if (!el) { el = h('div', { class: 'toast', id: 'toast' }); document.body.append(el); }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2600);
  }

  var audioCtx = null;
  function chime() {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      audioCtx = audioCtx || new Ctx();
      var t = audioCtx.currentTime;
      [660, 880, 1175].forEach(function (freq, i) {
        var o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = 'sine'; o.frequency.value = freq;
        var start = t + i * 0.13;
        g.gain.setValueAtTime(0.0001, start);
        g.gain.exponentialRampToValueAtTime(0.22, start + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, start + 0.17);
        o.connect(g); g.connect(audioCtx.destination);
        o.start(start); o.stop(start + 0.19);
      });
    } catch (e) {}
  }

  function celebrate(title, sub) {
    var layer = h('div', { class: 'celebrate' },
      h('div', { class: 'burst' },
        h('div', { class: 'big' }, '★'),
        h('div', { class: 'msg' }, title),
        sub ? h('div', { class: 'sub' }, sub) : null));
    document.body.append(layer);
    chime();
    setTimeout(function () { layer.classList.add('out'); }, 2200);
    setTimeout(function () { layer.remove(); }, 2700);
  }

  var state = null;
  var es = null;
  var seen = {};
  var lastQuestionId = null;

  /* ---------------- السبورة ---------------- */
  var pad = $('pad');
  var ctx = pad.getContext('2d');
  var strokes = [];
  var current = null;
  var drawing = false;
  var color = '#0f172a';
  var width = 4;
  var saveTimer = null;
  var loadedAnswerId = null;

  function padRect() { return pad.getBoundingClientRect(); }

  function resizePad() {
    var rect = padRect();
    var dpr = window.devicePixelRatio || 1;
    if (!rect.width) return;
    pad.width = Math.round(rect.width * dpr);
    pad.height = Math.round(rect.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    redraw();
  }

  function paint(list) {
    var rect = padRect();
    ctx.clearRect(0, 0, rect.width, rect.height);
    list.forEach(function (s) {
      ctx.beginPath();
      ctx.strokeStyle = s.c;
      ctx.lineWidth = Math.max(0.6, s.w * rect.width);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      s.p.forEach(function (pt, i) {
        var x = pt[0] * rect.width, y = pt[1] * rect.height;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      if (s.p.length === 1) {
        ctx.fillStyle = s.c;
        ctx.arc(s.p[0][0] * rect.width, s.p[0][1] * rect.height, Math.max(0.6, s.w * rect.width) / 2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.stroke();
    });
  }
  function redraw() { paint(strokes); }

  function point(e) {
    var rect = padRect();
    return [Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
            Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height))];
  }

  function startStroke(e) {
    if (!canDraw()) return;
    e.preventDefault();
    if (pad.setPointerCapture) { try { pad.setPointerCapture(e.pointerId); } catch (err) {} }
    drawing = true;
    var rect = padRect();
    current = { c: color, w: width / (rect.width || 1), p: [point(e)] };
    strokes.push(current);
    redraw();
  }
  function moveStroke(e) {
    if (!drawing || !current) return;
    e.preventDefault();
    var p = point(e);
    var last = current.p[current.p.length - 1];
    if (Math.abs(p[0] - last[0]) + Math.abs(p[1] - last[1]) < 0.002) return;
    current.p.push(p);
    redraw();
    scheduleSave(1400);
  }
  function endStroke() {
    if (!drawing) return;
    drawing = false;
    current = null;
    scheduleSave(500);
  }

  function scheduleSave(delay) {
    $('padStatus').textContent = 'جارٍ الحفظ…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveBoard, delay || 600);
  }

  function saveBoard() {
    if (!state || !state.question || !canDraw()) return;
    api('/api/student/board', 'POST', {
      questionId: state.question.id, strokes: strokes, text: $('padNote').value.trim(),
    }).then(function (res) {
      loadedAnswerId = res.answerId;
      $('padStatus').textContent = 'محفوظة ✓';
    }).catch(function (err) {
      $('padStatus').textContent = '';
      if (err.message !== 'unauth') toast(err.message);
    });
  }

  function canDraw() {
    if (!state || !state.question || state.question.status !== 'open') return false;
    if (!state.canWrite) return false;
    if (state.myAnswer && !state.myAnswer.editable) return false;
    return true;
  }

  function syncPadState() {
    var locked = !canDraw();
    var lock = $('padLock');
    lock.hidden = !locked;
    lock.firstElementChild.textContent = !state.canWrite
      ? (state.lockedReason || 'المعلم أوقف الكتابة')
      : (state.question && state.question.status !== 'open' ? 'انتهى وقت هذا السؤال' : 'تم تصحيح إجابتك، ما يمكن تعديلها');
    $('padSend').disabled = locked;
    $('padNote').disabled = locked;
    pad.classList.toggle('disabled', locked);
  }

  function loadBoardFromState() {
    var mine = state.myAnswer;
    if (!mine) {
      if (lastQuestionId !== (state.question && state.question.id)) { strokes = []; redraw(); }
      lastQuestionId = state.question && state.question.id;
      return;
    }
    if (loadedAnswerId === mine.id || drawing) return;
    strokes = (mine.board || []).map(function (s) { return { c: s.c, w: s.w, p: s.p.slice() }; });
    loadedAnswerId = mine.id;
    if (mine.text) $('padNote').value = mine.text;
    redraw();
  }

  pad.addEventListener('pointerdown', startStroke);
  pad.addEventListener('pointermove', moveStroke);
  pad.addEventListener('pointerup', endStroke);
  pad.addEventListener('pointercancel', endStroke);
  pad.addEventListener('pointerleave', endStroke);

  var swatches = document.querySelectorAll('.swatch');
  Array.prototype.forEach.call(swatches, function (btn) {
    btn.addEventListener('click', function () {
      color = btn.dataset.color;
      width = 4;
      Array.prototype.forEach.call(swatches, function (b) { b.classList.remove('on'); });
      btn.classList.add('on');
      $('eraserBtn').classList.remove('on');
    });
  });
  swatches[0].classList.add('on');

  $('eraserBtn').addEventListener('click', function () {
    color = '#ffffff';
    width = 18;
    $('eraserBtn').classList.add('on');
    Array.prototype.forEach.call(swatches, function (b) { b.classList.remove('on'); });
  });
  $('undoBtn').addEventListener('click', function () {
    if (!strokes.length) return;
    strokes.pop();
    redraw();
    scheduleSave(300);
  });
  $('clearBtn').addEventListener('click', function () {
    strokes = [];
    redraw();
    scheduleSave(200);
  });
  $('padSend').addEventListener('click', function () {
    clearTimeout(saveTimer);
    saveBoard();
    toast('وصلت إجابتك للمعلم');
  });
  $('padNote').addEventListener('input', function () { if (canDraw()) scheduleSave(1200); });
  $('padNote').addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); $('padSend').click(); }
  });
  window.addEventListener('resize', function () { resizePad(); });

  /* ---------------- المؤقت ---------------- */
  function renderTimer() {
    var chip = $('timerChip');
    if (!state || !state.timerEndsAt) { chip.hidden = true; return; }
    var left = Math.max(0, Math.round((new Date(state.timerEndsAt).getTime() - Date.now()) / 1000));
    chip.hidden = false;
    var m = String(Math.floor(left / 60)).padStart(2, '0');
    var s = String(left % 60).padStart(2, '0');
    $('timerText').textContent = m + ':' + s;
    chip.classList.toggle('danger', left <= 10);
  }

  /* ---------------- الحالة ---------------- */
  var lastEventAt = 0;
  setInterval(function () {
    if (!state) return;
    if (Date.now() - lastEventAt < 6000) return;
    api('/api/student/me').then(function (res) { state = res.state; detectAward(state); render(state); }).catch(function () {});
  }, 3500);

  function setConn(live, text) {
    $('conn').querySelector('.dot').classList.toggle('live', !!live);
    $('connText').textContent = text || (live ? 'متصل' : 'غير متصل');
  }

  function boot() {
    api('/api/student/me').then(function (res) {
      state = res.state;
      lastQuestionId = state.question && state.question.id;
      var mine = state.myAnswer;
      seen[mine ? mine.id : 'none'] = { review: mine && mine.review, stars: (mine && mine.stars) || 0 };
      render(state, true);
      resizePad();
      loadBoardFromState();
      connect();
      setInterval(renderTimer, 500);
    }).catch(function (err) { if (err.message !== 'unauth') toast(err.message); });
  }

  function connect() {
    if (es) es.close();
    setConn(false, 'جارٍ الاتصال');
    es = new EventSource('/api/events');
    es.addEventListener('state', function (e) {
      lastEventAt = Date.now();
      state = JSON.parse(e.data);
      detectAward(state);
      render(state);
      loadBoardFromState();
      setConn(true);
    });
    es.addEventListener('kicked', function (e) {
      var msg = {};
      try { msg = JSON.parse(e.data); } catch (err) {}
      toast(msg.reason || 'انتهت جلستك');
      setTimeout(function () { location.href = '/'; }, 1600);
    });
    es.addEventListener('cheer', function (e) {
      var msg = {};
      try { msg = JSON.parse(e.data); } catch (err) {}
      celebrate(msg.text || 'أحسنت!', 'من معلمك');
    });
    es.onopen = function () { setConn(true); };
    es.onerror = function () { setConn(false, 'انقطع الاتصال، جارٍ المحاولة'); };
  }

  function detectAward(st) {
    var a = st.myAnswer;
    if (!a) return;
    var before = seen[a.id];
    var gotStar = before ? a.stars > before.stars : a.stars > 0;
    var becameCorrect = a.review === 'correct' && (!before || before.review !== 'correct');
    if (becameCorrect) celebrate('أحسنت يا ' + st.me.name + '!', 'إجابة صحيحة');
    else if (gotStar) celebrate('نجمة جديدة!', '★ ' + toAr(a.stars));
    seen[a.id] = { review: a.review, stars: a.stars };
  }

  function render(st, force) {
    $('className').textContent = st.klass.name + (st.klass.subject ? ' — ' + st.klass.subject : '');
    $('myName').textContent = st.me.name;
    $('myAvatar').className = 'avatar ' + avatarClass(st.me.avatar);
    $('myAvatar').textContent = st.me.name.trim().charAt(0);
    $('myClass').textContent = st.klass.name + (st.klass.grade ? ' · ' + st.klass.grade : '');
    $('myPoints').textContent = toAr(st.me.points) + ' نقطة';
    $('myRank').textContent = 'المركز ' + toAr(st.me.rank) + ' من ' + toAr(st.classSize);
    renderTimer();
    renderSpotlight(st);
    renderQuestion(st, force);
    renderBoard(st);
    syncPadState();
  }

  function renderSpotlight(st) {
    var box = $('spotlight');
    box.textContent = '';
    if (!st.showcase) { box.hidden = true; return; }
    box.hidden = false;
    box.append(h('div', { class: 'card pad', style: 'border-right:4px solid #f59e0b' },
      h('div', { class: 'sec-title' }, 'المعلم يعرض إجابة', st.showcase.mine ? h('span', { class: 'badge gold' }, 'إجابتك أنت') : null),
      h('div', { class: 'tiny muted' }, st.showcase.studentName),
      h('div', { class: 'q-text', style: 'font-size:16px;margin-top:6px', text: st.showcase.text || '(إجابة بالرسم)' })));
  }

  function renderQuestion(st) {
    var body = $('questionBody');
    body.textContent = '';
    if (!st.question) {
      body.append(h('div', { class: 'empty' }, 'انتظر… المعلم يجهّز السؤال.'));
      return;
    }
    body.append(h('div', { class: 'q-text', text: st.question.text }));
    body.append(h('div', { class: 'q-meta' },
      h('span', { class: 'badge ' + (st.question.status === 'open' ? 'open' : 'closed') }, st.question.status === 'open' ? 'مفتوح الآن' : 'مغلق'),
      h('span', {}, 'أجاب ' + toAr(st.stats.answered) + ' من ' + toAr(st.stats.total))));

    var mine = st.myAnswer;
    if (!mine) {
      body.append(h('div', { class: 'result wait', style: 'margin-top:12px' },
        st.question.status === 'open' ? 'اكتب أو ارسم إجابتك في سبورتك تحت 👇' : 'انتهى وقت هذا السؤال.'));
      return;
    }
    if (mine.review === 'correct') {
      body.append(h('div', { class: 'result correct', style: 'margin-top:12px' }, h('span', {}, '✓'),
        h('div', {}, h('div', {}, 'إجابتك صحيحة، أحسنت!'),
          mine.note ? h('div', { class: 'small', style: 'margin-top:6px' }, 'ملاحظة المعلم: ' + mine.note) : null)));
    } else if (mine.review === 'wrong') {
      body.append(h('div', { class: 'result wrong', style: 'margin-top:12px' }, h('span', {}, '✗'),
        h('div', {}, h('div', {}, 'إجابتك غير صحيحة هذه المرة.'),
          mine.note ? h('div', { class: 'small', style: 'margin-top:6px' }, 'ملاحظة المعلم: ' + mine.note) : null)));
    } else {
      body.append(h('div', { class: 'result wait', style: 'margin-top:12px' }, h('span', {}, '⏳'),
        h('div', {}, 'وصلت إجابتك، بانتظار تصحيح المعلم.')));
    }
    if (mine.stars) {
      body.append(h('div', { class: 'row', style: 'margin-top:10px' },
        h('span', { class: 'pill gold' }, '★ ' + toAr(mine.stars) + ' نجمة')));
    }
  }

  function renderBoard(st) {
    var wrap = $('board');
    wrap.textContent = '';
    if (!st.leaderboard.length) { wrap.append(h('div', { class: 'empty' }, '—')); return; }
    st.leaderboard.forEach(function (s, i) {
      var me = s.id === st.me.id;
      wrap.append(h('div', {
        class: 'rank-item' + (i === 0 ? ' top1' : i === 1 ? ' top2' : i === 2 ? ' top3' : ''),
        style: me ? 'background:#e8f7f1;border-radius:9px;padding:3px 6px' : '',
      },
        h('span', { class: 'no' }, toAr(i + 1)),
        h('span', { class: 'nm' }, s.name + (me ? ' (أنت)' : '')),
        h('span', { class: 'pt' }, '★ ' + toAr(s.points))));
    });
  }

  $('logoutBtn').addEventListener('click', function () {
    api('/api/student/logout', 'POST', {}).then(function () { location.href = '/'; });
  });

  boot();
})();
