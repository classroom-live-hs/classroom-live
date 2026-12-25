(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var SVG_NS = 'http://www.w3.org/2000/svg';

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

  function boardSvg(strokes) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 1000 1000');
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svg.setAttribute('class', 'board-svg');
    (strokes || []).forEach(function (s) {
      var color = /^#[0-9a-fA-F]{3,8}$/.test(s.c) ? s.c : '#0f172a';
      if (s.p.length === 1) {
        var dot = document.createElementNS(SVG_NS, 'circle');
        dot.setAttribute('cx', s.p[0][0] * 1000);
        dot.setAttribute('cy', s.p[0][1] * 1000);
        dot.setAttribute('r', Math.max(1, (s.w * 1000) / 2));
        dot.setAttribute('fill', color);
        svg.appendChild(dot);
        return;
      }
      var line = document.createElementNS(SVG_NS, 'polyline');
      line.setAttribute('points', s.p.map(function (pt) { return (pt[0] * 1000).toFixed(1) + ',' + (pt[1] * 1000).toFixed(1); }).join(' '));
      line.setAttribute('fill', 'none');
      line.setAttribute('stroke', color);
      line.setAttribute('stroke-width', String(Math.max(1, s.w * 1000)));
      line.setAttribute('stroke-linecap', 'round');
      line.setAttribute('stroke-linejoin', 'round');
      svg.appendChild(line);
    });
    return svg;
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

  var toastTimer = null;
  function toast(msg) {
    var el = $('toast');
    if (!el) { el = h('div', { class: 'toast', id: 'toast' }); document.body.append(el); }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2600);
  }

  function toAr(n) { try { return Number(n).toLocaleString('ar-EG'); } catch (e) { return String(n); } }
  function timeOf(iso) { try { return new Date(iso).toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } }
  function initial(name) { return (name || '؟').trim().charAt(0); }
  function avatarClass(av) { return /^c([1-9]|1[0-2])$/.test(av || '') ? 'av-' + av : 'av-c0'; }
  function avatarNode(name, av, extra) {
    return h('span', { class: 'avatar ' + (extra || '') + ' ' + avatarClass(av) }, initial(name));
  }

  var teacher = null;
  var classes = [];
  var currentClassId = null;
  var state = null;
  var es = null;
  var view = 'boards';

  /* ---------------- boot ---------------- */
  function boot() {
    api('/api/teacher/me').then(function (me) {
      teacher = me.teacher;
      classes = me.classes;
      renderClassOptions();
      if (!classes.length) openClassModal(true);
      else selectClass(classes[0].id);
    }).catch(function (err) { if (err.message !== 'unauth') toast(err.message); });
  }

  function renderClassOptions() {
    var sel = $('classSelect');
    sel.textContent = '';
    classes.forEach(function (c) {
      sel.append(h('option', { value: c.id }, c.name + (c.subject ? ' — ' + c.subject : '') + ' (' + c.students + ')'));
    });
    if (currentClassId) sel.value = currentClassId;
  }

  function selectClass(id) {
    currentClassId = id;
    $('classSelect').value = id;
    var cls = classes.filter(function (c) { return c.id === id; })[0];
    if (cls) { $('classCode').textContent = cls.code; $('qrBtn').disabled = false; }
    if (es) { es.close(); es = null; }
    setConn(false, 'جارٍ الاتصال');
    es = new EventSource('/api/events?class=' + encodeURIComponent(id));
    api('/api/classes/' + id + '/state').then(function (st) { render(st); }).catch(function () {});
    es.addEventListener('state', function (e) { lastEventAt = Date.now(); render(JSON.parse(e.data)); setConn(true); });
    es.addEventListener('board', function (e) { lastEventAt = Date.now(); applyBoard(JSON.parse(e.data)); });
    es.addEventListener('kicked', function () { toast('تم إغلاق الحصة'); setTimeout(function () { location.reload(); }, 1200); });
    es.onopen = function () { setConn(true); };
    es.onerror = function () { setConn(false, 'انقطع الاتصال، جارٍ المحاولة'); };
  }

  var lastEventAt = 0;
  // احتياط: لو البث انحجب من وسيط، نحدّث الحالة بالطلب
  setInterval(function () {
    if (!currentClassId) return;
    if (Date.now() - lastEventAt < 6000) return;
    api('/api/classes/' + currentClassId + '/state').then(function (st) { render(st); }).catch(function () {});
  }, 3500);

  function setConn(live, text) {
    $('conn').querySelector('.dot').classList.toggle('live', !!live);
    $('connText').textContent = text || (live ? 'مباشر' : 'غير متصل');
  }

  /* ---------------- render ---------------- */
  function render(next) {
    state = next;
    $('classCode').textContent = next.klass.code;
    $('stAnswered').textContent = toAr(next.stats.answered);
    $('stAnswered2').textContent = toAr(next.stats.answered);
    $('stOnline').textContent = toAr(next.stats.online);
    $('stTotal').textContent = toAr(next.stats.total);
    $('stTotal2').textContent = toAr(next.stats.total);
    $('rosterCount').textContent = toAr(next.stats.total);
    $('className2').textContent = next.klass.name;
    $('classMeta').textContent = [next.klass.subject, next.klass.grade].filter(Boolean).join(' · ') || '—';
    $('lockState').textContent = next.klass.locked ? '✋ الكتابة موقوفة للجميع' : '';
    $('lockAllBtn').classList.toggle('on', !!next.klass.locked);
    $('lockAllBtn').textContent = next.klass.locked ? 'فتح الكتابة' : 'تحكم';
    renderTimer();
    renderQuestion(next);
    renderShowcase(next);
    renderAnswers(next);
    renderBoards(next);
    renderRoster(next);
    renderBoard(next);
    renderPodium(next);
  }

  function renderPodium(st) {
    var wrap = $('podium');
    wrap.textContent = '';
    var sorted = st.roster.slice().sort(function (a, b) { return b.points - a.points; }).slice(0, 3);
    if (!sorted.length) { wrap.append(h('div', { class: 'empty' }, '—')); return; }
    var order = [1, 0, 2]; // الفضية، الذهبية، البرونزية
    order.forEach(function (idx) {
      var s = sorted[idx];
      if (!s) return;
      var cls = idx === 0 ? 'first' : idx === 1 ? 'second' : 'third';
      var medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : '🥉';
      wrap.append(h('div', { class: 'pod ' + cls },
        h('div', { class: 'medal' }, idx === 0 ? '1' : idx === 1 ? '2' : '3'),
        avatarNode(s.name, s.avatar, 'sm'),
        h('div', { class: 'nm' }, s.name),
        h('div', { class: 'pt' }, '★ ' + toAr(s.points))));
    });
  }

  function renderTimer() {
    var chip = $('timerChip');
    if (!state || !state.klass.timerEndsAt) { chip.hidden = true; return; }
    var left = Math.max(0, Math.round((new Date(state.klass.timerEndsAt).getTime() - Date.now()) / 1000));
    chip.hidden = false;
    $('timerText').textContent = String(Math.floor(left / 60)).padStart(2, '0') + ':' + String(left % 60).padStart(2, '0');
    chip.classList.toggle('danger', left <= 10);
  }
  setInterval(renderTimer, 500);

  function renderQuestion(st) {
    var box = $('activeQ');
    box.textContent = '';
    var qn = st.question;
    if (!qn) {
      box.append(h('div', { class: 'card pad' }, h('div', { class: 'empty' }, 'ما فيه سؤال بعد. اكتب سؤال فوق واضغط «أرسل السؤال للطلاب».')));
      return;
    }
    var open = qn.status === 'open';
    box.append(h('div', { class: 'card question-card' + (open ? '' : ' closed') },
      h('div', { class: 'q-meta', style: 'margin:0 0 8px' },
        h('span', { class: 'badge ' + (open ? 'open' : 'closed') }, open ? 'مفتوح' : 'مغلق'),
        h('span', { class: 'tiny muted' }, 'أُرسل ' + timeOf(qn.createdAt))),
      h('div', { class: 'q-text', text: qn.text }),
      h('div', { class: 'q-meta' },
        h('span', {}, toAr(st.stats.answered) + ' إجابة'),
        h('span', {}, toAr(st.stats.correct) + ' صحيحة'),
        h('span', {}, toAr(st.stats.pending) + ' بانتظار التصحيح'),
        h('span', { class: 'spacer' }),
        open ? h('button', { class: 'btn btn-sm btn-ghost', onclick: function () { closeQuestion(qn.id); } }, 'إغلاق السؤال') : null)));
  }

  function renderShowcase(st) {
    var box = $('showcaseBar');
    box.textContent = '';
    if (!st.showcase) return;
    var a = st.answers.filter(function (x) { return x.id === st.showcase; })[0];
    if (!a) return;
    box.append(h('div', { class: 'showcase-bar' },
      h('span', { class: 'badge gold' }, 'معروضة للطلاب'),
      h('span', { class: 'small' }, 'إجابة ' + a.studentName + ' ظاهرة الآن على شاشات الجميع'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn btn-sm btn-ghost', onclick: function () { setShowcase(null); } }, 'إيقاف العرض')));
  }

  function captureFocus() {
    var a = document.activeElement;
    if (a && a.dataset && a.dataset.noteFor) return { id: a.dataset.noteFor, value: a.value, pos: a.selectionStart };
    return null;
  }
  function restoreFocus(f) {
    if (!f) return;
    var el = document.querySelector('[data-note-for="' + f.id + '"]');
    if (!el) return;
    el.value = f.value;
    el.focus();
    try { el.setSelectionRange(f.pos, f.pos); } catch (e) {}
  }

  function reviewBadge(a) {
    return a.review === 'correct' ? h('span', { class: 'badge correct' }, '✓ صحيحة')
      : a.review === 'wrong' ? h('span', { class: 'badge wrong' }, '✗ خطأ')
      : h('span', { class: 'badge pending' }, 'بانتظار التصحيح');
  }

  function actionButtons(a, compact) {
    var starBtn = h('button', {
      class: 'btn btn-sm star-btn' + (a.stars ? ' on' : ''),
      onclick: function () { star(a.id, 1); }, title: 'إعطاء نجمة',
    }, (a.stars ? '★' : '☆') + (a.stars ? ' ' + toAr(a.stars) : ''));
    var minusBtn = a.stars ? h('button', { class: 'btn btn-sm btn-ghost', onclick: function () { star(a.id, -1); }, title: 'خصم نجمة' }, '−') : null;
    var okBtn = h('button', { class: 'btn btn-sm ok-btn' + (a.review === 'correct' ? ' on' : ''), onclick: function () { review(a.id, 'correct'); }, title: 'صحيحة' }, '✓');
    var noBtn = h('button', { class: 'btn btn-sm no-btn' + (a.review === 'wrong' ? ' on' : ''), onclick: function () { review(a.id, 'wrong'); }, title: 'خطأ' }, '✗');
    var showBtn = h('button', {
      class: 'btn btn-sm btn-ghost' + (a.shown ? ' on' : ''),
      style: a.shown ? 'background:#0e9f6e;color:#fff' : '',
      onclick: function () { setShowcase(a.shown ? null : a.id); },
    }, a.shown ? '✓ معروضة' : (compact ? 'اعرض' : 'اعرض للكل'));
    return [starBtn, minusBtn, okBtn, noBtn, showBtn];
  }

  function aiChip(a) {
    var verdictAr = a.aiVerdict === 'correct' ? 'صحيحة' : a.aiVerdict === 'wrong' ? 'خطأ' : 'جزئية';
    var badgeCls = a.aiVerdict === 'correct' ? 'correct' : a.aiVerdict === 'wrong' ? 'wrong' : 'pending';
    return h('div', { class: 'ai-chip' },
      h('span', { class: 'ai-badge' }, 'AI'),
      h('b', {}, toAr(a.aiScore == null ? 0 : a.aiScore) + '/١٠٠'),
      h('span', { class: 'badge ' + badgeCls }, verdictAr),
      h('span', { class: 'ai-note' }, a.aiNote || ''),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn btn-sm ok-btn', type: 'button', onclick: function () { aiApply(a); } }, 'اعتمد التصحيح'),
      h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: function () { aiDismiss(a); } }, 'تجاهل'));
  }
  function aiApply(a) {
    var review = a.aiVerdict === 'wrong' ? 'wrong' : 'correct';
    api('/api/answers/' + a.id + '/ai/apply', 'POST', { review: review, note: a.aiNote || '' })
      .then(function () { toast('اعتُمد تصحيح الذكاء الاصطناعي'); })
      .catch(function (e) { toast(e.message); });
  }
  function aiDismiss(a) {
    api('/api/answers/' + a.id + '/ai/apply', 'POST', { dismiss: true })
      .then(function () { toast('تم تجاهل الاقتراح'); })
      .catch(function (e) { toast(e.message); });
  }

  function renderAnswers(st) {
    var wrap = $('answers');
    var focus = captureFocus();
    wrap.textContent = '';
    $('ansCount').textContent = toAr(st.answers.length);
    if (!st.answers.length) {
      wrap.append(h('div', { class: 'empty' }, st.question ? 'ما وصلت إجابات بعد… خلي الطلاب يجاوبون.' : 'أرسل سؤالًا ليبدأ الطلاب بالإجابة.'));
    }
    st.answers.forEach(function (a) {
      var cls = 'answer' + (a.review === 'correct' ? ' correct' : a.review === 'wrong' ? ' wrong' : '');
      var noteInput = h('input', {
        class: 'note-input', placeholder: 'ملاحظة للطالب (اختياري)', value: a.note || '', 'data-note-for': a.id,
        onblur: function (e) { saveNote(a.id, e.target.value); },
        onkeydown: function (e) { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } },
      });
      wrap.append(h('article', { class: cls },
        h('div', { class: 'ans-head' },
          avatarNode(a.studentName, a.avatar),
          h('span', { class: 'ans-name' }, a.studentName),
          reviewBadge(a),
          a.shown ? h('span', { class: 'badge gold' }, '★ معروضة') : null,
          h('span', { class: 'ans-time' }, timeOf(a.createdAt))),
        a.text ? h('div', { class: 'ans-text', text: a.text }) : null,
        a.aiState === 'suggested' ? aiChip(a) : null,
        a.board && a.board.length ? h('div', { class: 'answer-board', 'data-answer': a.id }, boardSvg(a.board)) : null,
        h('div', { class: 'ans-actions' }, actionButtons(a, false).concat([noteInput]))));
    });
    restoreFocus(focus);
  }

  function renderBoards(st) {
    var wrap = $('boards');
    wrap.textContent = '';
    $('boardsCount').textContent = toAr(st.stats.answered);
    if (!st.roster.length) {
      wrap.append(h('div', { class: 'empty' }, 'ما فيه طلاب بعد. أعطهم رقم الحصة ' + st.klass.code + '.'));
      return;
    }
    var byStudent = {};
    st.answers.forEach(function (a) { byStudent[a.studentId] = a; });
    st.roster.forEach(function (s) {
      var a = byStudent[s.id];
      var card = h('article', { class: 'bcard' + (a ? ' has' : ''), 'data-board': a ? a.id : '' },
        h('header', {},
          h('span', { class: 'dot' + (s.online ? ' live' : ''), title: s.online ? 'متصل الآن' : 'غير متصل' }),
          avatarNode(s.name, s.avatar, 'sm'),
          h('span', { class: 'nm' }, s.name),
          h('span', { class: 'pts' }, '★ ' + toAr(s.points))),
        h('div', { class: 'bcanvas' }, a && a.board && a.board.length ? boardSvg(a.board) : h('span', { class: 'tiny muted' }, a ? 'إجابة بدون رسم' : 'لم يجب بعد')),
        s.dots && s.dots.length ? h('div', { class: 'dots' }, s.dots.map(function (d) { return h('i', { class: d || '' }); })) : null,
        h('footer', {},
          a ? actionButtons(a, true).map(function (btn) { return btn; }) : h('span', { class: 'tiny muted' }, '—'),
          h('button', {
            class: 'btn btn-sm btn-ghost' + (s.locked ? ' on' : ''),
            style: s.locked ? 'background:#ffe9ee;color:#9f1239' : '',
            onclick: function () { lockStudent(s.id, !s.locked); }, title: 'إيقاف/فتح الكتابة لهذا الطالب',
          }, s.locked ? 'فتح' : 'قفل')));
      wrap.append(card);
    });
  }

  function applyBoard(payload) {
    if (!state || !payload) return;
    var answer = null;
    state.answers.forEach(function (a) { if (a.id === payload.answerId) answer = a; });
    if (!answer) return;
    answer.board = payload.strokes || [];
    var card = document.querySelector('[data-board="' + payload.answerId + '"] .bcanvas');
    if (card) {
      card.textContent = '';
      card.append(answer.board.length ? boardSvg(answer.board) : h('span', { class: 'tiny muted' }, 'إجابة بدون رسم'));
    }
    var listCard = document.querySelector('.answer-board[data-answer="' + payload.answerId + '"]');
    if (listCard) { listCard.textContent = ''; listCard.append(boardSvg(answer.board)); }
  }

  function renderRoster(st) {
    var wrap = $('roster');
    wrap.textContent = '';
    if (!st.roster.length) {
      wrap.append(h('div', { class: 'empty' }, 'ما فيه طلاب بعد. أعطهم رقم الحصة ' + st.klass.code + '.'));
      return;
    }
    st.roster.forEach(function (s) {
      var status = s.current ? (s.current.review === 'correct' ? '✓' : s.current.review === 'wrong' ? '✗' : '…') : '';
      wrap.append(h('div', { class: 'student-row' + (s.current ? ' answered' : '') },
        h('span', { class: 'dot' + (s.online ? ' live' : ''), title: s.online ? 'متصل الآن' : 'غير متصل' }),
        avatarNode(s.name, s.avatar, 'xs'),
        h('span', { class: 'nm' }, s.name),
        status ? h('span', { class: 'mini' }, status) : null,
        h('span', { class: 'pts' }, toAr(s.points)),
        h('button', { class: 'btn btn-sm btn-ghost', style: 'padding:2px 7px;color:#94a3b8', title: 'حذف الطالب', onclick: function () { removeStudent(s); } }, '×')));
    });
  }

  function renderBoard(st) {
    var wrap = $('leaderboard');
    wrap.textContent = '';
    var sorted = st.roster.slice().sort(function (a, b) { return b.points - a.points; }).slice(0, 5);
    if (!sorted.length) { wrap.append(h('div', { class: 'empty' }, '—')); return; }
    sorted.forEach(function (s, i) {
      wrap.append(h('div', { class: 'rank-item' + (i === 0 ? ' top1' : i === 1 ? ' top2' : i === 2 ? ' top3' : '') },
        h('span', { class: 'no' }, toAr(i + 1)),
        h('span', { class: 'nm' }, s.name),
        h('span', { class: 'pt' }, '★ ' + toAr(s.points))));
    });
  }

  /* ---------------- actions ---------------- */
  function sendQuestion() {
    var ta = $('qText');
    var text = ta.value.trim();
    if (text.length < 3) { toast('اكتب السؤال أول'); ta.focus(); return; }
    var btn = $('sendQ');
    btn.disabled = true;
    api('/api/classes/' + currentClassId + '/questions', 'POST', { text: text })
      .then(function () { ta.value = ''; toast('وصل السؤال للطلاب'); })
      .catch(function (err) { toast(err.message); })
      .then(function () { btn.disabled = false; });
  }
  function closeQuestion(id) { api('/api/questions/' + id + '/close', 'POST', {}).catch(function (e) { toast(e.message); }); }
  function star(id, delta) { api('/api/answers/' + id + '/star', 'POST', { delta: delta }).catch(function (e) { toast(e.message); }); }
  function setShowcase(answerId) { api('/api/classes/' + currentClassId + '/showcase', 'POST', { answerId: answerId }).catch(function (e) { toast(e.message); }); }
  function review(id, value) {
    var noteEl = document.querySelector('[data-note-for="' + id + '"]');
    api('/api/answers/' + id + '/review', 'POST', { review: value, note: noteEl ? noteEl.value : '' }).catch(function (e) { toast(e.message); });
  }
  function saveNote(id, value) {
    if (!state) return;
    var a = state.answers.filter(function (x) { return x.id === id; })[0];
    if (!a || (a.note || '') === (value || '')) return;
    api('/api/answers/' + id + '/review', 'POST', { review: a.review, note: value }).catch(function (e) { toast(e.message); });
  }
  function lockStudent(id, locked) {
    api('/api/students/' + id + '/lock', 'POST', { locked: locked }).catch(function (e) { toast(e.message); });
  }
  function removeStudent(s) {
    if (!confirm('أحذف الطالب «' + s.name + '» من الصف؟ تنحذف إجاباته ونقاطه.')) return;
    api('/api/students/' + s.id, 'DELETE').catch(function (e) { toast(e.message); });
  }
  function addStudent() {
    var name = prompt('اسم الطالب:');
    if (!name || name.trim().length < 2) return;
    var pin = prompt('رقم سري للطالب (اختياري، ٤ أرقام على الأقل):') || '';
    api('/api/classes/' + currentClassId + '/students', 'POST', { name: name.trim(), pin: pin.trim() })
      .then(function () { toast('أُضيف الطالب'); })
      .catch(function (err) { toast(err.message); });
  }

  /* ---------------- QR ---------------- */
  function joinUrl() { return location.origin + '/?code=' + encodeURIComponent($('classCode').textContent.trim()); }
  function openQr() {
    var url = joinUrl();
    var box = h('div', { class: 'qr-box' });
    try {
      var qr = qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      box.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
    } catch (e) {
      box.append(h('div', { class: 'empty' }, 'ما قدرنا نرسم الكود، استخدم الرقم.'));
    }
    var overlay = h('div', { class: 'overlay' },
      h('div', { class: 'modal', style: 'text-align:center' },
        h('h3', {}, 'دخول الطلاب'),
        h('p', { class: 'hint' }, 'الطالب يصوّر الكود بجواله، أو يفتح الرابط ويكتب رقم الحصة واسمه.'),
        box,
        h('div', { style: 'font-size:34px;font-weight:800;letter-spacing:.22em;margin:14px 0 4px' }, $('classCode').textContent.trim()),
        h('div', { class: 'join-link' }, url),
        h('div', { class: 'row-end' },
          h('button', { class: 'btn btn-ghost', onclick: function () { overlay.remove(); } }, 'إغلاق'),
          h('button', {
            class: 'btn btn-primary',
            onclick: function () {
              if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { toast('اننسخ الرابط'); }).catch(function () { toast(url); });
              else toast(url);
            },
          }, 'انسخ الرابط'))));
    document.body.append(overlay);
  }

  /* ---------------- modal: صف جديد ---------------- */
  function openClassModal(firstTime) {
    var nameI = h('input', { class: 'input', placeholder: 'مثال: ٣/٢ — الصف الثالث' });
    var subjI = h('input', { class: 'input', placeholder: 'مثال: علوم' });
    var gradeI = h('input', { class: 'input', placeholder: 'مثال: الثالث المتوسط' });
    var overlay = h('div', { class: 'overlay' },
      h('div', { class: 'modal' },
        h('h3', {}, firstTime ? 'أنشئ صفك الأول' : 'صف جديد'),
        h('p', { class: 'hint' }, 'كل صف له رقم حصة خاص، تعطيه لطلابك. تقدر تعمل أكثر من صف.'),
        h('label', { class: 'field' }, h('span', {}, 'اسم الصف'), nameI),
        h('label', { class: 'field' }, h('span', {}, 'المادة'), subjI),
        h('label', { class: 'field' }, h('span', {}, 'الصف الدراسي'), gradeI),
        h('div', { class: 'row-end' },
          firstTime ? null : h('button', { class: 'btn btn-ghost', onclick: function () { overlay.remove(); } }, 'إلغاء'),
          h('button', {
            class: 'btn btn-primary',
            onclick: function () {
              var name = nameI.value.trim();
              if (name.length < 2) { nameI.focus(); return; }
              api('/api/classes', 'POST', { name: name, subject: subjI.value.trim(), grade: gradeI.value.trim() })
                .then(function (res) {
                  overlay.remove();
                  classes.push(res.klass);
                  renderClassOptions();
                  selectClass(res.klass.id);
                  toast('أُنشئ الصف — رقم الحصة ' + res.klass.code);
                })
                .catch(function (err) { toast(err.message); });
            },
          }, 'إنشاء الصف'))));
    document.body.append(overlay);
    nameI.focus();
  }

  /* ---------------- tabs ---------------- */
  function setView(next) {
    view = next;
    $('tabAnswers').classList.toggle('on', next === 'answers');
    $('tabBoards').classList.toggle('on', next === 'boards');
    $('answersView').hidden = next !== 'answers';
    $('boardsView').hidden = next !== 'boards';
  }

  /* ---------------- wiring ---------------- */
  $('sendQ').addEventListener('click', sendQuestion);
  $('qText').addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); sendQuestion(); }
  });
  $('classSelect').addEventListener('change', function (e) { selectClass(e.target.value); });
  $('newClassBtn').addEventListener('click', function () { openClassModal(false); });
  $('addStudentBtn').addEventListener('click', addStudent);
  $('qrBtn').addEventListener('click', openQr);
  $('tabAnswers').addEventListener('click', function () { setView('answers'); });
  $('tabBoards').addEventListener('click', function () { setView('boards'); });
  $('cheerBtn').addEventListener('click', function () {
    api('/api/classes/' + currentClassId + '/cheer', 'POST', { text: 'أحسنت للجميع!' })
      .then(function () { toast('وصل التحفيز لكل الطلاب'); })
      .catch(function (e) { toast(e.message); });
  });
  $('endBtn').addEventListener('click', function () {
    if (!confirm('إنهاء الحصة؟ يُغلق السؤال الحالي، وتنحفظ كل الإجابات والنجوم.')) return;
    var qn = state && state.question;
    var done = qn && qn.status === 'open'
      ? api('/api/questions/' + qn.id + '/close', 'POST', {})
      : Promise.resolve();
    done.then(function () { return api('/api/classes/' + currentClassId + '/showcase', 'POST', { answerId: null }); })
      .then(function () { toast('انتهت الحصة — كل شيء محفوظ'); })
      .catch(function (e) { toast(e.message); });
  });
  $('lockAllBtn').addEventListener('click', function () {
    var locked = state ? !state.klass.locked : true;
    api('/api/classes/' + currentClassId + '/lock', 'POST', { locked: locked }).catch(function (e) { toast(e.message); });
  });
  $('exportBtn').addEventListener('click', function () {
    if (!currentClassId) return;
    location.href = '/api/classes/' + currentClassId + '/attendance.csv';
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-sec]'), function (btn) {
    btn.addEventListener('click', function () {
      api('/api/classes/' + currentClassId + '/timer', 'POST', { seconds: Number(btn.dataset.sec) })
        .then(function () { toast(btn.dataset.sec === '0' ? 'أُوقف المؤقت' : 'بدأ المؤقت'); })
        .catch(function (e) { toast(e.message); });
    });
  });
  $('resetBtn').addEventListener('click', function () {
    if (!confirm('تصفير كل النجوم والتصحيح في هذا الصف؟ الإجابات تبقى.')) return;
    api('/api/classes/' + currentClassId + '/reset-points', 'POST', {}).then(function () { toast('تم التصفير'); }).catch(function (e) { toast(e.message); });
  });
  $('copyCode').addEventListener('click', function () {
    var code = $('classCode').textContent.trim();
    var done = function () { toast('رقم الحصة: ' + code); };
    if (navigator.clipboard) navigator.clipboard.writeText(code).then(done).catch(done); else done();
  });
  $('logoutBtn').addEventListener('click', function () {
    api('/api/teacher/logout', 'POST', {}).then(function () { location.href = '/'; });
  });

  /* ---- الذكاء الاصطناعي (يظهر فقط لو المفتاح مضبوط على السيرفر) ---- */
  var aiOn = false;
  api('/api/ai/status').then(function (st) {
    aiOn = !!st.enabled;
    if (!aiOn) return;
    ['aiGenBox', 'aiGradeBar', 'aiSummaryCard'].forEach(function (id) { var el = $(id); if (el) el.hidden = false; });
  }).catch(function () {});

  if ($('aiGenBtn')) $('aiGenBtn').addEventListener('click', function () {
    var src = $('aiSource').value.trim();
    if (src.length < 15) { toast('الصق نص الدرس أو عنوانه أولًا'); return; }
    if (!currentClassId) { toast('اختر صفًا أولًا'); return; }
    var btn = this; btn.disabled = true; $('aiGenMsg').textContent = 'جاري التوليد…';
    api('/api/classes/' + currentClassId + '/ai/questions', 'POST', { source: src })
      .then(function (d) {
        $('aiGenMsg').textContent = '';
        var list = $('aiList'); list.textContent = '';
        d.questions.forEach(function (qtext, i) {
          list.append(h('button', {
            class: 'ai-q', type: 'button', onclick: function () { $('qText').value = qtext; $('qText').focus(); },
          }, h('span', { class: 'ai-n' }, toAr(i + 1)), h('span', {}, qtext)));
        });
        toast('جاهز ' + toAr(d.questions.length) + ' أسئلة — اضغط على أي سؤال لتعبئته');
      })
      .catch(function (e) { $('aiGenMsg').textContent = ''; toast(e.message); })
      .then(function () { btn.disabled = false; });
  });

  if ($('aiGradeBtn')) $('aiGradeBtn').addEventListener('click', function () {
    if (!currentClassId) { toast('اختر صفًا أولًا'); return; }
    var btn = this; btn.disabled = true;
    api('/api/classes/' + currentClassId + '/ai/grade', 'POST', { modelAnswer: $('aiModelAnswer').value.trim() })
      .then(function (d) { toast('صُححت ' + toAr(d.graded) + ' إجابة' + (d.failed ? ' · فشل ' + toAr(d.failed) : '')); })
      .catch(function (e) { toast(e.message); })
      .then(function () { btn.disabled = false; });
  });

  function renderSummary(sum) {
    var box = $('aiSummaryBox'); box.textContent = '';
    box.append(h('p', { class: 'ai-sum' }, sum.summary || ''));
    if (sum.strengths && sum.strengths.length) {
      box.append(h('div', { class: 'ai-list2' }, h('b', {}, 'نقاط قوة'), h('ul', {}, sum.strengths.map(function (x) { return h('li', {}, x); }))));
    }
    if (sum.gaps && sum.gaps.length) {
      box.append(h('div', { class: 'ai-list2' }, h('b', {}, 'نقاط تحتاج متابعة'), h('ul', {}, sum.gaps.map(function (x) { return h('li', {}, x); }))));
    }
  }

  if ($('aiSumBtn')) $('aiSumBtn').addEventListener('click', function () {
    if (!currentClassId) { toast('اختر صفًا أولًا'); return; }
    var btn = this; btn.disabled = true; $('aiSumMsg').textContent = ' جاري التحليل…';
    api('/api/classes/' + currentClassId + '/ai/summary', 'POST', {})
      .then(function (d) { $('aiSumMsg').textContent = ''; renderSummary(d.summary); })
      .catch(function (e) { $('aiSumMsg').textContent = ''; toast(e.message); })
      .then(function () { btn.disabled = false; });
  });

  boot();
})();
