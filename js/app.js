/* ============================================================
   A-LEVEL ECHO — app.js
   ① 설정 → ② 음독(5회 통과 카운트) → ③ 완료(타이머 · 기록 · 시트 전송)
   ============================================================ */
(function () {
  'use strict';

  var E = window.EchoEngine;
  var CFG = window.ECHO_CONFIG || {};
  var SRClass = window.SpeechRecognition || window.webkitSpeechRecognition || null;

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  var LS = {
    settings: 'alevel-echo:settings:v1',
    records: 'alevel-echo:records:v1',
    last: 'alevel-echo:last:v1',
    call: 'alevel-echo:call:v1',
    makeup: 'alevel-echo:makeup:v1'
  };

  /* ---------- 상태 ---------- */
  var state = {
    phase: 'setup',                 // setup | read | done | call
    books: [],
    book: null,
    dataCache: {},
    session: null,                  // {words, startDay, endDay, requestedDays, demo, rangeLabel}
    index: 0,
    current: null,
    stamps: 0,
    wordWrong: 0,
    totalWrong: 0,
    totalPass: 0,
    totalAttempts: 0,
    startedAt: 0,
    elapsedMs: 0,
    timerId: null,
    finished: false,
    transitioning: false,
    name: '',
    school: '',
    grade: '',
    teacher: '',
    startDay: 1,
    dayCount: 10,
    demo: false,
    demoCount: 3,
    callReturn: 'done',
    call: null,
    settings: {
      judgment: CFG.DEFAULT_JUDGMENT || 'basic',
      hideMeaning: false,
      manual: false,
      sound: true,
      vibrate: true,
      ttsRate: CFG.DEFAULT_TTS_RATE || 0.85
    },
    lastRecord: null,
    previewWords: [],
    urlFilled: false,
    assignLoaded: false,
    locked: true,               // 학생 배정 잠금 (기본) — 교사용 설정에서만 해제
    assignment: null,           // {teacher, startDate, totalDays, todayRangeText, todayStartDay, todayDays}
    makeupAllowed: null,        // 어제 하루치 보충 가능 1건 (doGet makeupAllowed 또는 ?missed= 테스트)
    missedList: [],
    olderMissed: [],
    weekMissed: 0,
    weekendRequired: false,
    makeupDoneToday: false,
    makeupRun: null             // 보충 세션: {date, startDay, endDay, rangeText}
  };

  /* 테스트·검증용 진단 객체 (화면에는 영향 없음) */
  var debug = {
    tts: { count: 0, last: null, calls: [] },
    attempts: [],
    callAttempts: [],
    events: [],
    wakeLock: { requests: 0, acquires: 0, releases: 0, errors: 0, lastError: null, held: false }
  };
  window.__echo = { state: state, debug: debug };

  /* ============================================================
     유틸
     ============================================================ */
  var toastTimer = null;
  function showToast(msg, ms) {
    var el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, ms || 2300);
  }

  function lsGet(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }
  function lsSet(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }

  function webhookUrl() {
    return String(CFG.SHEETS_WEBHOOK_URL || '').trim();
  }

  function fetchWithTimeout(url, options, timeoutMs) {
    var ctrl = ('AbortController' in window) ? new AbortController() : null;
    var opts = Object.assign({}, options || {});
    if (ctrl) opts.signal = ctrl.signal;
    var t = null;
    if (ctrl) t = setTimeout(function () { ctrl.abort(); }, timeoutMs || 9000);
    return fetch(url, opts).then(function (res) {
      if (t) clearTimeout(t);
      return res;
    }, function (err) {
      if (t) clearTimeout(t);
      throw err;
    });
  }

  /* ============================================================
     설정 불러오기 / 저장
     ============================================================ */
  function loadSettings() {
    var saved = lsGet(LS.settings, null);
    if (saved && typeof saved === 'object') {
      Object.keys(state.settings).forEach(function (k) {
        if (typeof saved[k] === typeof state.settings[k]) state.settings[k] = saved[k];
      });
    }
    state.settings.judgment = state.settings.judgment === 'strict' ? 'strict' : 'basic';
    state.settings.ttsRate = Math.min(1.1, Math.max(0.6, Number(state.settings.ttsRate) || 0.85));
  }
  function saveSettings() { lsSet(LS.settings, state.settings); }
  function saveLast() {
    lsSet(LS.last, { bookId: state.book ? state.book.id : null, startDay: state.startDay, dayCount: state.dayCount });
  }
  function loadLast() {
    var last = lsGet(LS.last, null);
    if (!last) return;
    if (last.dayCount === 5 || last.dayCount === 10) state.dayCount = last.dayCount;
    if (last.bookId) {
      var b = state.books.find(function (x) { return x.id === last.bookId; });
      if (b) state.book = b;
    }
    if (last.startDay) state.startDay = last.startDay;
  }

  /* ---------- 날짜 도우미 (보충은 '어제' 하루치만) ---------- */
  function parseISODate(iso) {
    var m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(iso || ''));
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  }
  function addDaysISO(iso, n) {
    var d = parseISODate(iso);
    if (!d) return '';
    d.setDate(d.getDate() + n);
    return E.dateISO(d);
  }
  function todayISO() { return E.dateISO(new Date()); }
  function yesterdayISO() { return addDaysISO(todayISO(), -1); }

  /* ============================================================
     교재 목록 · 데이터 로딩
     ============================================================ */
  function fetchBooks() {
    return fetch(new URL('data/books.json', location.href).href, { cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (list) {
      if (!Array.isArray(list) || !list.length) throw new Error('교재 목록이 비어 있음');
      return list;
    });
  }

  function getBookData(bookId) {
    if (state.dataCache[bookId]) return Promise.resolve(state.dataCache[bookId]);
    var meta = state.books.find(function (b) { return b.id === bookId; });
    if (!meta) return Promise.reject(new Error('교재를 찾을 수 없음: ' + bookId));
    return fetch(new URL(meta.file, location.href).href).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (data) {
      state.dataCache[bookId] = data;
      return data;
    });
  }

  function populateBookSelect() {
    var sel = $('#bookSelect');
    sel.innerHTML = '';
    ['중등', '고등'].forEach(function (tier) {
      var list = state.books.filter(function (b) { return b.tier === tier; });
      if (!list.length) return;
      var og = document.createElement('optgroup');
      og.label = tier;
      list.forEach(function (b) {
        var opt = document.createElement('option');
        opt.value = b.id;
        opt.textContent = b.label + (b.hasMeaning ? '' : ' · 뜻 없음(단어만)');
        og.appendChild(opt);
      });
      sel.appendChild(og);
    });
    if (state.book) sel.value = state.book.id;
    state.book = state.books.find(function (b) { return b.id === sel.value; }) || state.books[0];
    updateBookHint();
  }

  function updateBookHint() {
    var b = state.book;
    var el = $('#bookHint');
    if (!b || !el) return;
    el.classList.remove('err');
    el.textContent = b.dayCount + ' DAY · ' + b.wordCount.toLocaleString() + '단어' +
      (b.hasMeaning ? '' : ' · 뜻 없음(단어만)');
  }

  function populateStartDay() {
    var sel = $('#startDaySelect');
    var book = state.book;
    if (!book) return;
    sel.innerHTML = '';
    for (var d = 1; d <= book.dayCount; d++) {
      var opt = document.createElement('option');
      opt.value = String(d);
      opt.textContent = 'DAY ' + d;
      sel.appendChild(opt);
    }
    var s = E.clampInt(state.startDay, 1, book.dayCount);
    state.startDay = s;
    sel.value = String(s);
  }

  function syncDaysSeg() {
    $$('#daysSeg button').forEach(function (btn) {
      var on = Number(btn.getAttribute('data-days')) === state.dayCount;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function syncDemoButton() {
    var btn = $('#btnDemo');
    var n = state.demoCount || 3;
    btn.setAttribute('aria-pressed', state.demo ? 'true' : 'false');
    $('#btnDemoLabel').textContent = state.demo ? ('시범 ' + n + '단어 모드 켜짐') : '시범 3단어 모드';
    $('#btnDemoSub').textContent = state.demo ? '누르면 끄기' : '빠른 테스트용';
  }

  function currentBook() {
    var id = $('#bookSelect').value;
    return state.books.find(function (b) { return b.id === id; }) || null;
  }

  /* 범위 요약 갱신 — 한 줄로 간단히 (DAY 1~5 · 250단어) + 잠금 카드(배정) 요약 */
  var summaryToken = 0;
  function refreshRangeSummary() {
    var book = state.book || currentBook();
    if (!book) return;
    var token = ++summaryToken;
    var rsRange = $('#rsRange'), rsCount = $('#rsCount'), rsSub = $('#rsSub');
    if (rsRange) rsRange.textContent = '…';
    if (rsCount) rsCount.textContent = '불러오는 중';
    if (rsSub) { rsSub.hidden = true; rsSub.textContent = ''; }
    getBookData(book.id).then(function (data) {
      if (token !== summaryToken) return;
      var s = E.clampInt(state.startDay, 1, book.dayCount);
      state.startDay = s;
      if ($('#startDaySelect')) $('#startDaySelect').value = String(s);
      var session = E.buildSessionWords(data.words, s, state.dayCount, state.demo, state.demoCount);
      state.sessionPreview = session;
      if (rsRange) rsRange.textContent = session.rangeLabel;
      if (rsCount) rsCount.textContent = session.words.length.toLocaleString() + '단어';
      renderLockedSummary(session);
    }).catch(function (err) {
      if (token !== summaryToken) return;
      if (rsRange) rsRange.textContent = '불러오기 실패';
      if (rsCount) rsCount.textContent = '';
      if (rsSub) { rsSub.hidden = false; rsSub.textContent = errorMessage(err); }
      renderLockedSummary(null);
    });
  }

  /* ============================================================
     🔒 잠금 배정 카드 · 보충 카드 · 교사용 잠금 해제
     ============================================================ */
  function renderLockedSummary(session) {
    var rg = $('#assignRange'), ct = $('#assignCount');
    if (rg) rg.textContent = session ? session.rangeLabel : '—';
    if (ct) ct.textContent = session ? (session.words.length.toLocaleString() + '단어') : '—';
    renderLockedCard();
  }

  function renderLockedCard() {
    var b = state.book;
    var elBook = $('#assignBookName');
    if (elBook) elBook.textContent = b ? (b.book + ' · ' + b.version) : '—';
    var t = $('#assignTeacher');
    if (t) {
      var th = (state.assignment && state.assignment.teacher) || state.teacher || '';
      t.textContent = th ? ('담당 ' + th + ' 선생님') : '';
    }
    var tot = $('#assignTotal');
    if (tot) {
      var td = (state.assignment && state.assignment.totalDays) || (b && b.dayCount) || '';
      tot.textContent = td ? ('총 ' + td + ' DAY') : '';
    }
    var st = $('#assignStats');
    if (st) {
      var hasInfo = !!state.assignment || state.weekMissed > 0 || state.weekendRequired;
      var parts = [];
      if (hasInfo) {
        parts.push('이번 주 미완료 ' + (state.weekMissed || 0) + '회');
        if (state.weekendRequired) parts.push('주말 등원 대상');
      }
      st.hidden = parts.length === 0;
      st.textContent = parts.join(' · ');
      st.classList.toggle('warn', !!state.weekendRequired);
    }
  }

  function renderMakeupUI() {
    var card = $('#makeupCard'), cap = $('#makeupCap'), btn = $('#btnMakeup'), desc = $('#makeupDesc');
    if (!card) return;
    var mk = state.makeupAllowed;
    var show = !!(mk && !state.makeupDoneToday);
    card.hidden = !show;
    if (show) {
      btn.textContent = '밀린 범위 보충하기 (어제 ' + mk.rangeText + ')';
      desc.textContent = '어제 못 읽은 ' + mk.rangeText + ' · 오늘 범위와 함께 2배로 읽어요';
    }
    var older = (state.olderMissed || []).length;
    if (cap) {
      cap.hidden = older === 0;
      if (older > 0) cap.textContent = '이틀 전 이전 밀린 분량은 보충할 수 없어요.';
    }
  }

  function applyLockUI() {
    var ed = $('#rangeEditor'), lk = $('#assignLocked');
    if (ed) ed.hidden = state.locked;
    if (lk) lk.hidden = !state.locked;
    var u = $('#optUnlock'), t = $('#optTeacherRange');
    if (u) u.checked = !state.locked;
    if (t) t.checked = !state.locked;
  }

  function setLocked(locked, quiet) {
    state.locked = !!locked;
    applyLockUI();
    refreshRangeSummary();
    debug.events.push({ t: Date.now(), e: 'lock:' + (state.locked ? 'locked' : 'unlocked') });
    if (!quiet) {
      showToast(state.locked ? '학생 배정 잠금 상태 (학생은 범위를 바꿀 수 없어요)' : '교사 테스트 모드 — 범위를 직접 설정할 수 있어요');
    }
  }

  /* 어제 하루치 보충 시작 */
  function onMakeupClick() {
    readStudentFields();
    if (!state.name) {
      showToast('학생 이름을 입력해 주세요');
      $('#nameInput').focus();
      return;
    }
    var mk = state.makeupAllowed;
    if (!mk || state.makeupDoneToday) return;
    var book = currentBook();
    if (!book) { showToast('단어장을 불러오지 못했어요'); return; }
    state.book = book;
    state.makeupRun = mk;
    var cached = state.dataCache[book.id];
    if (cached) { runStart(cached); return; }
    var btn = $('#btnMakeup');
    btn.disabled = true;
    getBookData(book.id).then(function (data) {
      btn.disabled = false;
      runStart(data);
    }).catch(function (err) {
      btn.disabled = false;
      state.makeupRun = null;
      showToast(errorMessage(err), 3600);
    });
  }

  function errorMessage(err) {
    var base = (err && err.message) ? err.message : String(err);
    if (location.protocol === 'file:') {
      return '파일을 직접 열면 단어 데이터를 불러올 수 없어요. 로컬 서버(python3 -m http.server)나 배포 주소(https://…)로 열어 주세요.';
    }
    return '단어 데이터를 불러오지 못했어요 (' + base + '). 인터넷 연결을 확인해 주세요.';
  }

  /* ============================================================
     화면 전환 · 단계 표시
     ============================================================ */
  function setStep(n) {
    $$('#steps li').forEach(function (li) {
      var i = Number(li.getAttribute('data-step'));
      li.classList.toggle('on', i === n);
      li.classList.toggle('done', i < n);
      if (i === n) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
    });
  }

  function setScreen(name) {
    state.phase = name;
    $('#screen-setup').hidden = name !== 'setup';
    $('#screen-read').hidden = name !== 'read';
    $('#screen-done').hidden = name !== 'done';
    $('#screen-call').hidden = name !== 'call';
    setStep(name === 'setup' ? 1 : name === 'read' ? 2 : name === 'done' ? 3 : 4);
    document.body.classList.remove('in-setup', 'in-read', 'in-done', 'in-call');
    document.body.classList.add('in-' + name);
    window.scrollTo(0, 0);
    syncWakeLock();   // 화면 꺼짐 방지: 음독·확인 콜 중에만 유지, 그 외에는 해제
  }

  /* ============================================================
     설정 화면
     ============================================================ */
  function syncOptionUI() {
    $$('#judgmentSeg button').forEach(function (b) {
      var on = b.getAttribute('data-judgment') === state.settings.judgment;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var hid = $('#optHideMeaning'); if (hid) hid.checked = state.settings.hideMeaning;
    var man = $('#optManual'); if (man) man.checked = state.settings.manual;
    var snd = $('#optSound'); if (snd) snd.checked = state.settings.sound;
    var vib = $('#optVibrate'); if (vib) vib.checked = state.settings.vibrate;
    var rate = $('#ttsRate'); if (rate) rate.value = String(state.settings.ttsRate);
    var rl = $('#ttsRateLabel'); if (rl) rl.textContent = Number(state.settings.ttsRate).toFixed(2).replace(/0$/, '');
    // 읽기 화면에도 즉시 반영
    if (state.current) {
      var mt = $('#meaningText'); if (mt) mt.classList.toggle('is-hidden', !!state.settings.hideMeaning);
    }
    syncManualUI();
  }

  function syncManualUI() {
    var manual = !!state.settings.manual;
    var panel = $('#manualPanel'); if (panel) panel.hidden = !(manual && state.phase === 'read');
    var live = $('#liveBox'); if (live) live.hidden = manual && state.phase === 'read';
    var micRow = $('#micRow'); if (micRow) micRow.hidden = manual && state.phase === 'read';
  }

  function showAutofill(text) {
    $('#autofillBadge').hidden = false;
    $('#autofillText').textContent = text;
  }

  /* ============================================================
     URL 파라미터 · 학생배정 자동 입력
     ============================================================ */
  function applyUrlParams() {
    var p = new URLSearchParams(location.search);
    var info = { name: null, hasBook: false, hasStart: false, hasDays: false, autostart: false, assign: false };
    if (!p.toString()) return info;

    var name = (p.get('name') || p.get('학생명') || '').trim();
    if (name) { state.name = name.slice(0, 20); $('#nameInput').value = state.name; info.name = state.name; }
    ['school', 'grade', 'teacher'].forEach(function (k) {
      var v = (p.get(k) || '').trim();
      if (v) { state[k] = v.slice(0, 20); $('#' + k + 'Input').value = state[k]; }
    });

    var bookParam = (p.get('book') || '').trim();
    if (bookParam) {
      var b = E.findBookByIdOrName(state.books, bookParam);
      if (b) { state.book = b; $('#bookSelect').value = b.id; info.hasBook = true; }
      else showToast('주소의 단어장 이름을 찾지 못했어요: ' + bookParam);
    }
    if (p.get('version')) {
      var b2 = E.resolveBook(state.books, bookParam, p.get('version'));
      if (b2 && !info.hasBook) { state.book = b2; $('#bookSelect').value = b2.id; info.hasBook = true; }
    }
    populateStartDay();

    if (p.get('start')) {
      var st = parseInt(p.get('start'), 10);
      if (!isNaN(st)) { state.startDay = E.clampInt(st, 1, state.book.dayCount); $('#startDaySelect').value = String(state.startDay); info.hasStart = true; }
    }
    if (p.get('days')) {
      var dd = parseInt(p.get('days'), 10);
      if (dd === 5 || dd === 10) { state.dayCount = dd; info.hasDays = true; }
      else if (dd >= 1) { state.dayCount = dd >= 10 ? 10 : 5; info.hasDays = true; }
    }
    if (p.get('demo') === '1' || p.get('demo') === 'true') { state.demo = true; state.demoCount = 3; }
    else if (/^\d+$/.test((p.get('demo') || '').trim())) {
      var dn = parseInt(p.get('demo'), 10);
      if (dn >= 1 && dn <= 10) { state.demo = true; state.demoCount = dn > 1 ? dn : 3; }
    }
    if (p.get('manual') === '1' || p.get('manual') === 'true') state.settings.manual = true;
    if (p.get('mode') === 'strict') state.settings.judgment = 'strict';
    if (p.get('mode') === 'basic') state.settings.judgment = 'basic';
    if (p.get('hide') === '1') state.settings.hideMeaning = true;
    if (p.get('autostart') === '1') info.autostart = true;
    if (p.get('assign') === '1') info.assign = true;
    var mkInfo = parseMissedParam(p.get('missed') || p.get('makeup') || '');
    if (mkInfo) info.missed = true;

    var marked = !!(info.name || info.hasBook || info.hasStart || info.hasDays || p.get('demo') || p.get('manual') || p.get('mode') || p.get('hide') || mkInfo);
    state.urlFilled = marked;
    if (marked && !(p.get('assign') === '1' && !info.name)) {
      showAutofill('주소에서 자동으로 채웠어요' + (info.name ? ' · ' + info.name : ''));
    }
    return info;
  }

  /** URL 테스트용 보충 파라미터 (?missed=11-20 또는 ?missed=11-20,1-10)
   *  · 첫 항목 = 어제 하루치(보충 가능 1건), 두 번째부터는 '이틀 전 이전' 밀린 분량으로 안내만
   */
  function parseMissedParam(raw) {
    raw = String(raw || '').trim();
    if (!raw) return null;
    var parts = raw.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    var items = [];
    var y = yesterdayISO();
    for (var i = 0; i < parts.length; i++) {
      var m = /^(\d{1,2})\s*[-~]\s*(\d{1,2})$/.exec(parts[i]);
      if (!m) continue;
      var s = parseInt(m[1], 10), e = parseInt(m[2], 10);
      if (s < 1 || e < s) continue;
      items.push({
        date: addDaysISO(y, -i),
        startDay: s, endDay: e,
        rangeText: s === e ? ('DAY ' + s) : ('DAY ' + s + '~' + e)
      });
    }
    if (!items.length) return null;
    state.makeupAllowed = items[0];
    state.missedList = items.slice();
    state.olderMissed = items.slice(1);
    state.weekMissed = items.length;
    state.weekendRequired = items.length >= 3;
    return { count: items.length };
  }

  function lookupAssignment(name) {
    var url = webhookUrl();
    if (!url) return Promise.reject(new Error('no-webhook'));
    var q = url + (url.indexOf('?') >= 0 ? '&' : '?') + 'name=' + encodeURIComponent(name);
    return fetchWithTimeout(q, { method: 'GET', redirect: 'follow', cache: 'no-store' }, 9000).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    });
  }

  function applyAssignment(a) {
    if (!a) return false;
    if (a.name) { state.name = a.name; $('#nameInput').value = a.name; }
    if (a.school) { state.school = a.school; $('#schoolInput').value = a.school; }
    if (a.grade) { state.grade = String(a.grade); $('#gradeInput').value = String(a.grade); }
    if (a.teacher) { state.teacher = a.teacher; $('#teacherInput').value = a.teacher; }
    var book = E.resolveBook(state.books, a.book, a.version);
    if (book) {
      state.book = book;
      $('#bookSelect').value = book.id;
      populateStartDay();
    }
    // v1.2.0 : 오늘 범위(자동 진도) — 없으면 배정의 시작 DAY 그대로
    var todayStart = (typeof a.todayStartDay === 'number' && a.todayStartDay > 0) ? a.todayStartDay : (a.startDay || 1);
    var todayDays = (a.todayDays === 5 || a.todayDays === 10) ? a.todayDays : ((a.days === 5 || a.days === 10) ? a.days : state.dayCount);
    if (book) {
      state.startDay = E.clampInt(todayStart, 1, book.dayCount);
    } else {
      state.startDay = Math.max(1, todayStart);
    }
    state.dayCount = todayDays;
    if ($('#startDaySelect')) $('#startDaySelect').value = String(state.startDay);
    syncDaysSeg();

    state.assignment = {
      teacher: a.teacher || state.teacher || '',
      startDate: a.startDate || '',
      totalDays: a.totalDays || (book ? book.dayCount : null),
      todayRangeText: a.todayRangeText || '',
      todayStartDay: state.startDay,
      todayDays: state.dayCount,
      row: a.row || null
    };
    state.makeupAllowed = a.makeupAllowed || null;
    state.missedList = Array.isArray(a.missedList) ? a.missedList : [];
    state.weekMissed = (typeof a.weekMissed === 'number') ? a.weekMissed : 0;
    state.weekendRequired = !!a.weekendRequired;
    var y = yesterdayISO();
    state.olderMissed = state.missedList.filter(function (m) { return m.date !== y; });
    state.makeupDoneToday = false;
    state.makeupRun = null;

    refreshRangeSummary();
    renderLockedCard();
    renderMakeupUI();
    state.assignLoaded = true;
    if (book) {
      showAutofill('담임선생님 배정을 불러왔어요 · ' + (a.name || state.name) + ' · ' + book.book + ' ' + book.version +
        ' · 오늘 ' + (a.todayRangeText || ('DAY ' + state.startDay + '~' + (state.startDay + state.dayCount - 1))));
      return true;
    }
    showToast('배정의 단어장을 찾지 못했어요: ' + a.book + ' ' + a.version);
    return false;
  }

  function tryAutoAssign(name) {
    if (!name || !webhookUrl()) return;
    lookupAssignment(name).then(function (data) {
      if (data && data.ok && data.found && data.assignment) { applyAssignment(data.assignment); return; }
      if (data && data.ok && !data.found && state.locked) {
        showToast('‘' + name + '’ 배정을 찾지 못했어요. 선생님께 문의해 주세요.', 3200);
      }
    }).catch(function () { /* 조용히 무시 — URL 파라미터/수동 설정으로 계속 */ });
  }

  function fillAssignResult(text, cls) {
    var el = $('#assignResult');
    el.hidden = false;
    el.className = 't-result' + (cls ? ' ' + cls : '');
    el.textContent = text;
  }

  function onAssignLookup() {
    var name = ($('#assignNameInput').value || $('#nameInput').value || '').trim();
    if (!name) { fillAssignResult('학생 이름을 입력해 주세요.', 'bad'); return; }
    if (!webhookUrl()) { fillAssignResult('연동 전이에요. js/config.js의 SHEETS_WEBHOOK_URL을 먼저 넣어 주세요.', 'bad'); return; }
    fillAssignResult('불러오는 중…', '');
    lookupAssignment(name).then(function (data) {
      if (!data || !data.ok) { fillAssignResult('조회 실패: ' + ((data && data.error) || '알 수 없는 응답'), 'bad'); return; }
      if (!data.found) { fillAssignResult('‘' + name + '’ 학생을 [에코] 학생배정에서 찾지 못했어요.', 'bad'); return; }
      var a = data.assignment;
      var ok = applyAssignment(a);
      fillAssignResult(
        (ok ? '불러왔어요.\n' : '단어장 매칭 실패!\n') +
        (a.teacher ? '담당: ' + a.teacher + ' · ' : '') +
        '학생: ' + (a.name || '') + (a.school ? ' · ' + a.school : '') + (a.grade ? ' ' + a.grade : '') +
        '\n단어장: ' + a.book + ' · ' + a.version +
        '\n오늘 범위: ' + (a.todayRangeText || ('DAY ' + state.startDay + '~' + (state.startDay + state.dayCount - 1))) +
        ' · 하루 ' + a.days + 'DAY' + (a.totalDays ? ' · 총 ' + a.totalDays + ' DAY' : '') +
        (a.weekMissed != null ? '\n이번 주 미완료 ' + a.weekMissed + '회' + (a.weekendRequired ? ' · 주말 등원 대상' : '') : '') +
        (a.makeupAllowed ? '\n보충 가능: 어제 ' + a.makeupAllowed.rangeText : '') +
        (a.status ? ' · 상태: ' + a.status : '') +
        (data.matches > 1 ? '\n(같은 이름 ' + data.matches + '건 중 첫 번째 진행중 배정 사용)' : ''),
        ok ? 'ok' : 'bad'
      );
    }).catch(function (err) {
      fillAssignResult('조회 실패: ' + (err && err.message === 'no-webhook' ? '웹훅 주소가 비어 있어요.' : (err.message || err)), 'bad');
    });
  }

  /* ============================================================
     화면 꺼짐 방지 (Screen Wake Lock API)
     - 음독(read) 진행 중 · 확인 콜(call) 진행 중에만 잠금 유지
     - 다른 앱에 다녀오면 visibilitychange에서 자동 재요청
     - DAY 완료·중지·이탈 시 즉시 해제
     - 미지원 브라우저·권한 거절·비활성 탭은 try/catch로 조용히 폴백
     ============================================================ */
  var wake = { sentinel: null, pending: null, seq: 0, lastError: null };

  function wakeLockSupported() {
    return !!(typeof navigator !== 'undefined' && navigator.wakeLock && typeof navigator.wakeLock.request === 'function');
  }

  function wakeShouldHold() {
    if (state.phase === 'read' && !state.finished) return true;
    if (state.phase === 'call' && call && call.screen && call.active && !call.result) return true;
    return false;
  }

  function requestWakeLock() {
    if (!wakeShouldHold()) { releaseWakeLock(); return Promise.resolve(false); }
    if (!wakeLockSupported()) return Promise.resolve(false);
    if (wake.sentinel && !wake.sentinel.released) return Promise.resolve(true);
    if (wake.pending) return wake.pending;
    var seq = ++wake.seq;
    debug.wakeLock.requests++;
    try {
      wake.pending = navigator.wakeLock.request('screen').then(function (s) {
        wake.pending = null;
        if (seq !== wake.seq || !wakeShouldHold()) {
          try { s.release(); } catch (e) { /* noop */ }
          return false;
        }
        wake.sentinel = s;
        debug.wakeLock.acquires++;
        debug.wakeLock.held = true;
        debug.events.push({ t: Date.now(), e: 'wake:acquired' });
        try {
          s.addEventListener('release', function () {
            if (wake.sentinel === s) { wake.sentinel = null; debug.wakeLock.held = false; }
            debug.events.push({ t: Date.now(), e: 'wake:released' });
          });
        } catch (e) { /* noop */ }
        return true;
      }).catch(function (err) {
        wake.pending = null;
        wake.lastError = (err && err.name) ? String(err.name) : String(err);
        debug.wakeLock.errors++;
        debug.wakeLock.lastError = wake.lastError;
        debug.events.push({ t: Date.now(), e: 'wake:error:' + wake.lastError });
        return false;   // 미지원·권한 거절·비활성 탭 — 조용히 폴백
      });
      return wake.pending;
    } catch (e) {
      wake.pending = null;
      wake.lastError = (e && e.name) ? String(e.name) : String(e);
      debug.wakeLock.errors++;
      debug.wakeLock.lastError = wake.lastError;
      debug.events.push({ t: Date.now(), e: 'wake:error:' + wake.lastError });
      return Promise.resolve(false);
    }
  }

  function releaseWakeLock() {
    wake.seq++;
    wake.pending = null;
    var s = wake.sentinel;
    wake.sentinel = null;
    debug.wakeLock.held = false;
    if (!s) return;
    try {
      var p = s.release();
      if (p && typeof p.catch === 'function') p.catch(function () { /* noop */ });
    } catch (e) { /* noop */ }
    debug.wakeLock.releases++;
    debug.events.push({ t: Date.now(), e: 'wake:release-called' });
  }

  function syncWakeLock() {
    if (wakeShouldHold()) requestWakeLock();
    else releaseWakeLock();
  }

  /* ============================================================
     음성 인식 (Web Speech API)
     ============================================================ */
  var rec = {
    recognizer: null,
    wanted: false,
    active: false,
    restartTimer: null,
    errors: 0,
    lastError: null,
    counter: null,          // 연속 인식용 세그먼트 카운터 (EchoEngine.createWordCounter)
    speaking: false,        // TTS 재생 중 — 마이크는 켜 둔 채 자기 목소리 인식 결과만 무시
    ttsSeq: 0,
    ignoreUntil: 0          // TTS 종료 직후 잔여 인식 결과 무시 창(ms)
  };
  var micWatchTimer = null;

  function micSupported() { return !!SRClass; }

  function setMicUI(kind, text) {
    var dot = $('#micDot'), st = $('#micState'), tg = $('#btnMicToggle');
    if (dot) dot.className = 'mic-dot' + (kind === 'on' ? ' on' : kind === 'err' ? ' err' : '');
    if (st) st.textContent = text;
    var big = $('#btnBigMic'), bl = $('#bigMicLabel');
    if (big) {
      big.hidden = !!state.settings.manual;
      big.classList.toggle('listening', kind === 'on');
      big.classList.toggle('off', !rec.wanted && kind !== 'err');
      big.classList.toggle('err', kind === 'err');
      big.setAttribute('aria-pressed', kind === 'on' ? 'true' : 'false');
    }
    if (bl) {
      bl.textContent = kind === 'on' ? '듣는 중…'
        : kind === 'err' ? '마이크를 확인해 주세요'
        : kind === 'off' ? '누르면 마이크 켜짐'
        : '마이크 준비 중…';
    }
    if (!tg) return;
    if (state.settings.manual) {
      tg.hidden = true;
      return;
    }
    tg.hidden = false;
    if (kind === 'on') tg.textContent = '음성 인식 끄기';
    else if (rec.wanted) tg.textContent = '음성 인식 끄기';
    else tg.textContent = '음성 인식 켜기';
  }

  function showMicHelp(show, reason) {
    var box = $('#micHelp');
    box.hidden = !show;
    if (!show) return;
    var title, items;
    if (reason === 'network') {
      title = '음성 인식 서버에 연결되지 않아요.';
      items = [
        '<b>인터넷 연결</b>을 확인해 주세요. (와이파이 · 데이터)',
        '그래도 안 되면 아래 <b>수동 테스트 모드</b>로 흐름을 확인할 수 있어요.'
      ];
    } else if (reason === 'unsupported') {
      title = '이 브라우저는 음성 인식을 지원하지 않아요.';
      items = [
        '<b>iPhone은 Safari</b>, PC·안드로이드는 <b>Chrome</b>으로 열어 주세요.',
        '인앱 브라우저(카톡 · 인스타 등)에서는 마이크가 막혀요.',
        '아래 <b>수동 테스트 모드</b>로 전체 흐름을 바로 확인할 수 있어요.'
      ];
    } else if (reason === 'capture') {
      title = '마이크 장치를 찾지 못했어요.';
      items = [
        '기기의 <b>마이크</b>가 연결돼 있는지, 다른 앱이 쓰고 있지 않은지 확인해 주세요.',
        '<b>iPhone은 Safari</b>로 열어야 음성 인식이 돼요. (카톡·인스타 인앱 브라우저 X)',
        '아래 <b>수동 테스트 모드</b>로 전체 흐름을 바로 확인할 수 있어요.'
      ];
    } else {
      title = '마이크를 쓸 수 없어요.';
      items = [
        '주소창의 <b>마이크 권한</b>을 ‘허용’으로 바꿔 주세요.',
        '<b>iPhone은 Safari</b>로 열어야 음성 인식이 돼요. (카톡·인스타 인앱 브라우저 X)',
        '지금 바로 흐름을 확인하려면 아래 <b>수동 테스트 모드</b>를 켜세요.'
      ];
    }
    $('#micHelpTitle').textContent = title;
    $('#micHelpList').innerHTML = items.map(function (t) { return '<li>' + t + '</li>'; }).join('');
  }

  function buildRecognizer() {
    var r = new SRClass();
    r.lang = 'en-US';
    r.continuous = true;      // DAY가 끝날 때까지 마이크를 켜 둔다 (한 번 말할 때마다 끄고 켜지 않음)
    r.interimResults = true;  // 실시간 중간 결과로 바로 카운트
    r.maxAlternatives = 5;

    r.onstart = function () {
      rec.active = true;
      rec.errors = 0;
      clearTimeout(micWatchTimer);
      // 새 인식 세션은 results 배열이 0부터 다시 시작한다 → 세그먼트 추적 초기화 (현재 단어 목표는 유지)
      if (rec.counter) {
        rec.counter.reset();
        if (state.current) rec.counter.beginWord(state.current.word, state.settings.judgment);
      }
      debug.events.push({ t: Date.now(), e: 'rec:start' });
      setMicUI('on', '듣는 중… 이제 단어를 읽어 보세요');
    };
    r.onresult = function (ev) { handleRecognitionResult(ev); };
    r.onerror = function (ev) { handleRecognitionError(ev.error, ev.message); };
    r.onend = function () {
      rec.active = false;
      debug.events.push({ t: Date.now(), e: 'rec:end' });
      // continuous를 무시하고 끊기는 브라우저(모바일 Chrome 간혈·iOS Safari)에서만 안전 재시작
      if (rec.wanted && state.phase === 'read' && !state.finished && !state.settings.manual) {
        clearTimeout(rec.restartTimer);
        rec.restartTimer = setTimeout(function () { safeStartRecognizer(); }, 120);
      } else {
        setMicUI('off', state.settings.manual ? '수동 테스트 모드' : '음성 인식 꺼짐');
      }
    };
    return r;
  }

  function safeStartRecognizer() {
    if (!SRClass || !rec.wanted || state.settings.manual) return;
    if (!rec.recognizer) rec.recognizer = buildRecognizer();
    try {
      rec.recognizer.start();
    } catch (err) {
      if (err && err.name === 'InvalidStateError') return; // 이미 듣는 중
      handleRecognitionError('start-failed', err && err.message);
    }
  }

  function startMic() {
    if (state.settings.manual) { setMicUI('off', '수동 테스트 모드'); return; }
    if (!SRClass) {
      setMicUI('err', '음성 인식을 지원하지 않는 브라우저');
      showMicHelp(true, 'unsupported');
      return;
    }
    rec.wanted = true;
    clearTimeout(rec.restartTimer);
    clearTimeout(micWatchTimer);
    setMicUI('wait', '마이크를 준비하는 중…');
    safeStartRecognizer();
    // 5초 안에 시작하지 않으면 권한 창을 확인하라고 안내
    micWatchTimer = setTimeout(function () {
      if (rec.wanted && !rec.active && !state.settings.manual && state.phase === 'read') {
        setMicUI('wait', '마이크 권한 창이 떴는지 확인해 주세요 — 안 보이면 주소창의 마이크 아이콘을 눌러 주세요');
      }
    }, 5000);
  }

  function stopMic() {
    rec.wanted = false;
    clearTimeout(rec.restartTimer);
    clearTimeout(micWatchTimer);
    if (rec.recognizer) {
      try { if (rec.recognizer.abort) rec.recognizer.abort(); else rec.recognizer.stop(); } catch (e) { /* noop */ }
    }
    rec.active = false;
  }

  function handleRecognitionError(error, message) {
    rec.lastError = error;
    debug.events.push({ t: Date.now(), e: 'rec:error:' + error });
    var fatal = ['not-allowed', 'service-not-allowed', 'audio-capture', 'start-failed'];
    if (fatal.indexOf(error) !== -1) {
      rec.wanted = false;
      clearTimeout(rec.restartTimer);
      clearTimeout(micWatchTimer);
      setMicUI('err', error === 'audio-capture' ? '마이크 장치를 찾지 못했어요' : '마이크 권한이 막혀 있어요');
      showMicHelp(true, error === 'audio-capture' ? 'capture' : 'denied');
      return;
    }
    if (error === 'no-speech') {
      setMicUI('wait', '아직 소리가 안 들려요 — 다시 듣는 중…');
      return;
    }
    if (error === 'aborted') return; // 사용자가 끄거나 다음 단어 준비 중
    if (error === 'network') {
      rec.errors = (rec.errors || 0) + 1;
      if (rec.errors >= 3) {
        rec.wanted = false;
        clearTimeout(rec.restartTimer);
        setMicUI('err', '음성 인식 서버 연결 실패');
        showMicHelp(true, 'network');
      } else {
        setMicUI('wait', '음성 인식 서버에 다시 연결하는 중…');
      }
      return;
    }
    setMicUI('err', '음성 인식 오류: ' + (error || 'unknown'));
  }

  function collectAlternatives(res) {
    var alts = [];
    if (!res) return alts;
    var n = res.length || 0;
    for (var k = 0; k < n && k < 8; k++) {
      var t = (res[k] && res[k].transcript) ? String(res[k].transcript).trim() : '';
      if (t) alts.push(t);
    }
    return alts;
  }

  function ensureCounter() {
    if (!rec.counter && E.createWordCounter) rec.counter = E.createWordCounter();
    return rec.counter;
  }

  function isTtsSpeaking(now) {
    return !!rec.speaking || (rec.ignoreUntil && now < rec.ignoreUntil);
  }

  // TTS 재생 중(마이크는 켜 둔 채) 자기 목소리 인식 결과를 흡수해 버린다 — 이후 새 발화만 카운트된다
  function absorbRecognitionResults(counter, results, now) {
    for (var i = 0; i < results.length; i++) {
      var res = results[i];
      if (!res) continue;
      var alts = collectAlternatives(res);
      if (!alts.length) continue;
      counter.absorb(i, alts, !!res.isFinal, now);
    }
  }

  /**
   * 연속 듣기(continuous) + 실시간 중간 인식(interim) 카운팅.
   * ev.results의 세그먼트마다 카운터가 consumed/cut을 추적하므로
   *  - interim이 길어져도 "apple" → "apple apple" → "apple apple apple"(final)이 1+1+1로만 쌓이고
   *  - 전체 results가 재배달되거나 final이 중복돼도 이중 카운트되지 않는다.
   *  - 오발음은 final 세그먼트에 유효 매칭이 0건일 때만 센다(interim 중에는 세지 않음).
   */
  function handleRecognitionResult(ev) {
    if (state.phase !== 'read' || state.finished) return;
    var counter = ensureCounter();
    if (!counter) return;
    var results = (ev && ev.results) || [];
    var now = Date.now();

    // TTS 재생 중 + 직후 잔여 창: 결과를 흡수(컷)만 하고 카운트·오발음은 하지 않는다
    if (isTtsSpeaking(now)) {
      absorbRecognitionResults(counter, results, now);
      return;
    }
    // 5/5 통과 직후 전환 대기(680ms): 완료 순간에 컷을 찍어 두었으므로
    // 이 구간의 발화는 버리지 않고 다음 단어 이벤트에서 새 단어 몫으로 계산된다
    if (state.transitioning || !state.current) return;

    var addedTotal = 0, missTotal = 0, matchedText = null;
    var liveText = '', finalText = '';
    for (var i = 0; i < results.length; i++) {
      var res = results[i];
      if (!res) continue;
      var alts = collectAlternatives(res);
      if (!alts.length) continue;
      var out = counter.feed(i, alts, !!res.isFinal, now);
      if (out.added > 0) {
        addedTotal += out.added;
        if (out.matchedText) matchedText = out.matchedText;
      }
      if (out.miss) missTotal++;
      if (res.isFinal) finalText = alts[0];
      else liveText = alts[0];
    }

    if (liveText) showHeard(liveText, addedTotal > 0 ? '' : 'live');
    else if (finalText) showHeard(finalText);

    if (addedTotal > 0) {
      debug.attempts.push({ t: now, target: state.current.word, alts: [matchedText || liveText || finalText || ''], matched: matchedText, added: addedTotal, source: 'voice', mode: state.settings.judgment });
      addStamps(addedTotal, 'voice');
    }
    for (var m = 0; m < missTotal; m++) {
      if (state.phase !== 'read' || state.finished || state.transitioning) break;
      debug.attempts.push({ t: now, target: state.current ? state.current.word : '', alts: [finalText || liveText || ''], matched: null, added: 0, source: 'voice', mode: state.settings.judgment });
      state.totalAttempts++;
      onWrong('voice');
    }
  }

  function showHeard(text, cls) {
    var el = $('#heardText');
    el.textContent = text || '들린 말이 여기에 표시됩니다';
    el.classList.remove('is-empty', 'is-live');
    if (!text) el.classList.add('is-empty');
    else if (cls === 'live') el.classList.add('is-live');
  }

  /* ============================================================
     판정 → 스탬프 · 오발음 · 다음 단어
     ============================================================ */
  function addStamps(n, source) {
    if (state.phase !== 'read' || state.finished || state.transitioning || !state.current) return;
    n = Math.min(Math.max(1, n | 0), 5 - state.stamps);
    if (n <= 0) return;
    state.stamps += n;
    state.totalPass += n;
    if (source !== 'manual') state.totalAttempts += n;
    updateStamps(true);
    updateProgress();
    flashCard('ok');
    playDing(state.stamps >= 5 ? 'complete' : 'pass');
    vibrate(25);
    if (state.stamps >= 5) {
      state.transitioning = true;
      // 5/5 통과 순간의 토큰 수를 컷으로 찍는다 — 마이크를 끄지 않고 다음 단어로 넘어간다
      if (rec.counter) rec.counter.completeWord();
      var isLast = state.index >= state.session.words.length - 1;
      if (isLast) stopTimer(); // 마지막 단어 5회 통과하는 순간 타이머 정지
      setCoach('5회 통과! 다음 단어로 넘어갑니다.', 'ok', '🎉');
      setTimeout(function () {
        state.transitioning = false;
        if (isLast) finishSession();
        else { state.index++; loadCurrentWord(); }
      }, 680);
    } else {
      setCoach('통과! ' + state.stamps + '/5 — 계속 읽어요.', 'ok', '✅');
    }
  }

  function onCorrect(source) { addStamps(1, source); }

  function onWrong(source) {
    state.totalWrong++;
    state.wordWrong++;
    flashCard('bad');
    vibrate([18, 40, 18]);
    updateWrongCaption();
    if (state.wordWrong >= 3 && state.wordWrong % 3 === 0) {
      setCoach('3번 놓쳤어요. 정확한 발음을 들려줄게요. 잘 듣고 다시 읽어 보세요.', 'tts', '🔊');
      speakWord(true);
      debug.events.push({ t: Date.now(), e: 'auto-tts', word: state.current.word, wordWrong: state.wordWrong });
    } else {
      setCoach('조금 달라요. 다시 한 번 천천히 읽어 보세요. (오발음 ' + state.wordWrong + '회)', 'bad', '✗');
    }
  }

  function flashCard(kind) {
    var card = $('#wordCard');
    card.classList.remove('flash-ok', 'flash-bad');
    // reflow로 애니메이션 재시작
    void card.offsetWidth;
    card.classList.add(kind === 'ok' ? 'flash-ok' : 'flash-bad');
    setTimeout(function () { card.classList.remove('flash-ok', 'flash-bad'); }, 480);
  }

  function updateStamps(justAdded) {
    $$('#stamps .stamp').forEach(function (el, i) {
      var n = i + 1;
      el.classList.toggle('filled', n <= state.stamps);
      el.classList.remove('just');
      if (justAdded && n === state.stamps) {
        el.classList.add('just');
        setTimeout(function () { el.classList.remove('just'); }, 650);
      }
    });
    $('#stampCaption').textContent = state.stamps + ' / 5 회 통과';
    updateProgress();
  }

  function updateWrongCaption() {
    var el = $('#wrongCaption');
    var n = state.wordWrong;
    el.classList.remove('warn', 'over');
    if (n === 0) { el.textContent = '오발음 0 / 3'; return; }
    if (n < 3) { el.textContent = '오발음 ' + n + ' / 3'; el.classList.add('warn'); return; }
    el.textContent = '오발음 ' + n + '회 · 발음 듣기'; el.classList.add('over');
  }

  function setCoach(text, cls, ico) {
    var el = $('#coach');
    el.className = 'coach' + (cls ? ' ' + cls : '');
    $('#coachIco').textContent = ico || '🎤';
    $('#coachText').textContent = text;
  }

  function updateProgress() {
    if (!state.session) return;
    var total = state.session.words.length;
    var frac = total ? Math.min(1, (state.index + state.stamps / 5) / total) : 0;
    $('#progressBar').style.width = (frac * 100).toFixed(2) + '%';
    $('#wordProgress').textContent = (state.index + 1) + ' / ' + total;
  }

  /* 다음 단어로 넘기기 (작은 보조 버튼) — 마지막 단어는 5회 통과로 마무리 */
  function onNextWordClick() {
    if (state.phase !== 'read' || state.finished || state.transitioning || !state.session) return;
    if (state.index >= state.session.words.length - 1) {
      showToast('마지막 단어예요. 5회 통과하면 완료돼요.');
      return;
    }
    if (rec.counter) rec.counter.completeWord();   // 건너뛴 단어의 잔여 발화가 다음 단어에 섞이지 않게 컷
    state.index++;
    loadCurrentWord();
    debug.events.push({ t: Date.now(), e: 'word:skip', index: state.index });
  }

  function dayIndexInSession(word) {
    // 세션 안에서 같은 DAY 중 몇 번째 단어인지
    var c = 0;
    for (var i = 0; i <= state.index && i < state.session.words.length; i++) {
      if (state.session.words[i].day === word.day) c++;
    }
    return c;
  }

  function loadCurrentWord() {
    var w = state.session.words[state.index];
    state.current = w;
    state.stamps = 0;
    state.wordWrong = 0;
    state.transitioning = false;
    // 마이크를 끄지 않고 다음 단어로 전환 — 이 단어의 목표만 바꿔 끼운다
    var ctr = ensureCounter();
    if (ctr) ctr.beginWord(w.word, state.settings.judgment);
    var dc = $('#dayChip'); if (dc) dc.textContent = 'DAY ' + w.day;
    $('#wordMeta').textContent = 'DAY ' + w.day + ' · ' + dayIndexInSession(w) + '번째 단어';

    var wt = $('#wordText');
    wt.textContent = w.word;
    wt.classList.remove('len-m', 'len-l');
    if (w.word.length > 16) wt.classList.add('len-l');
    else if (w.word.length > 9) wt.classList.add('len-m');
    wt.style.animation = 'none';
    void wt.offsetWidth;
    wt.style.animation = '';

    var mt = $('#meaningText');
    if (w.meaning) {
      mt.textContent = w.meaning;
      mt.classList.remove('no-meaning');
    } else {
      mt.textContent = '뜻 정보 없음 (단어만 모드)';
      mt.classList.add('no-meaning');
    }
    mt.classList.toggle('is-hidden', !!state.settings.hideMeaning);

    $$('#stamps .stamp').forEach(function (el) { el.classList.remove('filled', 'just'); });
    $('#stampCaption').textContent = '0 / 5 회 통과';
    updateWrongCaption();
    showHeard('', 'empty');
    setSpeaking(false);
    setCoach('단어를 보고 영어로 따라 읽어 보세요.', '', '🎤');
    updateProgress();
    if (state.settings.manual) {
      setCoach('수동 테스트 모드 — 아래 ‘테스트 통과’로 1회씩 세어 보세요.', 'info', '🧪');
    }
    debug.events.push({ t: Date.now(), e: 'word', index: state.index, word: w.word, day: w.day });
  }

  /* ============================================================
     TTS · 효과음 · 진동
     ============================================================ */
  function loadVoices() { /* getVoices()는 필요할 때마다 읽는다 */ }

  function pickVoice() {
    if (!('speechSynthesis' in window)) return null;
    var voices = [];
    try { voices = window.speechSynthesis.getVoices() || []; } catch (e) { voices = []; }
    if (!voices.length) return null;
    var enUS = voices.filter(function (v) { return /^en[-_]US/i.test(v.lang || ''); });
    var pref = ['Samantha', 'Google US English', 'Microsoft Aria Online (Natural) - English (United States)',
      'Microsoft Jenny Online (Natural) - English (United States)', 'Microsoft Guy Online (Natural) - English (United States)',
      'Alex', 'Ava', 'Allison', 'Susan', 'Aaron', 'Daniel'];
    for (var i = 0; i < pref.length; i++) {
      var hit = enUS.find(function (v) { return v.name === pref[i] || v.name.indexOf(pref[i]) === 0; });
      if (hit) return hit;
    }
    if (enUS.length) return enUS[0];
    var en = voices.filter(function (v) { return /^en/i.test(v.lang || ''); });
    return en.length ? en[0] : null;
  }

  function setSpeaking(on) {
    var ind = $('#speakingIndicator');
    var btn = $('#btnListen');
    if (ind) ind.hidden = !on;
    if (btn) btn.classList.toggle('speaking', !!on);
  }

  function speakWord(auto) {
    if (!state.current) return;
    speakText(state.current.word, !!auto);
  }

  function speakText(text, auto) {
    debug.tts.count++;
    debug.tts.last = { word: text, auto: !!auto, at: Date.now() };
    if (!('speechSynthesis' in window) || typeof window.SpeechSynthesisUtterance !== 'function') {
      setSpeaking(false);
      if (auto) showToast('이 브라우저는 발음 듣기를 지원하지 않아요');
      return;
    }
    var mySeq = null;
    try {
      window.speechSynthesis.cancel();
      // TTS 재생 중에는 마이크를 끄지 않고(DAY 내내 켜 둔 상태) 인식 결과만 무시한다
      mySeq = beginTtsGuard();
      var u = new window.SpeechSynthesisUtterance(text);
      u.lang = 'en-US';
      u.rate = Number(state.settings.ttsRate) || 0.85;
      u.pitch = 1;
      u.volume = 1;
      var v = pickVoice();
      if (v) u.voice = v;
      var done = false;
      function finish() {
        if (done) return;
        done = true;
        if (mySeq === rec.ttsSeq) setSpeaking(false);
        endTtsGuard(mySeq);
      }
      u.onstart = function () { setSpeaking(true); };
      u.onend = finish;
      u.onerror = finish;
      window.speechSynthesis.speak(u);
      setSpeaking(true);
      // 일부 브라우저(무음 · 자동재생 제한)에서는 onend가 오지 않으므로 안전 타이머
      var expected = Math.max(1500, text.length * 110 + 900);
      setTimeout(finish, expected);
    } catch (e) {
      if (mySeq != null) endTtsGuard(mySeq);
      setSpeaking(false);
    }
  }

  /* TTS 재생 중 자기 목소리 무시 게이트 (마이크는 계속 켜 둠) */
  function beginTtsGuard() {
    rec.ttsSeq = (rec.ttsSeq || 0) + 1;
    rec.speaking = true;
    rec.ignoreUntil = 0;
    return rec.ttsSeq;
  }
  function endTtsGuard(seq) {
    if (seq !== rec.ttsSeq) return;   // 뒤이은 TTS가 이미 시작됐으면 건드리지 않음
    rec.speaking = false;
    rec.ignoreUntil = Date.now() + 350;   // 인식 서버에서 늦게 도착하는 TTS 소리 잔여분 무시
  }

  var audioCtx = null;
  function ensureAudio() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended' && audioCtx.resume) audioCtx.resume();
      return audioCtx;
    } catch (e) { return null; }
  }
  function tone(ctx, freq, at, dur, vol) {
    var osc = ctx.createOscillator();
    var g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, at);
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(vol || 0.07, at + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    osc.connect(g); g.connect(ctx.destination);
    osc.start(at); osc.stop(at + dur + 0.03);
  }
  function playDing(kind) {
    if (!state.settings.sound) return;
    var ctx = ensureAudio();
    if (!ctx) return;
    var now = ctx.currentTime + 0.01;
    if (kind === 'complete') {
      [523.25, 659.25, 783.99, 1046.5].forEach(function (f, i) { tone(ctx, f, now + i * 0.08, 0.2, 0.06); });
    } else {
      tone(ctx, 880, now, 0.1, 0.055);
      tone(ctx, 1318.5, now + 0.07, 0.14, 0.05);
    }
  }
  function vibrate(pattern) {
    if (!state.settings.vibrate) return;
    try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (e) { /* noop */ }
  }

  /* ============================================================
     세션 시작 · 타이머 · 완료
     ============================================================ */
  function startTimer() {
    stopTimer();
    state.startedAt = Date.now();
    state.elapsedMs = 0;
    $('#timer').textContent = '00:00';
    state.timerId = setInterval(function () {
      state.elapsedMs = Date.now() - state.startedAt;
      $('#timer').textContent = E.formatDuration(state.elapsedMs);
    }, 250);
  }
  function stopTimer() {
    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
      if (state.startedAt) state.elapsedMs = Date.now() - state.startedAt;
    }
  }

  function readStudentFields() {
    state.name = ($('#nameInput').value || '').trim().slice(0, 20);
    state.school = ($('#schoolInput').value || '').trim().slice(0, 20);
    state.grade = ($('#gradeInput').value || '').trim().slice(0, 10);
    state.teacher = ($('#teacherInput').value || '').trim().slice(0, 16);
  }

  function onStartClick() {
    readStudentFields();
    if (!state.name) {
      showToast('학생 이름을 입력해 주세요');
      $('#nameInput').focus();
      return;
    }
    var book = currentBook();
    if (!book) { showToast('단어장을 선택해 주세요'); return; }
    state.book = book;

    var cached = state.dataCache[book.id];
    if (cached) { runStart(cached); return; }

    var btn = $('#btnStart');
    btn.disabled = true;
    var span = btn.querySelector('span');
    var old = span.textContent;
    span.textContent = '단어 불러오는 중…';
    getBookData(book.id).then(function (data) {
      btn.disabled = false; span.textContent = old;
      runStart(data);
    }).catch(function (err) {
      btn.disabled = false; span.textContent = old;
      showToast(errorMessage(err), 3600);
      $('#bookHint').textContent = errorMessage(err);
      $('#bookHint').classList.add('err');
    });
  }

  function runStart(data) {
    var mk = state.makeupRun;
    var session = E.buildSessionWords(data.words, mk ? mk.startDay : state.startDay, state.dayCount, state.demo, state.demoCount);
    if (!session.words.length) { showToast('이 범위에 단어가 없어요'); return; }
    session.isMakeup = !!mk;
    session.targetDate = mk ? mk.date : '';
    state.session = session;
    state.book = state.books.find(function (b) { return b.id === state.book.id; }) || state.book;
    state.bookData = data;
    state.index = 0; state.stamps = 0; state.wordWrong = 0;
    state.totalWrong = 0; state.totalPass = 0; state.totalAttempts = 0;
    state.finished = false; state.transitioning = false; state.lastRecord = null;
    debug.attempts = []; debug.events = [];
    // 연속 인식 카운터 새 세션으로 초기화 (마이크는 DAY가 끝날 때까지 계속 켜 둔다)
    ensureCounter().reset();
    rec.speaking = false; rec.ignoreUntil = 0; rec.ttsSeq = (rec.ttsSeq || 0) + 1;
    saveLast();

    // 사용자 클릭(제스처) 안에서 바로 마이크 시작 (iOS Safari 대응)
    ensureAudio();
    setScreen('read');
    syncManualUI();
    loadCurrentWord();
    startTimer();
    if (state.settings.manual) {
      stopMic();
      setMicUI('off', '수동 테스트 모드');
      showMicHelp(false);
    } else {
      showMicHelp(false);
      startMic();
    }
    debug.events.push({ t: Date.now(), e: 'session:start', words: session.words.length, range: session.rangeLabel });
  }

  function buildNote(rec) {
    var parts = [];
    if (rec.isMakeup) parts.push('어제(' + rec.dateShort + ') 보충');
    if (rec.manual) parts.push('수동 테스트 모드');
    if (rec.demo) parts.push('시범 ' + (rec.wordCount || 3) + '단어');
    if (rec.judgment === 'strict') parts.push('판정: 엄격');
    if (state.book && state.book.hasMeaning === false) parts.push('뜻 없음(단어만)');
    return parts.join(' · ');
  }

  function buildRecord(d) {
    var book = state.book;
    var session = state.session;
    var duration = E.formatDuration(state.elapsedMs);
    var isMakeup = !!session.isMakeup;
    var recDate = (isMakeup && parseISODate(session.targetDate)) ? parseISODate(session.targetDate) : d;
    var r = {
      id: 'r' + d.getTime(),
      createdAt: d.toISOString(),
      date: E.dateISO(recDate),
      dateShort: E.dateShort(recDate),
      isMakeup: isMakeup,
      targetDate: session.targetDate || '',
      name: state.name,
      school: state.school,
      grade: state.grade,
      teacher: state.teacher,
      book: book.book,
      version: book.version,
      bookId: book.id,
      range: session.rangeLabel,
      startDay: session.startDay,
      endDay: session.endDay,
      days: session.requestedDays,
      demo: !!session.demo,
      duration: duration,
      elapsedMs: state.elapsedMs,
      wordCount: session.words.length,
      stampsTotal: state.totalPass,
      totalWrong: state.totalWrong,
      attempts: state.totalAttempts,
      judgment: state.settings.judgment,
      manual: !!state.settings.manual,
      callScore: '',
      status: '음독완료',
      retries: 0,
      sent: false,
      sentAt: null,
      sendError: null,
      line: E.resultLine(recDate, session.rangeLabel, state.elapsedMs)
    };
    r.note = buildNote(r);
    r.baseNote = r.note;
    return r;
  }

  function finishSession() {
    if (state.finished) return;
    state.finished = true;
    stopTimer();
    stopMic();
    setSpeaking(false);
    var d = new Date();
    state.finishedAt = d;
    var record = buildRecord(d);
    state.lastRecord = record;
    initCallForRecord(record);
    upsertRecord(record);
    if (record.isMakeup) {
      state.makeupDoneToday = true;
      state.makeupRun = null;
      lsSet(LS.makeup, { savedOn: E.dateISO(d), targetDate: record.targetDate });
      renderMakeupUI();
    }
    setScreen('done');
    renderDone(record);
    updateCallEntryUI();
    if (webhookUrl()) sendRecord(record);
    debug.events.push({ t: Date.now(), e: 'session:done', duration: record.duration, line: record.line });
  }

  /* ============================================================
     완료 화면 · 기록 · 시트 전송
     ============================================================ */
  function renderDone(record) {
    $('#doneHead').textContent = record.isMakeup ? '어제 분량 보충 완료!' : '오늘 음독 완료!';
    $('#doneNameLine').textContent = record.name + ' · ' + record.book + ' · ' + record.version +
      (record.isMakeup ? (' · 어제(' + record.dateShort + ') 보충') : '') +
      (record.demo ? ' · 시범 ' + record.wordCount + '단어' : '');
    $('#resultLine').textContent = record.line;
    $('#statWords').textContent = record.wordCount.toLocaleString();
    $('#statStamps').textContent = record.stampsTotal.toLocaleString();
    $('#statWrong').textContent = record.totalWrong.toLocaleString();
    var avg = record.wordCount ? (record.elapsedMs / 1000 / record.wordCount) : 0;
    $('#statAvg').textContent = record.wordCount ? (avg >= 100 ? Math.round(avg) + '초' : avg.toFixed(1) + '초') : '—';
    renderSaveCard(record);
  }

  function renderSaveCard(record) {
    var card = $('#saveCard');
    var ico = $('#saveIco'), title = $('#saveTitle'), desc = $('#saveDesc'), resend = $('#btnResend');
    if (!card) return;
    card.classList.remove('sent', 'fail');
    resend.hidden = true;
    if (!webhookUrl()) {
      // 학생 화면에서는 연동·설정 안내를 숨김 (기기에만 저장)
      card.hidden = true;
      ico.textContent = '💾';
      title.textContent = '이 기기에 저장했어요';
      desc.textContent = '이 기기에만 기록됩니다.';
      return;
    }
    card.hidden = false;
    if (record.sending) {
      ico.textContent = '…';
      title.textContent = '선생님께 보내는 중…';
      desc.textContent = '';
      return;
    }
    if (record.sent) {
      card.classList.add('sent');
      ico.textContent = '✓';
      title.textContent = '선생님께 보냈어요';
      desc.textContent = (record.sentAt ? new Date(record.sentAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');
      return;
    }
    card.classList.add('fail');
    ico.textContent = '!';
    title.textContent = '기록을 보내지 못했어요';
    desc.textContent = '인터넷을 확인하고 다시 눌러 주세요.';
    resend.hidden = false;
  }

  function payloadFromRecord(r) {
    return {
      date: r.date,
      isMakeup: !!r.isMakeup,
      targetDate: r.targetDate || '',
      name: r.name,
      school: r.school || '',
      grade: r.grade || '',
      teacher: r.teacher || '',
      book: r.book,
      version: r.version,
      range: r.range,
      duration: r.duration,
      callScore: r.callScore == null ? '' : r.callScore,
      status: r.status,
      retries: r.retries,
      note: r.note || '',
      // 확인 콜 상세 (있을 때만)
      callAttempt: r.callAttempt == null ? '' : r.callAttempt,
      callTarget: r.callTarget == null ? '' : r.callTarget,
      callDuration: r.callDuration || '',
      // 확장 필드
      bookId: r.bookId,
      startDay: r.startDay,
      endDay: r.endDay,
      demo: r.demo,
      wordCount: r.wordCount,
      stamps: r.stampsTotal,
      manual: r.manual,
      judgment: r.judgment,
      line: r.line,
      appVersion: CFG.APP_VERSION || '',
      ts: new Date().toISOString()
    };
  }

  function sendRecord(record) {
    var url = webhookUrl();
    if (!url) { renderSaveCard(record); return Promise.resolve(false); }
    if (record.sending) return Promise.resolve(false);
    record.sending = true;
    record.sendError = null;
    renderSaveCard(record);
    return fetchWithTimeout(url, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payloadFromRecord(record))
    }, 12000).then(function (res) {
      return res.text().then(function (txt) {
        var data = null;
        try { data = JSON.parse(txt); } catch (e) { data = null; }
        record.sending = false;
        if (res.ok && (!data || data.ok !== false)) {
          record.sent = true;
          record.sentAt = new Date().toISOString();
          record.row = data && data.row;
        } else {
          record.sent = false;
          record.sendError = (data && data.error) || ('HTTP ' + res.status);
        }
        upsertRecord(record);
        if (state.lastRecord && state.lastRecord.id === record.id) renderSaveCard(record);
        if (call.screen) renderCallSaveCard(record);
        renderRecordsList();
        return record.sent;
      });
    }).catch(function (err) {
      record.sending = false;
      record.sent = false;
      record.sendError = (err && err.name === 'AbortError') ? '시간 초과' : (err && err.message) || String(err);
      upsertRecord(record);
      if (state.lastRecord && state.lastRecord.id === record.id) renderSaveCard(record);
      if (call.screen) renderCallSaveCard(record);
      renderRecordsList();
      return false;
    });
  }

  function getRecords() {
    var list = lsGet(LS.records, []);
    return Array.isArray(list) ? list : [];
  }
  function upsertRecord(record) {
    var list = getRecords();
    var copy = Object.assign({}, record);
    delete copy.sending;
    var i = list.findIndex(function (r) { return r.id === record.id; });
    if (i >= 0) list[i] = copy; else list.unshift(copy);
    if (list.length > 60) list = list.slice(0, 60);
    lsSet(LS.records, list);
  }
  function clearRecords() {
    if (!window.confirm('이 기기에 저장된 ECHO 기록을 모두 지울까요? (구글시트 기록은 그대로예요)')) return;
    lsSet(LS.records, []);
    renderRecordsList();
    showToast('이 기기의 기록을 지웠어요');
  }

  function renderRecordsList() {
    var box = $('#recordsList');
    var list = getRecords();
    box.innerHTML = '';
    if (!list.length) {
      var p = document.createElement('p');
      p.className = 'empty';
      p.textContent = '아직 기록이 없어요.';
      box.appendChild(p);
      return;
    }
    list.slice(0, 20).forEach(function (r) {
      var item = document.createElement('div');
      item.className = 'record-item';
      var t = document.createElement('div');
      t.className = 'ri-t';
      var b = document.createElement('b');
      b.textContent = r.line || (r.dateShort + ' ' + r.range + ' ' + r.duration);
      var sm = document.createElement('small');
      var sentTxt = !webhookUrl() ? '로컬만' : (r.sent ? '시트 전송됨' : '시트 미전송');
      sm.textContent = (r.name || '이름 없음') + ' · ' + r.book + ' ' + r.version + ' · ' + sentTxt + (r.manual ? ' · 수동' : '');
      t.appendChild(b); t.appendChild(sm);
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mini-btn';
      btn.textContent = '복사';
      btn.addEventListener('click', function () { copyText(b.textContent, btn, '복사됨'); });
      item.appendChild(t); item.appendChild(btn);
      box.appendChild(item);
    });
  }

  /* ---------- 복사 ---------- */
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }

  function copyText(text, btn, doneLabel) {
    function done() {
      showToast('복사했어요: ' + text);
      if (btn) {
        var span = btn.querySelector('span');
        var old = span ? span.textContent : null;
        btn.classList.add('copied');
        if (span) span.textContent = doneLabel || '복사됨';
        setTimeout(function () {
          btn.classList.remove('copied');
          if (span && old != null) span.textContent = old;
        }, 1600);
      }
    }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done, function () { if (fallbackCopy(text)) done(); else showToast('복사에 실패했어요 — 길게 눌러 복사해 주세요'); });
    } else if (fallbackCopy(text)) {
      done();
    } else {
      showToast('복사에 실패했어요 — 길게 눌러 복사해 주세요');
    }
  }

  /* ============================================================
     인앱 확인 콜 (④ 확인 콜) — 전화번호 없이 앱 안에서
     2분 · 랜덤 5개 통과 · 실패 시 2분 대기 최대 5회
     ============================================================ */
  var CALL_CFG = {
    durationMs: (Number(CFG.CALL_DURATION_SEC) || 120) * 1000,
    waitMs: (Number(CFG.CALL_WAIT_SEC) || 120) * 1000,
    maxAttempts: Number(CFG.CALL_MAX_ATTEMPTS) || 5,
    targetPass: Number(CFG.CALL_TARGET) || 5
  };

  var call = {
    active: false,      // 시도 진행 중(타이머 가동)
    screen: false,      // 확인 콜 화면 표시 중
    subphase: 'idle',   // idle | asking | listening | feedback | result
    date: '',
    name: '',
    bookId: null,
    range: '',
    attempt: 1,
    targetCount: 5,
    pool: [],
    queue: [],
    current: null,
    passedCount: 0,
    wrongCount: 0,
    attempts: 0,
    passed: [],
    startedAt: 0,
    deadlineAt: 0,
    waitUntil: 0,
    result: null,       // null | '재도전' | '불통과' | '통과'
    callScore: 0,
    callDuration: '',
    meta: null,
    lastCard: '',
    fbTimer: null,
    qTimer: null,
    isMakeup: false,
    targetDate: ''
  };
  state.call = call;

  var callRec = { rec: null, wanted: false, active: false, restartTimer: null, errors: 0 };
  var callClockId = null;

  function callToday() { return E.dateISO(new Date()); }
  function callTargetFor(pool) { return Math.min(CALL_CFG.targetPass, pool ? pool.length : 0); }
  function formatCountdown(ms) {
    var sec = Math.max(0, Math.ceil((ms || 0) / 1000));
    return E.formatDuration(sec * 1000);
  }
  function packWord(w) { return [w.word, w.meaning || '', w.day || 0, w.num || 0]; }
  function unpackWord(a) { return { word: a[0], meaning: a[1], day: a[2], num: a[3] }; }

  function loadSavedCall() {
    var s = lsGet(LS.call, null);
    if (!s || typeof s !== 'object') return null;
    var today = callToday();
    if (s.savedOn ? (s.savedOn !== today) : (s.date !== today)) return null;   // 날짜가 바뀐 어제 대기 상태는 버림
    return s;
  }

  function saveCallState() {
    if (!call.date) return;
    var attemptState = null;
    if (call.active && !call.result && call.deadlineAt) {
      attemptState = {
        startedAt: call.startedAt,
        deadlineAt: call.deadlineAt,
        passCount: call.passedCount,
        wrongCount: call.wrongCount,
        attempts: call.attempts,
        targetCount: call.targetCount,
        queue: call.queue.map(packWord)
      };
    }
    lsSet(LS.call, {
      date: call.date,
      savedOn: callToday(),
      isMakeup: !!call.isMakeup,
      targetDate: call.targetDate || '',
      name: call.name,
      bookId: call.bookId,
      range: call.range,
      attempt: call.attempt,
      targetCount: call.targetCount,
      result: call.result,
      callScore: call.callScore,
      waitUntil: call.waitUntil,
      callDuration: call.callDuration,
      pool: call.pool.slice(0, 500).map(packWord),
      attemptState: attemptState,
      meta: call.meta,
      updatedAt: Date.now()
    });
  }

  function hydrateCallFromSaved(s) {
    call.date = s.date || '';
    call.isMakeup = !!s.isMakeup;
    call.targetDate = s.targetDate || '';
    call.name = s.name || '';
    call.bookId = s.bookId || null;
    call.range = s.range || '';
    call.attempt = E.clampInt(s.attempt || 1, 1, CALL_CFG.maxAttempts);
    call.targetCount = Number(s.targetCount) || CALL_CFG.targetPass;
    call.result = s.result || null;
    call.callScore = (typeof s.callScore === 'number') ? s.callScore : 0;
    call.waitUntil = Number(s.waitUntil) || 0;
    call.callDuration = s.callDuration || '';
    call.pool = Array.isArray(s.pool) ? s.pool.map(unpackWord) : [];
    call.meta = s.meta || null;
    call.passed = [];
    call.wrongCount = 0; call.attempts = 0; call.passedCount = 0;
    call.queue = []; call.current = null;
    call.startedAt = 0; call.deadlineAt = 0;
    if (s.attemptState && !call.result) {
      var a = s.attemptState;
      call.startedAt = Number(a.startedAt) || 0;
      call.deadlineAt = Number(a.deadlineAt) || 0;
      call.passedCount = Number(a.passCount) || 0;
      call.wrongCount = Number(a.wrongCount) || 0;
      call.attempts = Number(a.attempts) || 0;
      call.targetCount = Number(a.targetCount) || call.targetCount;
      call.queue = Array.isArray(a.queue) ? a.queue.map(unpackWord) : [];
      call.current = call.queue[0] || null;
      call.active = call.deadlineAt > Date.now() && call.passedCount < call.targetCount;
      call.subphase = call.active ? 'asking' : 'result';
    } else {
      call.active = false;
      call.subphase = call.result ? 'result' : 'idle';
    }
  }

  function freshCallForRecord(record) {
    call.active = false; call.screen = false; call.subphase = 'idle'; call.result = null;
    call.date = record.date; call.name = record.name; call.bookId = record.bookId; call.range = record.range;
    call.isMakeup = !!record.isMakeup;
    call.targetDate = record.targetDate || '';
    call.attempt = 1;
    call.pool = (state.session && state.session.words) ? state.session.words.slice() : [];
    call.targetCount = callTargetFor(call.pool);
    call.queue = []; call.current = null;
    call.passedCount = 0; call.wrongCount = 0; call.attempts = 0; call.passed = [];
    call.startedAt = 0; call.deadlineAt = 0; call.waitUntil = 0; call.callScore = 0; call.callDuration = '';
    call.meta = {
      book: record.book, version: record.version, range: record.range, duration: record.duration,
      line: record.line, school: record.school, grade: record.grade, teacher: record.teacher,
      baseNote: record.baseNote || '', bookId: record.bookId,
      isMakeup: !!record.isMakeup, targetDate: record.targetDate || '',
      startDay: record.startDay, endDay: record.endDay, days: record.days, demo: record.demo,
      wordCount: record.wordCount, stampsTotal: record.stampsTotal, totalWrong: record.totalWrong,
      attempts: record.attempts, judgment: record.judgment, manual: record.manual, elapsedMs: record.elapsedMs
    };
  }

  function initCallForRecord(record) {
    var s = loadSavedCall();
    var same = !!(s && s.date === record.date && s.name === record.name &&
      !!s.isMakeup === !!record.isMakeup &&
      (s.bookId || null) === (record.bookId || null) && (s.range || '') === (record.range || ''));
    if (same) {
      hydrateCallFromSaved(s);
      call.pool = (state.session && state.session.words && state.session.words.length) ? state.session.words.slice() : call.pool;
      if (!call.result && call.deadlineAt && call.deadlineAt <= Date.now()) settleExpiredAttemptFromSaved();
      if (call.result) { applyCallToRecord(record); upsertRecord(record); }
      saveCallState();
    } else {
      freshCallForRecord(record);
      saveCallState();
    }
  }

  function settleExpiredAttemptFromSaved() {
    call.active = false;
    call.subphase = 'result';
    call.callDuration = E.formatDuration(Math.max(0, Math.min((call.deadlineAt || Date.now()) - (call.startedAt || 0), CALL_CFG.durationMs)));
    call.callScore = call.passedCount;
    if (call.attempt >= CALL_CFG.maxAttempts) {
      call.result = '불통과';
      call.waitUntil = 0;
    } else {
      call.result = '재도전';
      call.waitUntil = (call.deadlineAt || Date.now()) + CALL_CFG.waitMs;
    }
    debug.events.push({ t: Date.now(), e: 'call:settle-expired', attempt: call.attempt, result: call.result, score: call.callScore });
    publishCallResult();
    saveCallState();
  }

  function restoreCallFromSaved() {
    var s = loadSavedCall();
    if (!s) return;
    if (state.name && s.name && state.name !== s.name) return;   // URL이 다른 학생을 가리키면 무시
    if (!state.name && s.name) {
      state.name = s.name;
      $('#nameInput').value = s.name;
      if (s.meta) {
        if (s.meta.school) { state.school = s.meta.school; $('#schoolInput').value = s.meta.school; }
        if (s.meta.grade) { state.grade = s.meta.grade; $('#gradeInput').value = s.meta.grade; }
        if (s.meta.teacher) { state.teacher = s.meta.teacher; $('#teacherInput').value = s.meta.teacher; }
      }
    }
    hydrateCallFromSaved(s);
    var list = getRecords();
    for (var i = 0; i < list.length; i++) {
      if (list[i].date === call.date && list[i].name === call.name && !!list[i].isMakeup === !!call.isMakeup) { state.lastRecord = list[i]; break; }
    }
    var expired = !call.result && call.deadlineAt && call.deadlineAt <= Date.now();
    if (expired) {
      settleExpiredAttemptFromSaved();
    } else if (call.active) {
      call.subphase = 'asking';
      call.current = call.queue[0] || null;
    }
    if (!state.lastRecord) state.lastRecord = ensureCallRecord();
    updateCallEntryUI();
    debug.events.push({ t: Date.now(), e: 'call:restored', attempt: call.attempt, result: call.result, active: call.active, waitUntil: call.waitUntil });
  }

  function ensureCallRecord() {
    if (state.lastRecord && state.lastRecord.date === call.date && state.lastRecord.name === call.name &&
        !!state.lastRecord.isMakeup === !!call.isMakeup) return state.lastRecord;
    var list = getRecords();
    for (var i = 0; i < list.length; i++) {
      if (list[i].date === call.date && list[i].name === call.name && !!list[i].isMakeup === !!call.isMakeup) { state.lastRecord = list[i]; return list[i]; }
    }
    var m = call.meta || {};
    var d = new Date();
    var recDate = parseISODate(call.date) || d;
    var rec = {
      id: 'c' + d.getTime(), createdAt: d.toISOString(), date: call.date, dateShort: E.dateShort(recDate),
      isMakeup: !!call.isMakeup, targetDate: call.targetDate || '',
      name: call.name, school: m.school || '', grade: m.grade || '', teacher: m.teacher || '',
      book: m.book || '', version: m.version || '', bookId: call.bookId || m.bookId || null,
      range: m.range || call.range || '', startDay: m.startDay || 0, endDay: m.endDay || 0, days: m.days || 0,
      demo: !!m.demo, duration: m.duration || '', elapsedMs: m.elapsedMs || 0,
      wordCount: m.wordCount || (call.pool ? call.pool.length : 0), stampsTotal: m.stampsTotal || 0,
      totalWrong: m.totalWrong || 0, attempts: m.attempts || 0, judgment: m.judgment || state.settings.judgment,
      manual: (m.manual != null) ? !!m.manual : !!state.settings.manual,
      callScore: '', status: '음독완료', retries: 0, sent: false, sentAt: null, sendError: null,
      line: m.line || (call.date + ' ' + (call.range || '')), note: m.baseNote || ''
    };
    rec.baseNote = m.baseNote || '';
    state.lastRecord = rec;
    return rec;
  }

  function buildCallNote(rec) {
    var base = (rec.baseNote != null) ? rec.baseNote : (rec.note || '');
    var parts = [];
    if (base) parts.push(base);
    var t = call.targetCount || CALL_CFG.targetPass;
    if (call.result === '통과') parts.push('확인 콜 ' + call.attempt + '회차 통과 (' + (call.callDuration || '') + ', 시도 ' + call.attempts + '회)');
    else if (call.result === '재도전') parts.push('확인 콜 ' + call.attempt + '회차 시간 초과 · ' + call.callScore + '/' + t + ' 통과');
    else if (call.result === '불통과') parts.push('확인 콜 ' + CALL_CFG.maxAttempts + '회차 불통과 (' + call.callScore + '/' + t + ')');
    return parts.join(' · ');
  }

  function applyCallToRecord(rec) {
    if (!rec || !call.result) return rec;
    rec.callScore = call.callScore;
    rec.status = call.result;                          // 정확히 '통과' | '재도전' | '불통과'
    rec.retries = (call.result === '통과') ? Math.max(0, call.attempt - 1) : call.attempt;
    rec.callAttempt = call.attempt;
    rec.callTarget = call.targetCount;
    rec.callDuration = call.callDuration || '';
    rec.note = buildCallNote(rec);
    return rec;
  }

  function publishCallResult() {
    var rec = ensureCallRecord();
    if (!rec) return Promise.resolve(false);
    applyCallToRecord(rec);
    upsertRecord(rec);
    renderCallSaveCard(rec);
    if (!webhookUrl()) return Promise.resolve(false);
    return sendRecordWhenIdle(rec).then(function (ok) {
      renderCallSaveCard(rec);
      return ok;
    });
  }

  function sendRecordWhenIdle(record) {
    if (!webhookUrl()) return Promise.resolve(false);
    if (!record.sending) return sendRecord(record);
    return new Promise(function (resolve) {
      var tries = 0;
      var t = setInterval(function () {
        tries++;
        if (!record.sending || tries > 200) {
          clearInterval(t);
          if (record.sending) { resolve(false); return; }
          resolve(sendRecord(record));
        }
      }, 80);
    });
  }

  function renderCallSaveCard(rec) {
    var card = $('#callSaveCard');
    if (!card) return;
    var visible = !!(call.screen && call.result);
    card.hidden = !visible;
    if (!visible) return;
    card.classList.remove('sent', 'fail');
    var ico = $('#callSaveIco'), title = $('#callSaveTitle'), desc = $('#callSaveDesc'), resend = $('#btnCallResend');
    resend.hidden = true;
    if (!rec) return;
    if (!webhookUrl()) {
      card.hidden = true;
      ico.textContent = '💾';
      title.textContent = '이 기기에 저장했어요';
      desc.textContent = '이 기기에만 기록됩니다.';
      return;
    }
    card.hidden = false;
    if (rec.sending) {
      ico.textContent = '…';
      title.textContent = '선생님께 보내는 중…';
      desc.textContent = '';
      return;
    }
    if (rec.sent) {
      card.classList.add('sent');
      ico.textContent = '✓';
      title.textContent = '선생님께 보냈어요';
      desc.textContent = (rec.sentAt ? new Date(rec.sentAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');
      return;
    }
    card.classList.add('fail');
    ico.textContent = '!';
    title.textContent = '기록을 보내지 못했어요';
    desc.textContent = '인터넷을 확인하고 다시 눌러 주세요.';
    resend.hidden = false;
  }

  /* ---------- 확인 콜 화면 렌더링 ---------- */
  function setCallCard(which) {
    call.lastCard = which;
    $('#callBody').hidden = which !== 'body';
    $('#callPassCard').hidden = which !== 'pass';
    $('#callWaitCard').hidden = which !== 'wait';
    $('#callFailCard').hidden = which !== 'fail';
    $('#callTimerWrap').hidden = which !== 'body';
    var hasResult = (which === 'pass' || which === 'wait' || which === 'fail');
    $('#callSaveCard').hidden = !(hasResult && call.screen);
    $('#callFooter').hidden = !hasResult;
    syncCallManualUI();
    if (hasResult) renderCallSaveCard(ensureCallRecord());
  }

  function renderCallBadges() {
    $('#callAttemptBadge').textContent = call.attempt + ' / ' + CALL_CFG.maxAttempts + '회';
    var sub = $('#callSubLine');
    if (call.result === '통과') sub.textContent = '확인 콜 통과! 수고했어요';
    else if (call.result === '불통과') sub.textContent = '확인 콜 불통과';
    else if (call.result === '재도전') sub.textContent = '재도전 대기 중';
    else if (call.active) sub.textContent = '뜻을 듣고 영어로 말해요';
    else sub.textContent = '뜻을 듣고 영어로 말해요';
  }

  function renderCallProgress(justAdded) {
    var total = call.targetCount || 0;
    var box = $('#callStamps');
    box.style.gridTemplateColumns = 'repeat(' + Math.max(1, total) + ', 1fr)';
    $$('#callStamps .stamp').forEach(function (el, i) {
      var n = i + 1;
      el.hidden = n > total;
      el.classList.toggle('filled', n <= call.passedCount);
      el.classList.remove('just');
      if (justAdded && n === call.passedCount) {
        el.classList.add('just');
        setTimeout(function () { el.classList.remove('just'); }, 650);
      }
    });
    $('#callProgressText').textContent = call.passedCount + ' / ' + total + ' 통과';
    var wc = $('#callWrongCap');
    wc.textContent = '오답 ' + call.wrongCount;
    wc.classList.toggle('warn', call.wrongCount > 0 && call.wrongCount < 3);
    wc.classList.toggle('over', call.wrongCount >= 3);
    var note = $('#callTargetNote');
    if (total > 0 && total < CALL_CFG.targetPass) {
      note.hidden = false;
      note.textContent = '오늘 범위가 ' + total + '단어라 ' + total + '개 통과로 맞춰 진행해요';
    } else {
      note.hidden = true;
      note.textContent = '';
    }
  }

  function renderCallQuestion() {
    var w = call.current;
    if (!w) return;
    var hasMeaning = !!(w.meaning && String(w.meaning).trim());
    $('#callQMeta').textContent = 'DAY ' + w.day + (hasMeaning ? ' · 뜻을 듣고 영어 단어를 말하세요' : ' · 발음을 듣고 그대로 따라 말해 보세요');
    var mEl = $('#callMeaning');
    if (hasMeaning) {
      mEl.textContent = w.meaning;
      mEl.classList.remove('is-wordonly');
      $('#callMeaningNote').hidden = true;
    } else {
      mEl.textContent = '발음을 듣고 따라 말하세요';
      mEl.classList.add('is-wordonly');
      $('#callMeaningNote').hidden = false;
    }
    $('#btnCallReplayText').textContent = hasMeaning ? '뜻 다시 듣기' : '발음 다시 듣기';
    var ans = $('#callAnswer');
    ans.hidden = true;
    ans.className = 'call-answer';
    $('#callAnswerWord').textContent = w.word;
    $('#callAnswerMean').textContent = hasMeaning ? w.meaning : '';
    showCallHeard('', 'empty');
    $('#callQState').textContent = '문제를 들려주는 중…';
    mEl.style.animation = 'none';
    void mEl.offsetWidth;
    mEl.style.animation = '';
  }

  function revealCallAnswer(kind) {
    var ans = $('#callAnswer');
    var w = call.current;
    ans.hidden = false;
    ans.className = 'call-answer ' + (kind === 'ok' ? 'ok' : 'bad');
    $('#callAnswerWord').textContent = w ? w.word : '';
    $('#callAnswerMean').textContent = (w && w.meaning) ? w.meaning : '';
  }

  function flashCallCard(kind) {
    var card = $('#callQuestion');
    card.classList.remove('flash-ok', 'flash-bad');
    void card.offsetWidth;
    card.classList.add(kind === 'ok' ? 'flash-ok' : 'flash-bad');
    setTimeout(function () { card.classList.remove('flash-ok', 'flash-bad'); }, 480);
  }

  function showCallHeard(text, cls) {
    var el = $('#callHeard');
    el.textContent = text || '들린 말이 여기에 표시됩니다';
    el.classList.remove('is-empty', 'is-live');
    if (!text) el.classList.add('is-empty');
    else if (cls === 'live') el.classList.add('is-live');
  }

  function setCallMicUI(kind, text) {
    var dot = $('#callMicDot'), st = $('#callMicState'), tg = $('#btnCallMicToggle');
    if (!dot) return;
    dot.className = 'mic-dot' + (kind === 'on' ? ' on' : kind === 'err' ? ' err' : '');
    st.textContent = text;
    tg.hidden = !!state.settings.manual;
    if (kind === 'on') tg.textContent = '음성 인식 끄기';
    else if (callRec.wanted) tg.textContent = '음성 인식 끄기';
    else tg.textContent = '음성 인식 켜기';
  }

  function showCallMicHelp(show, reason) {
    var box = $('#callMicHelp');
    box.hidden = !show;
    if (!show) return;
    var title, items;
    if (reason === 'network') {
      title = '음성 인식 서버에 연결되지 않아요.';
      items = [
        '<b>인터넷 연결</b>을 확인해 주세요. (와이파이 · 데이터)',
        '그래도 안 되면 아래 <b>수동 테스트 모드</b>로 흐름을 확인할 수 있어요.'
      ];
    } else if (reason === 'unsupported') {
      title = '이 브라우저는 음성 인식을 지원하지 않아요.';
      items = [
        '<b>iPhone은 Safari</b>, PC·안드로이드는 <b>Chrome</b>으로 열어 주세요.',
        '인앱 브라우저(카톡 · 인스타 등)에서는 마이크가 막혀요.',
        '아래 <b>수동 테스트 모드</b>로 전체 흐름을 바로 확인할 수 있어요.'
      ];
    } else if (reason === 'capture') {
      title = '마이크 장치를 찾지 못했어요.';
      items = [
        '기기의 <b>마이크</b>가 연결돼 있는지, 다른 앱이 쓰고 있지 않은지 확인해 주세요.',
        '<b>iPhone은 Safari</b>로 열어야 음성 인식이 돼요.',
        '아래 <b>수동 테스트 모드</b>로 전체 흐름을 바로 확인할 수 있어요.'
      ];
    } else {
      title = '마이크를 쓸 수 없어요.';
      items = [
        '주소창의 <b>마이크 권한</b>을 ‘허용’으로 바꿔 주세요.',
        '<b>iPhone은 Safari</b>로 열어야 음성 인식이 돼요. (카톡·인스타 인앱 브라우저 X)',
        '지금 바로 흐름을 확인하려면 아래 <b>수동 테스트 모드</b>를 켜세요.'
      ];
    }
    $('#callMicHelpTitle').textContent = title;
    $('#callMicHelpList').innerHTML = items.map(function (t) { return '<li>' + t + '</li>'; }).join('');
  }

  function syncCallManualUI() {
    var manual = !!state.settings.manual;
    $('#callManualPanel').hidden = !manual;
    $('#btnCallSkipWait').hidden = !manual;
    var tg = $('#btnCallMicToggle');
    if (tg) tg.hidden = manual;
    var live = $('#callLiveBox');
    if (live) live.hidden = manual;
  }

  /* ---------- 확인 콜 TTS (한국어 뜻 / 영어 발음) ---------- */
  function pickKoreanVoice() {
    if (!('speechSynthesis' in window)) return null;
    var voices = [];
    try { voices = window.speechSynthesis.getVoices() || []; } catch (e) { voices = []; }
    if (!voices.length) return null;
    var ko = voices.filter(function (v) { return /^ko([-_]|$)/i.test(v.lang || ''); });
    if (!ko.length) return null;
    var pref = ['Google 한국의', 'Yuna', 'Sora', 'Heami', 'Microsoft SunHi', 'Microsoft Heami', 'Microsoft Yuna'];
    for (var i = 0; i < pref.length; i++) {
      var hit = ko.find(function (v) { return v.name === pref[i] || v.name.indexOf(pref[i]) === 0; });
      if (hit) return hit;
    }
    return ko[0];
  }

  function callSpeechText(meaning) {
    return String(meaning || '').replace(/[\[\]()]/g, ' ').replace(/~/g, '').replace(/\s+/g, ' ').trim();
  }

  function cancelCallSpeech() {
    try { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); } catch (e) { /* noop */ }
    var el = document.getElementById('callSpeaking');
    if (el) el.hidden = true;
  }

  function speakCallText(text, lang, onDone, kind) {
    debug.tts.count++;
    debug.tts.calls.push({ text: text, lang: lang, kind: kind || 'call', at: Date.now() });
    debug.tts.last = { word: text, auto: true, lang: lang, at: Date.now() };
    var finished = false, safety = null;
    function finish() {
      if (finished) return;
      finished = true;
      if (safety) clearTimeout(safety);
      var el = document.getElementById('callSpeaking');
      if (el) el.hidden = true;
      if (onDone) onDone();
    }
    if (!('speechSynthesis' in window) || typeof window.SpeechSynthesisUtterance !== 'function') {
      setTimeout(finish, 0);
      return;
    }
    try {
      window.speechSynthesis.cancel();
      var u = new window.SpeechSynthesisUtterance(text);
      u.lang = lang;
      u.rate = (lang.indexOf('ko') === 0) ? 0.95 : (Number(state.settings.ttsRate) || 0.85);
      u.pitch = 1; u.volume = 1;
      var v = (lang.indexOf('ko') === 0) ? pickKoreanVoice() : pickVoice();
      if (v) u.voice = v;
      u.onstart = function () { var el = document.getElementById('callSpeaking'); if (el) el.hidden = false; };
      u.onend = finish;
      u.onerror = finish;
      window.speechSynthesis.speak(u);
      var el2 = document.getElementById('callSpeaking');
      if (el2) el2.hidden = false;
      var per = (lang.indexOf('ko') === 0) ? 150 : 110;
      safety = setTimeout(finish, Math.max(1200, text.length * per + 700));
    } catch (e) {
      setTimeout(finish, 0);
    }
  }

  /* ---------- 확인 콜 음성 인식 (en-US) ---------- */
  function buildCallRecognizer() {
    var r = new SRClass();
    r.lang = 'en-US';
    r.continuous = false;
    r.interimResults = true;
    r.maxAlternatives = 5;
    r.onstart = function () {
      callRec.active = true;
      callRec.errors = 0;
      debug.events.push({ t: Date.now(), e: 'call-rec:start' });
      if (call.screen && call.subphase === 'listening') setCallMicUI('on', '듣는 중… 영어 단어를 말해 보세요');
    };
    r.onresult = function (ev) { handleCallRecognitionResult(ev); };
    r.onerror = function (ev) { handleCallRecognitionError(ev.error, ev.message); };
    r.onend = function () {
      callRec.active = false;
      debug.events.push({ t: Date.now(), e: 'call-rec:end' });
      if (callRec.wanted && call.screen && call.active && call.subphase === 'listening' && !state.settings.manual) {
        clearTimeout(callRec.restartTimer);
        callRec.restartTimer = setTimeout(function () { safeStartCallRecognizer(); }, 160);
      } else if (call.screen) {
        setCallMicUI('off', state.settings.manual ? '수동 테스트 모드' : '음성 인식 꺼짐');
      }
    };
    return r;
  }

  function safeStartCallRecognizer() {
    if (!SRClass || !callRec.wanted || state.settings.manual) return;
    if (!call.screen || !call.active || call.subphase !== 'listening') return;
    if (!callRec.rec) callRec.rec = buildCallRecognizer();
    try {
      callRec.rec.start();
    } catch (err) {
      if (err && err.name === 'InvalidStateError') return;
      handleCallRecognitionError('start-failed', err && err.message);
    }
  }

  function stopCallMic() {
    callRec.wanted = false;
    clearTimeout(callRec.restartTimer);
    if (callRec.rec) {
      try { if (callRec.rec.abort) callRec.rec.abort(); else callRec.rec.stop(); } catch (e) { /* noop */ }
    }
    callRec.active = false;
  }

  function handleCallRecognitionError(error, message) {
    callRec.lastError = error;
    debug.events.push({ t: Date.now(), e: 'call-rec:error:' + error });
    var fatal = ['not-allowed', 'service-not-allowed', 'audio-capture', 'start-failed'];
    if (fatal.indexOf(error) !== -1) {
      callRec.wanted = false;
      clearTimeout(callRec.restartTimer);
      setCallMicUI('err', error === 'audio-capture' ? '마이크 장치를 찾지 못했어요' : '마이크 권한이 막혀 있어요');
      showCallMicHelp(true, error === 'audio-capture' ? 'capture' : 'denied');
      return;
    }
    if (error === 'no-speech') {
      setCallMicUI('wait', '아직 소리가 안 들려요 — 다시 듣는 중…');
      return;
    }
    if (error === 'aborted') return;
    if (error === 'network') {
      callRec.errors = (callRec.errors || 0) + 1;
      if (callRec.errors >= 3) {
        callRec.wanted = false;
        clearTimeout(callRec.restartTimer);
        setCallMicUI('err', '음성 인식 서버 연결 실패');
        showCallMicHelp(true, 'network');
      } else {
        setCallMicUI('wait', '음성 인식 서버에 다시 연결하는 중…');
      }
      return;
    }
    setCallMicUI('err', '음성 인식 오류: ' + (error || 'unknown'));
  }

  function handleCallRecognitionResult(ev) {
    if (state.phase !== 'call' || call.subphase !== 'listening' || call.result || !call.current) return;
    var interim = '';
    var finals = [];
    for (var i = ev.resultIndex; i < ev.results.length; i++) {
      var res = ev.results[i];
      if (res.isFinal) {
        for (var k = 0; k < res.length; k++) {
          var t = (res[k].transcript || '').trim();
          if (t) finals.push(t);
        }
      } else {
        var it = (res[0].transcript || '').trim();
        if (it) interim += it + ' ';
      }
    }
    if (finals.length) {
      evaluateCallAnswer(finals, 'voice');
    } else if (interim.trim()) {
      showCallHeard(interim.trim(), 'live');
    }
  }

  /* ---------- 확인 콜 판정 · 흐름 ---------- */
  function evaluateCallAnswer(alts, source) {
    if (!call.active || call.result || call.subphase !== 'listening' || !call.current) return;
    if (!alts || !alts.length) return;
    call.attempts++;
    var target = call.current.word;
    var mode = state.settings.judgment;
    var matched = null;
    for (var i = 0; i < alts.length; i++) {
      if (E.isMatch(target, alts[i], mode)) { matched = alts[i]; break; }
    }
    showCallHeard(alts[0]);
    debug.callAttempts.push({ t: Date.now(), target: target, alts: alts, matched: matched, source: source, mode: mode });
    if (matched) onCallPass(source);
    else onCallWrong(source, 'wrong');
  }

  function onCallPass(source) {
    if (!call.active || call.result || call.subphase === 'feedback') return;
    clearTimeout(call.fbTimer); clearTimeout(call.qTimer);
    call.subphase = 'feedback';
    stopCallMic();
    cancelCallSpeech();
    call.passedCount++;
    call.passed.push(call.current);
    call.queue.shift();
    var w = call.current;
    vibrate(25);
    playDing(call.passedCount >= call.targetCount ? 'complete' : 'pass');
    revealCallAnswer('ok');
    renderCallProgress(true);
    $('#callQState').textContent = '통과!';
    setCallMicUI('off', '통과! 다음 문제로 넘어가요');
    flashCallCard('ok');
    debug.events.push({ t: Date.now(), e: 'call:pass', word: w.word, passCount: call.passedCount, source: source });
    saveCallState();
    if (call.passedCount >= call.targetCount) {
      finishCallPass();
      call.fbTimer = setTimeout(function () { if (call.screen) showCallResultCard(); }, 800);
    } else {
      call.fbTimer = setTimeout(function () {
        if (!call.screen || !call.active || call.result) return;
        askCallQuestion();
      }, 800);
    }
  }

  function onCallWrong(source, kind) {
    if (!call.active || call.result || call.subphase === 'feedback') return;
    clearTimeout(call.fbTimer); clearTimeout(call.qTimer);
    call.subphase = 'feedback';
    stopCallMic();
    cancelCallSpeech();
    call.wrongCount++;
    vibrate([18, 40, 18]);
    revealCallAnswer('bad');
    renderCallProgress();
    $('#callQState').textContent = (kind === 'skip') ? '건너뜀' : '조금 달라요';
    setCallMicUI('off', (kind === 'skip') ? '건너뛰고 다음 문제로' : '정답을 확인하고 다음 문제로');
    flashCallCard('bad');
    if (call.current) speakCallText(call.current.word, 'en-US', null, 'call-answer');
    debug.events.push({ t: Date.now(), e: 'call:wrong', word: call.current ? call.current.word : '', kind: kind, source: source, wrongCount: call.wrongCount });
    if (call.queue.length > 1) call.queue.push(call.queue.shift());   // 틀린 문제는 맨 뒤로 순환
    saveCallState();
    call.fbTimer = setTimeout(function () {
      if (!call.screen || !call.active || call.result) return;
      askCallQuestion();
    }, 1700);
  }

  function finishCallPass() {
    if (call.result) return;
    clearTimeout(call.fbTimer); clearTimeout(call.qTimer);
    stopCallMic();
    cancelCallSpeech();
    call.active = false;
    call.subphase = 'result';
    call.result = '통과';
    call.callScore = call.passedCount;
    call.callDuration = E.formatDuration(Math.max(0, Math.min(Date.now() - call.startedAt, CALL_CFG.durationMs)));
    call.waitUntil = 0;
    debug.events.push({ t: Date.now(), e: 'call:pass-complete', attempt: call.attempt, score: call.callScore, duration: call.callDuration, tries: call.attempts });
    publishCallResult();
    saveCallState();
    updateCallEntryUI();
    syncWakeLock();   // 확인 콜 종료 → 화면 잠금 해제
  }

  function onCallTimeout(manualFlag) {
    if (!call.active || call.result) return;
    clearTimeout(call.fbTimer); clearTimeout(call.qTimer);
    stopCallMic();
    cancelCallSpeech();
    call.active = false;
    call.subphase = 'result';
    call.callDuration = E.formatDuration(Math.max(0, Math.min(Date.now() - call.startedAt, CALL_CFG.durationMs)));
    call.callScore = call.passedCount;
    if (call.attempt >= CALL_CFG.maxAttempts) {
      call.result = '불통과';
      call.waitUntil = 0;
    } else {
      call.result = '재도전';
      call.waitUntil = Date.now() + CALL_CFG.waitMs;
    }
    debug.events.push({ t: Date.now(), e: 'call:timeout', attempt: call.attempt, result: call.result, score: call.callScore, manual: !!manualFlag });
    publishCallResult();
    saveCallState();
    if (call.screen) showCallResultCard();
    updateCallEntryUI();
    syncWakeLock();   // 확인 콜 시도 종료 → 화면 잠금 해제
  }

  function onCallSkipClick() {
    if (!call.screen || !call.active || call.result) return;
    if (call.subphase === 'feedback') return;
    call.attempts++;
    showCallHeard('(건너뛰기)', 'live');
    onCallWrong('skip', 'skip');
  }

  function replayCallQuestion() {
    if (!call.screen || !call.active || call.result) return;
    if (call.subphase === 'feedback') return;
    clearTimeout(call.qTimer);
    stopCallMic();
    call.subphase = 'asking';
    $('#callQState').textContent = '문제를 들려주는 중…';
    setCallMicUI('wait', '문제를 들려주는 중…');
    var w = call.current;
    if (!w) return;
    var hasMeaning = !!(w.meaning && String(w.meaning).trim());
    speakCallText(hasMeaning ? callSpeechText(w.meaning) : w.word,
      hasMeaning ? 'ko-KR' : 'en-US',
      function () {
        if (!call.screen || !call.active || call.result || call.subphase !== 'asking') return;
        beginCallListening();
      },
      hasMeaning ? 'call-meaning-replay' : 'call-word-replay');
  }

  /* ---------- 확인 콜 진행 ---------- */
  function askCallQuestion() {
    if (!call.screen || !call.active || call.result) return;
    call.current = call.queue[0] || null;
    if (!call.current) return;
    clearTimeout(call.qTimer); clearTimeout(call.fbTimer);
    call.subphase = 'asking';
    renderCallQuestion();
    renderCallProgress();
    stopCallMic();
    setCallMicUI('wait', '문제를 들려주는 중…');
    $('#callQState').textContent = '문제를 들려주는 중…';
    var w = call.current;
    var hasMeaning = !!(w.meaning && String(w.meaning).trim());
    var text = hasMeaning ? callSpeechText(w.meaning) : w.word;
    var lang = hasMeaning ? 'ko-KR' : 'en-US';
    speakCallText(text, lang, function () {
      if (!call.screen || !call.active || call.result || call.subphase !== 'asking') return;
      beginCallListening();
    }, hasMeaning ? 'call-meaning' : 'call-word');
    saveCallState();
    debug.events.push({ t: Date.now(), e: 'call:question', word: w.word, attempt: call.attempt });
  }

  function beginCallListening() {
    if (!call.screen || !call.active || call.result) return;
    call.subphase = 'listening';
    $('#callQState').textContent = state.settings.manual ? '수동 테스트' : '듣는 중…';
    if (state.settings.manual) {
      setCallMicUI('off', '수동 테스트 모드 — 아래 버튼으로 판정');
      return;
    }
    if (!SRClass) {
      setCallMicUI('err', '음성 인식을 지원하지 않는 브라우저');
      showCallMicHelp(true, 'unsupported');
      return;
    }
    callRec.wanted = true;
    callRec.errors = 0;
    clearTimeout(callRec.restartTimer);
    setCallMicUI('wait', '마이크를 준비하는 중…');
    safeStartCallRecognizer();
  }

  function callBeginAttempt(isResume) {
    if (!call.pool || !call.pool.length) { showToast('출제할 단어가 없어요'); return; }
    call.active = true;
    call.subphase = 'asking';
    call.result = null;
    if (!isResume) {
      call.targetCount = callTargetFor(call.pool);
      call.queue = E.pickRandom(call.pool, call.targetCount);
      call.passedCount = 0; call.wrongCount = 0; call.attempts = 0; call.passed = [];
      call.startedAt = Date.now();
      call.deadlineAt = call.startedAt + CALL_CFG.durationMs;
      call.waitUntil = 0;
      call.callDuration = '';
    }
    call.current = call.queue[0] || null;
    if (!call.current) { call.active = false; call.result = '불통과'; saveCallState(); syncWakeLock(); return; }
    setCallCard('body');
    renderCallBadges();
    renderCallProgress();
    updateCallTimerUI(call.deadlineAt - Date.now());
    saveCallState();
    debug.events.push({ t: Date.now(), e: 'call:attempt-start', attempt: call.attempt, target: call.targetCount, resume: !!isResume });
    syncWakeLock();   // 확인 콜 진행 중 → 화면 잠금 유지
    askCallQuestion();
  }

  function onCallRetryClick() {
    if (call.result !== '재도전') return;
    if (call.waitUntil && call.waitUntil > Date.now()) return;
    call.attempt += 1;
    call.result = null;
    call.waitUntil = 0;
    call.callScore = 0;
    call.queue = [];
    call.current = null;
    callBeginAttempt(false);
  }

  function skipCallWait() {
    if (call.result !== '재도전' || !state.settings.manual) return;
    call.waitUntil = 0;
    saveCallState();
    updateWaitCardUI(0);
    updateCallEntryUI();
    showToast('대기 시간을 건너뛰었어요 (테스트)');
  }

  function updateCallTimerUI(remain) {
    remain = Math.max(0, remain);
    $('#callTimer').textContent = formatCountdown(remain);
    var wrap = $('#callTimerWrap');
    wrap.classList.toggle('warn', remain <= 20000 && remain > 10000);
    wrap.classList.toggle('danger', remain <= 10000);
    var total = CALL_CFG.durationMs || 1;
    var pct = Math.max(0, Math.min(100, (remain / total) * 100));
    $('#callTimerBar').style.width = pct.toFixed(1) + '%';
  }

  function updateWaitCardUI(remainMs) {
    var remain = Math.max(0, remainMs);
    $('#callWaitCountdown').textContent = formatCountdown(remain);
    var ready = remain <= 0;
    var btn = $('#btnCallRetry');
    btn.disabled = !ready;
    btn.textContent = '다시 도전하기 (' + (call.attempt + 1) + '/' + CALL_CFG.maxAttempts + '회)';
    $('#callWaitNote').textContent = ready
      ? '대기 시간이 끝났어요. 이제 다시 도전할 수 있어요.'
      : '2분 대기 후 다시 도전할 수 있어요. 이 화면을 새로고침해도 대기 시간은 유지됩니다.';
  }

  function fillCallResultCards() {
    var t = call.targetCount || 0;
    $('#callPassLead').textContent = '확인 콜 ' + call.attempt + '회차 통과 · 맞춘 개수: ' + call.callScore + ' / ' + t;
    $('#callPassScore').textContent = call.callScore + ' / ' + t;
    $('#callPassTime').textContent = call.callDuration || E.formatDuration(Math.max(0, Math.min(Date.now() - call.startedAt, CALL_CFG.durationMs)));
    $('#callPassTries').textContent = call.attempts + '회';
    $('#callWaitLead').textContent = '2분 안에 ' + t + '개를 모두 통과하지 못했어요. (' + call.callScore + ' / ' + t + ') · ' + call.attempt + '회차';
    updateWaitCardUI(call.waitUntil - Date.now());
    $('#callFailLead').textContent = CALL_CFG.maxAttempts + '회차 확인 콜에서 시간 안에 통과하지 못했어요. (' + call.callScore + ' / ' + t + ' 통과)';
    $('#callFailScore').textContent = call.callScore + ' / ' + t;
    $('#callFailAttempt').textContent = call.attempt + '회차';
    $('#callFailTries').textContent = call.attempts + '회';
  }

  function showCallResultCard() {
    renderCallBadges();
    fillCallResultCards();
    if (call.result === '통과') setCallCard('pass');
    else if (call.result === '재도전') setCallCard('wait');
    else if (call.result === '불통과') setCallCard('fail');
    updateCallEntryUI();
  }

  function openCallScreen() {
    if (!call.date) return;
    if (!call.pool.length && state.session && state.session.words) {
      call.pool = state.session.words.slice();
      if (!call.targetCount || call.targetCount > call.pool.length) call.targetCount = callTargetFor(call.pool);
    }
    call.screen = true;
    state.callReturn = (state.phase === 'done' || state.phase === 'setup') ? state.phase : (state.callReturn || 'setup');
    document.body.classList.add('in-call');
    setScreen('call');
    $('#btnCallClose').textContent = (state.callReturn === 'done') ? '완료 화면으로' : '설정 화면으로';
    renderCallBadges();
    renderCallProgress();
    if (call.result) {
      showCallResultCard();
    } else if (call.active) {
      setCallCard('body');
      updateCallTimerUI(call.deadlineAt - Date.now());
      call.subphase = 'asking';
      askCallQuestion();
    } else {
      callBeginAttempt(false);
    }
    updateCallEntryUI();
    debug.events.push({ t: Date.now(), e: 'call:open', attempt: call.attempt, result: call.result, active: call.active });
  }

  function leaveCallScreen() {
    if (!call.screen) return;
    if (call.active && !call.result) {
      if (!window.confirm('확인 콜 화면을 나갈까요? 남은 시간은 계속 흘러요. (진행 상태는 이 기기에 저장됩니다)')) return;
    }
    clearTimeout(call.qTimer); clearTimeout(call.fbTimer);
    stopCallMic();
    cancelCallSpeech();
    call.screen = false;
    document.body.classList.remove('in-call');
    var back = (state.callReturn === 'done') ? 'done' : 'setup';
    setScreen(back);
    if (back === 'done' && state.lastRecord) renderDone(state.lastRecord);
    if (back === 'setup') refreshRangeSummary();
    updateCallEntryUI();
  }

  function onStartCallClick() {
    if (call.result === '통과' || call.result === '불통과') return;
    openCallScreen();
  }

  function onCallResumeClick() {
    if (!call.date) return;
    if (state.phase === 'call') return;
    openCallScreen();
  }

  function updateCallEntryUI() {
    var btn = $('#btnStartCall');
    if (btn) {
      var txt, disabled = false, statusLine = '';
      var target = call.targetCount || CALL_CFG.targetPass;
      if (call.result === '통과') {
        txt = '✓ 확인 콜 통과 완료 (' + call.callScore + '/' + target + ')';
        disabled = true;
        statusLine = '오늘 확인 콜을 통과했어요. 수고했어요!';
      } else if (call.result === '불통과') {
        txt = '확인 콜 불통과 — 선생님에게 확인받으세요';
        disabled = true;
        statusLine = CALL_CFG.maxAttempts + '회차 확인 콜에서 시간 안에 통과하지 못했어요.';
      } else if (call.result === '재도전') {
        var w = Math.max(0, call.waitUntil - Date.now());
        if (w > 0) { txt = '⏳ 재도전 대기 중 · ' + formatCountdown(w) + ' 후 가능'; disabled = true; }
        else { txt = '📞 다시 도전하기 (' + (call.attempt + 1) + '/' + CALL_CFG.maxAttempts + '회 · 2분 · ' + target + '개)'; }
        statusLine = call.attempt + '회차 확인 콜: ' + call.callScore + '/' + target + ' 통과 · 재도전 대기 중';
      } else if (call.active) {
        txt = '📞 확인 콜 이어하기 (남은 ' + formatCountdown(call.deadlineAt - Date.now()) + ')';
        statusLine = '확인 콜 진행 중: ' + call.passedCount + '/' + target + ' 통과';
      } else {
        txt = '📞 확인 콜 시작하기 (2분 · ' + target + '개)';
        statusLine = (target < CALL_CFG.targetPass) ? ('오늘 범위가 ' + target + '단어라 ' + target + '개 통과로 진행해요.') : '';
      }
      if (btn.textContent !== txt) btn.textContent = txt;
      btn.disabled = disabled;
      var line = $('#callStatusLine');
      if (line) {
        line.hidden = !statusLine;
        if (line.textContent !== statusLine) line.textContent = statusLine;
      }
    }
    var badge = $('#callResumeBadge');
    if (badge) {
      var ni = $('#nameInput');
      var curName = ni ? (ni.value || '').trim() : (state.name || '');
      var show = !!(call.date && call.date === callToday() && call.name && call.name === curName && (call.result || call.active));
      var title = '', desc = '', action = '';
      if (show) {
        var t2 = call.targetCount || CALL_CFG.targetPass;
        if (call.result === '통과') { title = '오늘 확인 콜 통과 완료'; desc = '맞춘 개수 ' + call.callScore + '/' + t2; action = '결과 보기'; }
        else if (call.result === '불통과') { title = '오늘 확인 콜 불통과'; desc = '선생님에게 확인받아 주세요'; action = '결과 보기'; }
        else if (call.result === '재도전') {
          var w2 = Math.max(0, call.waitUntil - Date.now());
          title = '확인 콜 재도전 대기 중';
          desc = w2 > 0 ? (formatCountdown(w2) + ' 후 다시 도전할 수 있어요 (' + (call.attempt + 1) + '/' + CALL_CFG.maxAttempts + '회)') : ('대기 시간이 끝났어요 — 다시 도전할 수 있어요 (' + (call.attempt + 1) + '/' + CALL_CFG.maxAttempts + '회)');
          action = w2 > 0 ? '확인 콜 화면 열기' : '다시 도전하기';
        } else if (call.active) {
          title = '확인 콜 진행 중';
          desc = '남은 ' + formatCountdown(call.deadlineAt - Date.now()) + ' · ' + call.passedCount + '/' + t2 + ' 통과';
          action = '이어하기';
        }
      }
      badge.hidden = !show;
      if (show) {
        badge.classList.toggle('ok', call.result === '통과');
        if ($('#callResumeTitle').textContent !== title) $('#callResumeTitle').textContent = title;
        if ($('#callResumeDesc').textContent !== desc) $('#callResumeDesc').textContent = desc;
        if ($('#btnCallResume').textContent !== action) $('#btnCallResume').textContent = action;
      }
    }
  }

  function startCallClock() {
    if (callClockId) return;
    callClockId = setInterval(callClockTick, 250);
  }

  function callClockTick() {
    var now = Date.now();
    if (call.active && !call.result) {
      var remain = call.deadlineAt - now;
      if (call.screen) updateCallTimerUI(remain);
      if (remain <= 0) { onCallTimeout(false); return; }
    }
    if (call.result === '재도전' && call.waitUntil) {
      var w = call.waitUntil - now;
      if (call.screen && call.lastCard === 'wait') updateWaitCardUI(w);
    }
    if (state.phase === 'done' || state.phase === 'setup') {
      if (call.result || call.active) updateCallEntryUI();
    }
  }

  /* ============================================================
     랜덤 5단어 미리보기 (확인 콜)
     ============================================================ */
  function openPreview() {
    if (!state.session || !state.session.words.length) return;
    rerollPreview();
    openOverlay('#previewOverlay', '#btnClosePreview');
  }
  function rerollPreview() {
    state.previewWords = E.pickRandom(state.session.words, Math.min(5, state.session.words.length));
    renderPreview();
  }
  function renderPreview() {
    var session = state.session;
    $('#previewRange').textContent = session.rangeLabel + ' · ' + session.words.length.toLocaleString() + '단어 중 무작위 ' +
      state.previewWords.length + '개 (확인 콜 예시 · 실제 문제는 그때 새로 뽑혀요)';
    var ol = $('#previewList');
    ol.innerHTML = '';
    state.previewWords.forEach(function (w, i) {
      var li = document.createElement('li');
      var no = document.createElement('span');
      no.className = 'no'; no.textContent = String(i + 1);
      var t = document.createElement('div');
      t.className = 'pv-t';
      var wd = document.createElement('div');
      wd.className = 'pv-word'; wd.textContent = w.word;
      var mn = document.createElement('div');
      mn.className = 'pv-mean'; mn.textContent = w.meaning || '뜻 정보 없음';
      t.appendChild(wd); t.appendChild(mn);
      var dy = document.createElement('span');
      dy.className = 'pv-day'; dy.textContent = 'DAY ' + w.day;
      var lb = document.createElement('button');
      lb.type = 'button'; lb.className = 'pv-listen'; lb.setAttribute('aria-label', w.word + ' 발음 듣기');
      lb.innerHTML = '<svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true"><path d="M4 9.5v5h3.5l5 4.5V5L7.5 9.5H4Zm12-.6a4.5 4.5 0 0 1 0 6.2m2.5-9a8 8 0 0 1 0 11.8" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      lb.addEventListener('click', function () { speakText(w.word, false); });
      li.appendChild(no); li.appendChild(t); li.appendChild(dy); li.appendChild(lb);
      ol.appendChild(li);
    });
  }

  /* ============================================================
     오버레이 · 시트
     ============================================================ */
  var lastFocus = null;
  function openOverlay(overlaySel, focusSel) {
    lastFocus = document.activeElement;
    var ov = $(overlaySel);
    ov.hidden = false;
    document.body.style.overflow = 'hidden';
    if (focusSel && $(focusSel)) setTimeout(function () { $(focusSel).focus(); }, 30);
  }
  function closeOverlay(overlaySel) {
    var ov = $(overlaySel);
    if (ov.hidden) return;
    ov.hidden = true;
    if ($('#teacherOverlay').hidden && $('#previewOverlay').hidden) document.body.style.overflow = '';
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) { /* noop */ } }
  }

  /* ============================================================
     선생님 패널
     ============================================================ */
  function renderWebhookStatus() {
    var el = $('#webhookStatus');
    var url = webhookUrl();
    if (url) {
      el.className = 't-status ok';
      el.textContent = '구글시트 연동됨 — 완료 기록이 [에코] 기록원본으로 전송돼요.';
      $('#btnPingWebhook').disabled = false;
      $('#btnTestWebhook').disabled = false;
    } else {
      el.className = 't-status warn';
      el.textContent = '연동 전 — 이 기기에만 저장돼요. js/config.js의 SHEETS_WEBHOOK_URL에 Apps Script 주소를 넣으면 자동 전송됩니다.';
      $('#btnPingWebhook').disabled = true;
      $('#btnTestWebhook').disabled = true;
    }
    $('#webhookResult').hidden = true;
    $('#assignNameInput').value = ($('#nameInput').value || '').trim();
    renderRecordsList();
  }

  function fillWebhookResult(text, cls) {
    var el = $('#webhookResult');
    el.hidden = false;
    el.className = 't-result' + (cls ? ' ' + cls : '');
    el.textContent = text;
  }

  function pingWebhook() {
    var url = webhookUrl();
    if (!url) return;
    fillWebhookResult('연결을 확인하는 중…', '');
    var q = url + (url.indexOf('?') >= 0 ? '&' : '?') + 'ping=1';
    fetchWithTimeout(q, { method: 'GET', redirect: 'follow', cache: 'no-store' }, 9000).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (data) {
      if (data && data.ok) {
        fillWebhookResult('연결 성공 ✓\n시트: ' + (data.sheetTitle || 'A-LEVEL ECHO') +
          '\n기록원본 열: ' + (data.recordHeaders || 0) + '개 · 학생배정: ' + (data.assignCount != null ? data.assignCount + '명' : '확인됨') +
          (data.version ? '\nGAS 버전: ' + data.version : ''), 'ok');
      } else {
        fillWebhookResult('응답은 왔지만 ok가 아니에요: ' + JSON.stringify(data).slice(0, 200), 'bad');
      }
    }).catch(function (err) {
      fillWebhookResult('연결 실패: ' + (err && err.name === 'AbortError' ? '시간 초과' : (err && err.message) || err) +
        '\n· 배포 설정이 ‘모든 사용자(Anyone)’인지 확인\n· config.js 주소가 /exec 로 끝나는지 확인', 'bad');
    });
  }

  function testWebhook() {
    var url = webhookUrl();
    if (!url) return;
    if (!window.confirm('[에코] 기록원본에 테스트 행 1개를 추가할까요? (이름: [테스트] 선생님 확인)')) return;
    var d = new Date();
    var payload = {
      date: E.dateISO(d), name: '[테스트] 선생님 확인', school: '', grade: '', teacher: '',
      book: '테스트', version: '-', range: 'DAY 1', duration: '00:07', callScore: '', status: '테스트',
      retries: 0, note: 'A-LEVEL ECHO 웹앱 연결 테스트', ts: d.toISOString()
    };
    fillWebhookResult('테스트 기록을 보내는 중…', '');
    fetchWithTimeout(url, {
      method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload)
    }, 12000).then(function (res) {
      return res.text().then(function (txt) {
        var data = null; try { data = JSON.parse(txt); } catch (e) { data = null; }
        if (res.ok && data && data.ok) fillWebhookResult('테스트 기록 전송 성공 ✓ (' + (data.row ? data.row + '행' : '추가됨') + ')', 'ok');
        else fillWebhookResult('전송 실패: ' + (data && data.error ? data.error : 'HTTP ' + res.status + ' ' + txt.slice(0, 120)), 'bad');
      });
    }).catch(function (err) {
      fillWebhookResult('전송 실패: ' + (err && err.message ? err.message : err), 'bad');
    });
  }

  /* ============================================================
     이벤트 연결
     ============================================================ */
  function toggleMicFromUI() {
    if (state.settings.manual) return;
    if (rec.wanted) {
      stopMic();
      setMicUI('off', '마이크 꺼짐 — 다시 누르면 켜져요');
    } else {
      showMicHelp(false);
      startMic();
    }
  }

  function bindEvents() {
    // 교사용 설정 (접혀 있는 모달)
    $('#btnTeacher').addEventListener('click', function () { openTeacher(); });
    $('#btnCloseTeacher').addEventListener('click', function () { closeOverlay('#teacherOverlay'); });
    $('#btnClosePreview').addEventListener('click', function () { closeOverlay('#previewOverlay'); });

    // 설정 화면
    $('#nameInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); onStartClick(); } });
    $('#bookSelect').addEventListener('change', function () {
      state.book = currentBook();
      populateStartDay();
      updateBookHint();
      refreshRangeSummary();
      syncDemoButton();
    });
    $('#startDaySelect').addEventListener('change', function () {
      state.startDay = E.clampInt($('#startDaySelect').value, 1, state.book.dayCount);
      refreshRangeSummary();
    });
    $('#daysSeg').addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-days]');
      if (!btn) return;
      state.dayCount = Number(btn.getAttribute('data-days'));
      if (state.demo) state.demo = false;
      syncDaysSeg(); syncDemoButton();
      refreshRangeSummary();
    });
    $('#btnDemo').addEventListener('click', function () {
      state.demo = !state.demo;
      if (state.demo && state.dayCount !== 5 && state.dayCount !== 10) state.dayCount = 10;
      syncDemoButton();
      refreshRangeSummary();
    });
    $('#judgmentSeg').addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-judgment]');
      if (!btn) return;
      state.settings.judgment = btn.getAttribute('data-judgment');
      saveSettings(); syncOptionUI();
    });
    $('#optHideMeaning').addEventListener('change', function () { state.settings.hideMeaning = this.checked; saveSettings(); syncOptionUI(); });
    $('#optManual').addEventListener('change', function () { setManual(this.checked); });
    $('#optSound').addEventListener('change', function () { state.settings.sound = this.checked; saveSettings(); });
    $('#optVibrate').addEventListener('change', function () { state.settings.vibrate = this.checked; saveSettings(); });
    $('#ttsRate').addEventListener('input', function () { state.settings.ttsRate = Number(this.value); saveSettings(); syncOptionUI(); });
    $('#btnStart').addEventListener('click', onStartClick);
    $('#nameInput').addEventListener('change', function () {
      var nm = (this.value || '').trim();
      if (nm && webhookUrl()) tryAutoAssign(nm);
    });
    $('#btnMakeup').addEventListener('click', onMakeupClick);
    $('#optUnlock').addEventListener('change', function () { setLocked(!this.checked); });
    $('#optTeacherRange').addEventListener('change', function () { setLocked(!this.checked); });

    // 음독 화면
    $('#btnBackSetup').addEventListener('click', function () {
      if (state.phase === 'read' && !state.finished) {
        if (!window.confirm('음독을 그만두고 범위 설정으로 돌아갈까요? (지금까지의 기록은 저장되지 않아요)')) return;
      }
      leaveReading();
      setScreen('setup');
      refreshRangeSummary();
    });
    $('#btnListen').addEventListener('click', function () { speakWord(false); });
    $('#btnNextWord').addEventListener('click', onNextWordClick);
    $('#btnBigMic').addEventListener('click', toggleMicFromUI);
    $('#btnMicToggle').addEventListener('click', toggleMicFromUI);
    $('#btnEnableManualFromHelp').addEventListener('click', function () {
      setManual(true);
      showMicHelp(false);
    });
    $('#btnManualPass').addEventListener('click', function () {
      if (state.phase !== 'read' || state.finished || state.transitioning) return;
      state.totalAttempts++;
      showHeard(state.current.word + '  (수동 통과)');
      onCorrect('manual');
    });
    $('#btnManualWrong').addEventListener('click', function () {
      if (state.phase !== 'read' || state.finished || state.transitioning) return;
      state.totalAttempts++;
      showHeard('(수동 오답)', 'live');
      onWrong('manual');
    });

    // 완료 화면
    $('#btnCopyResult').addEventListener('click', function () {
      if (!state.lastRecord) return;
      copyText(state.lastRecord.line, this, '복사됨!');
    });
    $('#btnResend').addEventListener('click', function () {
      if (state.lastRecord) sendRecord(state.lastRecord);
    });
    $('#btnPreview5').addEventListener('click', openPreview);
    $('#btnReroll5').addEventListener('click', rerollPreview);
    $('#btnPagePreview').addEventListener('click', function () { window.print(); });

    // 인앱 확인 콜
    $('#btnStartCall').addEventListener('click', onStartCallClick);
    $('#btnCallResume').addEventListener('click', onCallResumeClick);
    $('#btnCallExit').addEventListener('click', leaveCallScreen);
    $('#btnCallClose').addEventListener('click', leaveCallScreen);
    $('#btnCallRetry').addEventListener('click', onCallRetryClick);
    $('#btnCallSkipWait').addEventListener('click', skipCallWait);
    $('#btnCallSkip').addEventListener('click', onCallSkipClick);
    $('#btnCallReplay').addEventListener('click', replayCallQuestion);
    $('#btnCallMicToggle').addEventListener('click', function () {
      if (state.settings.manual) return;
      if (callRec.wanted) {
        stopCallMic();
        setCallMicUI('off', '음성 인식 꺼짐 — 아래 버튼으로 다시 켜요');
      } else if (call.screen && call.active && !call.result && call.subphase === 'listening') {
        showCallMicHelp(false);
        beginCallListening();
      }
    });
    $('#btnCallEnableManual').addEventListener('click', function () {
      setManual(true);
      showCallMicHelp(false);
    });
    $('#btnCallManualPass').addEventListener('click', function () {
      if (state.phase !== 'call' || !call.active || call.result || call.subphase === 'feedback') return;
      call.attempts++;
      showCallHeard((call.current ? call.current.word : '') + '  (수동 정답)');
      onCallPass('manual');
    });
    $('#btnCallManualWrong').addEventListener('click', function () {
      if (state.phase !== 'call' || !call.active || call.result || call.subphase === 'feedback') return;
      call.attempts++;
      showCallHeard('(수동 오답)', 'live');
      onCallWrong('manual', 'wrong');
    });
    $('#btnCallManualEnd').addEventListener('click', function () {
      if (state.phase !== 'call' || !call.active || call.result) return;
      onCallTimeout(true);
    });
    $('#btnCallResend').addEventListener('click', function () {
      if (!state.lastRecord) return;
      sendRecordWhenIdle(state.lastRecord).then(function () { renderCallSaveCard(state.lastRecord); });
    });
    $('#btnAgain').addEventListener('click', function () {
      setScreen('setup');
      refreshRangeSummary();
    });
    $('#btnNewStudent').addEventListener('click', function () {
      $('#nameInput').value = '';
      $('#schoolInput').value = '';
      $('#gradeInput').value = '';
      $('#teacherInput').value = '';
      $('#autofillBadge').hidden = true;
      setScreen('setup');
      refreshRangeSummary();
      setTimeout(function () { $('#nameInput').focus(); }, 60);
    });

    // 선생님 패널
    $('#btnPingWebhook').addEventListener('click', pingWebhook);
    $('#btnTestWebhook').addEventListener('click', testWebhook);
    $('#btnAssignLookup').addEventListener('click', onAssignLookup);
    $('#assignNameInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); onAssignLookup(); } });
    $('#btnClearRecords').addEventListener('click', clearRecords);

    // 오버레이 바깥 클릭 · ESC
    ['#teacherOverlay', '#previewOverlay'].forEach(function (sel) {
      $(sel).addEventListener('click', function (e) {
        if (e.target === this) closeOverlay(sel);
      });
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (!$('#previewOverlay').hidden) closeOverlay('#previewOverlay');
      else if (!$('#teacherOverlay').hidden) closeOverlay('#teacherOverlay');
    });

    // 탭을 떠나면 발음 재생 정지 · 돌아오면 음독/확인 콜 중일 때 화면 잠금 재요청
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (e) { /* noop */ }
        setSpeaking(false);
        if (rec.speaking) { rec.ttsSeq++; rec.speaking = false; rec.ignoreUntil = Date.now() + 350; }
        return;
      }
      syncWakeLock();
      if (rec.wanted && state.phase === 'read' && !state.finished && !state.settings.manual && !rec.active) {
        clearTimeout(rec.restartTimer);
        rec.restartTimer = setTimeout(function () { safeStartRecognizer(); }, 120);
      }
    });
  }

  function setManual(on) {
    state.settings.manual = !!on;
    saveSettings();
    syncOptionUI();
    if (state.phase === 'call') {
      syncCallManualUI();
      if (call.active && !call.result) {
        if (state.settings.manual) {
          stopCallMic();
          showCallMicHelp(false);
          setCallMicUI('off', '수동 테스트 모드 — 아래 버튼으로 판정');
        } else if (call.subphase === 'listening') {
          beginCallListening();
        }
      }
      return;
    }
    if (state.phase === 'read' && !state.finished) {
      if (state.settings.manual) {
        stopMic();
        showMicHelp(false);
        setMicUI('off', '수동 테스트 모드');
        setCoach('수동 테스트 모드 — 아래 ‘테스트 통과’로 1회씩 세어 보세요.', 'info', '🧪');
      } else {
        showHeard('');
        setCoach('단어를 보고 영어로 따라 읽어 보세요.', '', '🎤');
        startMic();
      }
    }
  }

  function leaveReading() {
    stopTimer();
    stopMic();
    releaseWakeLock();
    setSpeaking(false);
    state.finished = false;
    state.transitioning = false;
    state.current = null;
    state.phase = 'setup';
    syncManualUI();
  }

  function openTeacher() {
    renderWebhookStatus();
    applyLockUI();
    openOverlay('#teacherOverlay', '#btnCloseTeacher');
  }

  /* ============================================================
     초기화
     ============================================================ */
  function boot() {
    loadSettings();
    bindEvents();
    syncOptionUI();
    var mkSaved = lsGet(LS.makeup, null);
    if (mkSaved && mkSaved.savedOn === todayISO()) state.makeupDoneToday = true;
    applyLockUI();

    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.getVoices(); window.speechSynthesis.onvoiceschanged = loadVoices; } catch (e) { /* noop */ }
    }

    fetchBooks().then(function (books) {
      state.books = books;
      loadLast();
      populateBookSelect();
      populateStartDay();
      syncDaysSeg();
      syncDemoButton();

      var info = applyUrlParams();
      syncOptionUI();
      syncDaysSeg();
      syncDemoButton();
      applyLockUI();
      refreshRangeSummary();
      renderMakeupUI();
      renderWebhookStatus();
      restoreCallFromSaved();
      startCallClock();

      if (info.assign || (info.name && !info.hasBook)) tryAutoAssign(info.name);
      if (info.autostart) {
        setTimeout(function () {
          if (state.name && state.book) onStartClick();
        }, 220);
      }
      debug.events.push({ t: Date.now(), e: 'boot', books: books.length });
    }).catch(function (err) {
      var msg = errorMessage(err);
      $('#bookHint').textContent = msg;
      $('#bookHint').classList.add('err');
      $('#bookSelect').innerHTML = '<option value="">단어장을 불러오지 못했어요</option>';
      $('#startDaySelect').innerHTML = '<option value="1">DAY 1</option>';
      $('#rsRange').textContent = '데이터 없음';
      $('#rsCount').textContent = '—';
      $('#rsSub').hidden = false;
      $('#rsSub').textContent = msg;
      $('#btnStart').disabled = true;
      showToast('단어 데이터를 불러오지 못했어요', 3600);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

})();
