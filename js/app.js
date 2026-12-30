/* ============================================================
   A-LEVEL ECHO — app.js
   ① 설정 → ② 음독(5회 통과 카운트) → ③ 완료(타이머 · 기록 · 시트 전송)
   ============================================================ */
(function () {
  'use strict';

  var E = window.EchoEngine;
  var CFG = window.ECHO_CONFIG || {};
  var SRClass = window.SpeechRecognition || window.webkitSpeechRecognition || null;

  /* v1.4.0 설정값 */
  var STAGE = Number(CFG.SECURITY_STAGE) || 1;                       // 1 = 전환 중 · 2 = 전용코드 인증 + 비공개 단어 전용
  // 2단계 최종 모드는 웹훅(GAS)이 설정된 교실에서만 강제한다 — 웹훅이 비어 있으면(로컬 저장 전용) 인증할 서버가 없으므로 예전 로컬 모드로 동작한다.
  function stageStrict() { return STAGE >= 2 && !!webhookUrl(); }
  var TEACHER_PIN_HASH = String(CFG.TEACHER_PIN_HASH || '').toLowerCase();
  var TEACHER_PIN_MIN = Number(CFG.TEACHER_PIN_MIN_LEN) || 4;
  var TEACHER_PIN_MAX = Number(CFG.TEACHER_PIN_MAX_LEN) || 6;
  var WEAK_THRESHOLD = Number(CFG.WEAK_THRESHOLD) || 3;
  var WEAK_REVIEW_PASSES = Number(CFG.WEAK_REVIEW_PASSES) || 3;
  var SILENCE_NOTICE_MS = Math.max(1, Number(CFG.SILENCE_NOTICE_SEC) || 30) * 1000;

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  var LS = {
    settings: 'alevel-echo:settings:v1',
    records: 'alevel-echo:records:v1',
    last: 'alevel-echo:last:v1',
    call: 'alevel-echo:call:v1',
    makeup: 'alevel-echo:makeup:v1',
    randomDay: 'alevel-echo:random-day:v1'   // v1.5.1: 랜덤 DAY 테스트 — 최근에 뽑은 DAY 기록(연속 중복 방지)
  };
  /* 현재 탭 세션에만 유지 (탭을 닫으면 자동 잠금/로그아웃) */
  var SS = {
    teacher: 'alevel-echo:teacher-auth:v1',
    student: 'alevel-echo:student-auth:v1'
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
    makeupRun: null,            // 보충 세션: {date, startDay, endDay, rangeText}
    // v1.4.0
    teacherUnlocked: false,     // 교사용 PIN 잠금 해제 (sessionStorage, 탭을 닫으면 자동 잠금)
    studentCode: '',            // 학생 개인 전용코드 (메모리 + sessionStorage)
    auth: { status: 'none', name: '', code: '', token: '', message: '' },  // none | ok | legacy | blocked
    gas: { checked: false, version: '', supportsAuth: false, supportsWords: false, wordsApi: false, codeColumn: null, local: false, error: null },
    silence: { lastAt: 0, thresholdMs: SILENCE_NOTICE_MS, shown: false, count: 0 },
    review: { active: false, words: [], idx: 0 },   // 취약 단어 복습 단계
    passTarget: 5,              // 현재 단어 통과 목표 (본 DAY 5회 · 복습 3회)
    weakWords: [],              // 본 DAY 에서 오발음 WEAK_THRESHOLD 이상 난 단어 목록
    // v1.5.1 🎲 랜덤 DAY 테스트 모드 (config.js RANDOM_DAY_TEST_MODE)
    randomDayTest: { enabled: CFG.RANDOM_DAY_TEST_MODE === true, day: null, prevDay: null, totalDays: null, recent: [], pending: false, rolls: [] }
  };

  /* 테스트·검증용 진단 객체 (화면에는 영향 없음) */
  var debug = {
    tts: { count: 0, last: null, calls: [] },
    attempts: [],
    callAttempts: [],
    events: [],
    wakeLock: { requests: 0, acquires: 0, releases: 0, errors: 0, lastError: null, held: false },
    teacher: { unlocked: false, attempts: 0, lockedUntil: 0, unlockedCount: 0, failCount: 0 },
    silence: { shownCount: 0 },
    callLeaves: []
  };
  window.__echo = { state: state, debug: debug };
  window.__echo.teacher = {
    verify: function (pin) { return verifyTeacherPin(pin); },
    sha256Sync: function (str) { return sha256HexSync(str); },
    tokenExpected: function () { return teacherTokenExpected(); },
    isUnlocked: function () { return isTeacherUnlocked(); },
    isManualActive: function () { return isManualActive(); }
  };
  window.__echo.config = { stage: STAGE, weakThreshold: WEAK_THRESHOLD, weakReviewPasses: WEAK_REVIEW_PASSES, silenceNoticeMs: SILENCE_NOTICE_MS, pinMin: TEACHER_PIN_MIN, pinMax: TEACHER_PIN_MAX, randomDayTestMode: CFG.RANDOM_DAY_TEST_MODE === true };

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
  function ssGet(key, fallback) {
    try { var raw = sessionStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (e) { return fallback; }
  }
  function ssSet(key, value) {
    try { sessionStorage.setItem(key, value); return true; } catch (e) { return false; }
  }
  function ssDel(key) { try { sessionStorage.removeItem(key); } catch (e) { /* noop */ } }

  /* ============================================================
     SHA-256 (교사용 PIN 해시 검증 — 평문은 코드에 두지 않는다)
     ============================================================ */
  var SHA_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  function rotr32_(x, n) { return (x >>> n) | (x << (32 - n)); }
  function sha256HexSync(str) {
    var s = String(str), bytes = [], i, c;
    for (i = 0; i < s.length; i++) {
      c = s.charCodeAt(i);
      if (c < 0x80) bytes.push(c);
      else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        var c2 = s.charCodeAt(++i), cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
        bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      } else bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    var bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    var hi = Math.floor(bitLen / 0x100000000), lo = bitLen >>> 0;
    bytes.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255, (lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var w = new Array(64), off, j, a, b, cc, d, e, f, g, hh, s0, s1, S0, S1, ch, maj, t1, t2;
    for (off = 0; off < bytes.length; off += 64) {
      for (j = 0; j < 16; j++) w[j] = (bytes[off + j * 4] << 24) | (bytes[off + j * 4 + 1] << 16) | (bytes[off + j * 4 + 2] << 8) | bytes[off + j * 4 + 3];
      for (j = 16; j < 64; j++) {
        s0 = rotr32_(w[j - 15], 7) ^ rotr32_(w[j - 15], 18) ^ (w[j - 15] >>> 3);
        s1 = rotr32_(w[j - 2], 17) ^ rotr32_(w[j - 2], 19) ^ (w[j - 2] >>> 10);
        w[j] = (w[j - 16] + s0 + w[j - 7] + s1) | 0;
      }
      a = H[0]; b = H[1]; cc = H[2]; d = H[3]; e = H[4]; f = H[5]; g = H[6]; hh = H[7];
      for (j = 0; j < 64; j++) {
        S1 = rotr32_(e, 6) ^ rotr32_(e, 11) ^ rotr32_(e, 25);
        ch = (e & f) ^ (~e & g);
        t1 = (hh + S1 + ch + SHA_K[j] + w[j]) | 0;
        S0 = rotr32_(a, 2) ^ rotr32_(a, 13) ^ rotr32_(a, 22);
        maj = (a & b) ^ (a & cc) ^ (b & cc);
        t2 = (S0 + maj) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0; d = cc; cc = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + cc) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + hh) | 0;
    }
    return H.map(function (x) { return ('00000000' + (x >>> 0).toString(16)).slice(-8); }).join('');
  }
  function sha256Hex(str) {
    try {
      if (window.crypto && window.crypto.subtle && typeof window.TextEncoder === 'function') {
        return window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(str))).then(function (buf) {
          return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
        }).catch(function () { return sha256HexSync(str); });
      }
    } catch (e) { /* noop */ }
    return Promise.resolve(sha256HexSync(str));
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
    // v1.4.0 : 예전에 저장된 manual:true 가 남아 있어도 교사 PIN 세션이 없으면 강제로 끈다
    if (state.settings.manual && !isTeacherUnlocked()) {
      state.settings.manual = false;
      lsSet(LS.settings, state.settings);
      debug.events.push({ t: Date.now(), e: 'manual:reset-on-load' });
    }
  }
  function saveSettings() { lsSet(LS.settings, state.settings); }
  function saveLast() {
    lsSet(LS.last, { bookId: state.book ? state.book.id : null, startDay: state.startDay, dayCount: state.dayCount });
  }
  function loadLast() {
    var last = lsGet(LS.last, null);
    if (!last) return;
    if (last.dayCount === 1 || last.dayCount === 5 || last.dayCount === 10) state.dayCount = last.dayCount;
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
     v1.4.0 ① 보안 2단계 — 개인 전용코드 로그인 · 퇴원 즉시 차단 · 비공개 단어 API
     - GAS ?ping=1 의 version 이 1.4.0 이상일 때만 action=auth / action=words 를 호출한다.
       (구버전 GAS에 action 요청을 보내면 기록으로 오인 저장될 수 있으므로 반드시 버전 확인 후에만)
     - SECURITY_STAGE 2 : 인증 통과자만 · 공개 data/*.json 사용 안 함 (GAS action=books/words 전용)
     - SECURITY_STAGE 1 : GAS가 아직 구버전이면 예전 방식 그대로 동작 (무중단 전환)
     ============================================================ */
  function versionAtLeast(v, min) {
    var a = String(v || '').split('.').map(function (x) { return parseInt(x, 10) || 0; });
    var b = String(min || '').split('.').map(function (x) { return parseInt(x, 10) || 0; });
    for (var i = 0; i < Math.max(a.length, b.length); i++) {
      var x = a[i] || 0, y = b[i] || 0;
      if (x !== y) return x > y;
    }
    return true;
  }
  function gasPost(body) {
    return fetchWithTimeout(webhookUrl(), {
      method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body)
    }, 12000).then(function (res) {
      return res.text().then(function (txt) {
        var data = null;
        try { data = JSON.parse(txt); } catch (e) { data = null; }
        return data || { ok: false, error: 'HTTP ' + res.status };
      });
    });
  }
  function gasPing() {
    state.gas.local = !webhookUrl();
    if (!webhookUrl()) return Promise.resolve({ ok: false, local: true });
    var url = webhookUrl();
    var q = url + (url.indexOf('?') >= 0 ? '&' : '?') + 'ping=1';
    return fetchWithTimeout(q, { method: 'GET', redirect: 'follow', cache: 'no-store' }, 9000).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (d) {
      state.gas.version = (d && d.version) ? String(d.version) : '';
      state.gas.supportsAuth = versionAtLeast(state.gas.version, '1.4.0');
      state.gas.supportsWords = state.gas.supportsAuth;
      state.gas.wordsApi = !!(d && d.wordsApi);
      state.gas.codeColumn = (d && d.codeColumn != null) ? !!d.codeColumn : null;
      return d;
    }).catch(function (err) {
      state.gas.error = (err && err.message) || String(err);
      state.gas.supportsAuth = false;
      state.gas.supportsWords = false;
      return null;
    });
  }
  function authRequired() {
    if (!webhookUrl()) return false;
    return STAGE >= 2 || !!state.gas.supportsAuth;
  }
  function needsCodeInput() {
    return !!webhookUrl() && (state.gas.supportsAuth || STAGE >= 2);
  }
  function syncCodeField() {
    var f = $('#codeField');
    if (f) f.hidden = !needsCodeInput();
    var hint = $('#codeHint');
    if (hint) {
      hint.textContent = '선생님께 받은 내 전용 숫자 코드를 입력해 주세요.';
    }
  }
  function hideAuthBlocked() {
    var el = $('#authBlocked');
    if (el) { el.hidden = true; el.textContent = ''; }
  }
  function showAuthBlocked(message) {
    var el = $('#authBlocked');
    if (el) { el.hidden = false; el.textContent = message || '현재 이용할 수 없는 계정이에요. 담당 선생님께 문의해 주세요.'; }
    debug.events.push({ t: Date.now(), e: 'auth:blocked-ui' });
  }
  function getStudentSession() {
    try {
      var s = JSON.parse(sessionStorage.getItem(SS.student) || 'null');
      return (s && typeof s === 'object' && s.name && s.code) ? s : null;
    } catch (e) { return null; }
  }
  function saveStudentSession() {
    try {
      sessionStorage.setItem(SS.student, JSON.stringify({ name: state.auth.name, code: state.auth.code, token: state.auth.token || '' }));
    } catch (e) { /* noop */ }
  }
  function clearStudentSession() {
    ssDel(SS.student);
    state.studentCode = '';
  }
  function restoreStudentSession() {
    state.auth = { status: 'none', name: '', code: '', token: '', message: '' };
    var s = getStudentSession();
    if (!s) return;
    state.auth = { status: 'ok', name: s.name, code: s.code, token: s.token || '', message: '' };
    state.studentCode = s.code;
    state.name = s.name;
    var ni = $('#nameInput'); if (ni && !ni.value) ni.value = s.name;
    var ci = $('#codeInput'); if (ci) ci.value = s.code;
  }
  var WITHDRAWN_MSG = '현재 이용할 수 없는 계정이에요. 담당 선생님께 문의해 주세요.';

  /** 이름 + 개인 전용코드 인증 (GAS action=auth). 결과 {ok, mode, reason, message} */
  function doStudentAuth(name, code) {
    name = String(name || '').trim();
    code = String(code || '').replace(/\D/g, '');
    if (!webhookUrl()) { state.auth = { status: 'legacy', name: name, code: '', token: '', message: '' }; return Promise.resolve({ ok: true, mode: 'local' }); }
    if (!state.gas.supportsAuth) {
      if (STAGE >= 2) return Promise.resolve({ ok: false, reason: 'no_server', message: '선생님께서 보안 업데이트를 준비 중이에요. 잠시 후 다시 열어 주세요.' });
      state.auth = { status: 'legacy', name: name, code: '', token: '', message: '' };
      return Promise.resolve({ ok: true, mode: 'legacy' });
    }
    return gasPost({ action: 'auth', name: name, code: code, appVersion: CFG.APP_VERSION || '' }).then(function (res) {
      if (!res || res.action !== 'auth') {
        // 예상 밖 응답 — 2단계에서는 절대 통과시키지 않는다
        if (STAGE >= 2) return { ok: false, reason: 'no_server', message: '선생님께서 보안 업데이트를 준비 중이에요. 잠시 후 다시 열어 주세요.' };
        state.auth = { status: 'legacy', name: name, code: '', token: '', message: '' };
        return { ok: true, mode: 'legacy' };
      }
      if (res.ok && res.auth) {
        state.auth = { status: 'ok', name: name, code: code, token: res.token || '', message: '' };
        state.studentCode = code;
        saveStudentSession();
        // 인증 전 공개 경로로 받아 둔 단어 캐시는 버린다 — 인증 후에는 비공개 API(action=words)로만 받는다
        state.dataCache = {};
        if (res.assignment) applyAssignment(res.assignment);
        debug.events.push({ t: Date.now(), e: 'auth:ok', name: name, matches: res.matches || 1 });
        return { ok: true, mode: 'code', matches: res.matches || 1 };
      }
      var reason = res.reason || 'invalid';
      if (reason === 'withdrawn') {
        state.auth = { status: 'blocked', name: name, code: '', token: '', message: res.message || WITHDRAWN_MSG };
        clearStudentSession();
        debug.events.push({ t: Date.now(), e: 'auth:withdrawn', name: name });
        return { ok: false, reason: 'withdrawn', message: state.auth.message };
      }
      if ((reason === 'no_code' || reason === 'not_found') && STAGE < 2) {
        // 1단계 전환 중: 전용코드가 아직 없는 학생(또는 구 데이터)만 예전 방식으로 허용
        state.auth = { status: 'legacy', name: name, code: '', token: '', message: res.message || '' };
        debug.events.push({ t: Date.now(), e: 'auth:legacy:' + reason, name: name });
        return { ok: true, mode: 'legacy', reason: reason, notice: res.message || '' };
      }
      state.auth = { status: 'none', name: name, code: '', token: '', message: '' };
      clearStudentSession();
      debug.events.push({ t: Date.now(), e: 'auth:fail:' + reason, name: name });
      return { ok: false, reason: reason, message: res.message || '이름 또는 개인 전용코드가 맞지 않아요.' };
    }).catch(function (err) {
      var em = (err && err.message) || String(err);
      debug.events.push({ t: Date.now(), e: 'auth:error', message: em });
      return { ok: false, reason: 'network', message: '연결에 실패했어요. 인터넷을 확인하고 다시 시도해 주세요. (' + em + ')' };
    });
  }

  /** 시작 전 인증 확인 — 통과하면 {ok:true} */
  function ensureStudentAuth() {
    readStudentFields();
    var codeInput = $('#codeInput');
    var code = codeInput ? String(codeInput.value || '').replace(/\D/g, '') : '';
    if (codeInput) codeInput.value = code;
    state.studentCode = code;
    if (!authRequired()) {
      if (!state.auth || state.auth.status !== 'legacy' || state.auth.name !== state.name) {
        state.auth = { status: 'legacy', name: state.name, code: '', token: '', message: '' };
      }
      return Promise.resolve({ ok: true, mode: 'legacy' });
    }
    if (state.auth.status === 'ok' && state.auth.name === state.name && state.auth.code === code) {
      return Promise.resolve({ ok: true, mode: 'code' });
    }
    if (code.length < 4 || code.length > 6 || !/^\d+$/.test(code)) {
      return Promise.resolve({ ok: false, reason: 'empty_code', message: '개인 전용코드(숫자 4~6자리)를 입력해 주세요.' });
    }
    return doStudentAuth(state.name, code).then(function (r) {
      if (r.ok && r.mode === 'legacy' && webhookUrl()) {
        if (r.notice) showToast(r.notice, 3600);
        // 구버전 GAS(1단계): 예전처럼 이름으로 배정 조회
        return lookupAssignment(state.name).then(function (d) {
          if (d && d.ok && d.found && d.assignment) applyAssignment(d.assignment);
          return r;
        }).catch(function () { return r; });
      }
      return r;
    });
  }

  /* ============================================================
     교재 목록 · 데이터 로딩
     ============================================================ */
  function fetchBooksPublic() {
    return fetch(new URL('data/books.json', location.href).href, { cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (list) {
      if (!Array.isArray(list) || !list.length) throw new Error('교재 목록이 비어 있음');
      return list;
    });
  }
  function fetchBooksApi() {
    return gasPost({ action: 'books', name: (state.auth && state.auth.name) || '', code: (state.auth && state.auth.code) || '' }).then(function (res) {
      if (!res || !res.ok || !Array.isArray(res.books) || !res.books.length) {
        throw new Error((res && res.message) || '교재 목록을 불러오지 못했어요.');
      }
      return res.books;
    });
  }
  function fetchBooks() {
    var apiReady = !!(webhookUrl() && state.gas.supportsAuth);
    if (stageStrict()) {
      if (!apiReady) return Promise.reject(new Error('선생님께서 보안 업데이트를 준비 중이에요. 잠시 후 다시 열어 주세요.'));
      return fetchBooksApi();
    }
    if (apiReady && state.auth.status === 'ok' && state.auth.code) {
      return fetchBooksApi().catch(function () { return fetchBooksPublic(); });
    }
    return fetchBooksPublic().catch(function (err) {
      if (apiReady) return fetchBooksApi();
      throw err;
    });
  }

  function fetchBookPublic(bookId) {
    var meta = state.books.find(function (b) { return b.id === bookId; });
    if (!meta || !meta.file) return Promise.reject(new Error('교재를 찾을 수 없음: ' + bookId));
    return fetch(new URL(meta.file, location.href).href).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (data) {
      data.id = data.id || bookId;
      data.source = 'public';
      state.dataCache[bookId] = data;
      return data;
    });
  }

  function getBookData(bookId) {
    var auth = state.auth || {};
    var canUseApi = !!(webhookUrl() && state.gas.supportsWords && auth.status === 'ok' && auth.code);
    var cached = state.dataCache[bookId];
    // 인증 후에는 공개 경로로 받아 둔 캐시(source: public)를 쓰지 않는다
    if (cached && !(canUseApi && cached.source === 'public')) return Promise.resolve(cached);
    if (canUseApi) {
      return gasPost({ action: 'words', name: auth.name, code: auth.code, bookId: bookId }).then(function (res) {
        if (res && res.ok && res.action === 'words' && Array.isArray(res.words)) {
          var data = { id: bookId, words: res.words, source: 'api' };
          state.dataCache[bookId] = data;
          debug.events.push({ t: Date.now(), e: 'words:api', bookId: bookId, count: res.words.length });
          return data;
        }
        if (res && res.reason === 'withdrawn') {
          state.auth.status = 'blocked';
          state.auth.message = res.message || WITHDRAWN_MSG;
          clearStudentSession();
          showAuthBlocked(state.auth.message);
          debug.events.push({ t: Date.now(), e: 'words:withdrawn' });
          var werr = new Error(state.auth.message); werr.authBlocked = true; throw werr;
        }
        if (stageStrict()) throw new Error((res && res.message) || '단어를 불러올 수 없어요. 담당 선생님께 말씀해 주세요.');
        return fetchBookPublic(bookId);
      }).catch(function (err) {
        if (err && err.authBlocked) throw err;
        if (stageStrict()) throw err;
        return fetchBookPublic(bookId);
      });
    }
    if (stageStrict()) return Promise.reject(new Error('개인 전용코드로 로그인하면 단어를 불러올 수 있어요.'));
    return fetchBookPublic(bookId);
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
  // 인증(전용코드)이 필요한 교실에서는 로그인 전에 공개 단어 파일을 미리 받지 않는다 (1단계 예외: legacy 입장 학생만 허용)
  function canLoadWordsNow() {
    if (stageStrict()) return state.auth.status === 'ok';
    if (webhookUrl() && state.gas.supportsAuth) return state.auth.status === 'ok' || state.auth.status === 'legacy';
    return true;
  }
  var summaryToken = 0;
  function refreshRangeSummary() {
    var book = state.book || currentBook();
    if (!book) return;
    if (!canLoadWordsNow()) {
      var r1 = $('#rsRange'), r2 = $('#rsCount');
      if (r1) r1.textContent = '—';
      if (r2) r2.textContent = needsCodeInput() ? '전용코드 로그인 후' : '로그인 후';
      renderLockedSummary(null);
      return;
    }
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
      // v1.5.2: 랜덤 DAY 테스트 기간에는 '이번 주 미완료 N회 · 주말 등원 대상' 도 숨긴다
      //   (시트 진도 기준 수치라 랜덤 DAY 와 같이 보이면 혼란 · 값은 그대로 보존, 스위치 false 면 즉시 복귀)
      if (hasInfo && !randomDayTestOn()) {
        parts.push('이번 주 미완료 ' + (state.weekMissed || 0) + '회');
        if (state.weekendRequired) parts.push('주말 등원 대상');
      }
      st.hidden = parts.length === 0;
      st.textContent = parts.join(' · ');
      st.classList.toggle('warn', !!state.weekendRequired);
    }
    // v1.5.1: 랜덤 DAY 테스트 모드 표시 (배정을 받아 랜덤 DAY가 잡힌 경우에만 · 작은 배지)
    var rt = $('#assignRandomTag');
    if (rt) rt.hidden = !(randomDayTestOn() && state.assignment && state.randomDayTest && state.randomDayTest.day);
  }

  function renderMakeupUI() {
    var card = $('#makeupCard'), cap = $('#makeupCap'), btn = $('#btnMakeup'), desc = $('#makeupDesc');
    if (!card) return;
    // v1.5.2: 랜덤 DAY 테스트 기간(RANDOM_DAY_TEST_MODE: true)에는 '어제 보충' 카드·안내를 숨긴다.
    //   · 서버에서 받은 makeupAllowed / missedList / weekMissed 값은 지우지 않는다 — 렌더링만 막는다.
    //   · 스위치를 false 로 바꾸면 아래 조건이 그대로 풀려 카드·버튼·안내가 100% 되살아난다.
    var hideByTest = randomDayTestOn();
    var mk = state.makeupAllowed;
    var show = !!(mk && !state.makeupDoneToday && !hideByTest);
    card.hidden = !show;
    if (show) {
      btn.textContent = '밀린 범위 보충하기 (어제 ' + mk.rangeText + ')';
      desc.textContent = '어제 못 읽은 ' + mk.rangeText + ' · 오늘 범위와 함께 2배로 읽어요';
    }
    var older = (state.olderMissed || []).length;
    if (cap) {
      cap.hidden = hideByTest || older === 0;
      if (!hideByTest && older > 0) cap.textContent = '이틀 전 이전 밀린 분량은 보충할 수 없어요.';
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
    if (randomDayTestOn()) return;   // v1.5.2: 테스트 기간에는 보충 진입 차단 (카드·버튼도 숨김)
    readStudentFields();
    if (!state.name) {
      showToast('학생 이름을 입력해 주세요');
      $('#nameInput').focus();
      return;
    }
    var mk = state.makeupAllowed;
    if (!mk || state.makeupDoneToday) return;
    if (authRequired()) {
      ensureStudentAuth().then(function (r) {
        if (!r.ok) { showAuthBlocked(r.message || '이름 또는 개인 전용코드가 맞지 않아요.'); return; }
        startMakeupNow();
      });
      return;
    }
    startMakeupNow();
  }
  function startMakeupNow() {
    if (randomDayTestOn()) return;   // v1.5.2: 테스트 기간에는 보충 세션 진입 차단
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
      if (err && err.authBlocked) return;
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
    var man = $('#optManual'); if (man) man.checked = isManualActive();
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
    var manual = isManualActive();
    var panel = $('#manualPanel'); if (panel) panel.hidden = !(manual && state.phase === 'read');
    var live = $('#liveBox'); if (live) live.hidden = manual && state.phase === 'read';
    var micRow = $('#micRow'); if (micRow) micRow.hidden = manual && state.phase === 'read';
  }

  /* ============================================================
     🔐 교사용 PIN 잠금 (수동 테스트 모드는 선생님 PIN 세션에서만)
     - 평문 PIN은 코드에 없다. config.js 의 SHA-256 해시로만 검증.
     - 인증 세션은 sessionStorage (현재 탭에만) — 탭을 닫으면 자동 잠금.
     ============================================================ */
  function teacherTokenExpected() {
    return TEACHER_PIN_HASH ? ('echo-teacher-v1:' + TEACHER_PIN_HASH.slice(0, 24)) : '';
  }
  function isTeacherUnlocked() {
    if (!TEACHER_PIN_HASH) return false;
    try { return sessionStorage.getItem(SS.teacher) === teacherTokenExpected(); } catch (e) { return false; }
  }
  function isManualActive() {
    return !!(state.settings.manual && isTeacherUnlocked());
  }
  function showPinResult(text, cls) {
    var el = $('#teacherPinResult');
    if (!el) return;
    if (!text) { el.hidden = true; el.textContent = ''; return; }
    el.hidden = false;
    el.className = 't-result' + (cls ? ' ' + cls : '');
    el.textContent = text;
  }
  function updateTeacherLockUI() {
    var unlocked = isTeacherUnlocked();
    state.teacherUnlocked = unlocked;
    debug.teacher.unlocked = unlocked;
    var row = $('#teacherPinRow'); if (row) row.hidden = unlocked;
    var row2 = $('#teacherUnlockedRow'); if (row2) row2.hidden = !unlocked;
    var blk = $('#teacherManualBlock'); if (blk) blk.hidden = !unlocked;
    var hint = $('#teacherLockHint');
    if (hint) {
      hint.innerHTML = unlocked
        ? '잠금 해제됨 — 아래 <b>수동 테스트 모드</b>를 켤 수 있어요. (이 탭에서만 유지 · 탭을 닫으면 자동 잠금)'
        : '수동 테스트 모드는 <b>선생님 PIN</b>을 입력해야 열려요. (탭을 닫으면 자동으로 다시 잠깁니다)';
    }
    var man = $('#optManual'); if (man) man.checked = isManualActive();
  }
  function verifyTeacherPin(pin) {
    pin = String(pin || '').replace(/\D/g, '');
    if (pin.length < TEACHER_PIN_MIN || pin.length > TEACHER_PIN_MAX) return Promise.resolve(false);
    var local = function () { return sha256Hex(pin).then(function (h) { return !!TEACHER_PIN_HASH && h === TEACHER_PIN_HASH; }); };
    // (향후) GAS verifyTeacherPin 주소가 설정되면 서버 검증을 먼저 시도 — 실패/미지원이면 로컬 해시 검증
    var url = String(CFG.TEACHER_PIN_VERIFY_URL || '').trim();
    if (url) {
      return fetchWithTimeout(url, {
        method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'verifyTeacherPin', pin: pin })
      }, 9000).then(function (r) { return r.json(); }).then(function (d) {
        if (d && typeof d.verified === 'boolean') return d.verified;
        if (d && typeof d.ok === 'boolean' && d.ok === false) return false;
        return local();
      }).catch(local);
    }
    return local();
  }
  function tryUnlockTeacher() {
    var inp = $('#teacherPinInput');
    var pin = (inp && inp.value ? inp.value : '').replace(/\D/g, '');
    var now = Date.now();
    if (debug.teacher.lockedUntil && now < debug.teacher.lockedUntil) {
      showPinResult('너무 여러 번 틀렸어요. ' + Math.ceil((debug.teacher.lockedUntil - now) / 1000) + '초 뒤에 다시 시도해 주세요.', 'bad');
      return;
    }
    if (pin.length < TEACHER_PIN_MIN || pin.length > TEACHER_PIN_MAX) {
      showPinResult('PIN 숫자 ' + TEACHER_PIN_MIN + '~' + TEACHER_PIN_MAX + '자리를 입력해 주세요.', 'bad');
      return;
    }
    verifyTeacherPin(pin).then(function (ok) {
      if (ok) {
        debug.teacher.attempts = 0; debug.teacher.lockedUntil = 0;
        debug.teacher.unlockedCount++;
        ssSet(SS.teacher, teacherTokenExpected());
        if (inp) inp.value = '';
        showPinResult('', null);
        updateTeacherLockUI();
        syncOptionUI();
        debug.events.push({ t: Date.now(), e: 'teacher:unlock' });
        showToast('테스트 모드 잠금을 해제했어요 (이 탭에서만 유지)');
      } else {
        debug.teacher.attempts++; debug.teacher.failCount++;
        debug.events.push({ t: Date.now(), e: 'teacher:unlock-fail' });
        if (debug.teacher.attempts >= 5) {
          debug.teacher.lockedUntil = Date.now() + 30000;
          debug.teacher.attempts = 0;
          showPinResult('PIN이 5번 틀려 30초 동안 잠시 막아 둘게요.', 'bad');
        } else {
          showPinResult('PIN이 맞지 않아요.', 'bad');
        }
      }
    });
  }
  function lockTeacher(quiet) {
    ssDel(SS.teacher);
    if (state.settings.manual) {
      state.settings.manual = false;
      saveSettings();
      stopMic();
      stopCallMic();
      showMicHelp(false);
      showCallMicHelp(false);
    }
    showPinResult('', null);
    updateTeacherLockUI();
    syncOptionUI();
    syncManualUI();
    if (state.phase === 'call') { syncCallManualUI(); }
    debug.events.push({ t: Date.now(), e: 'teacher:lock' });
    if (!quiet) showToast('잠갔어요 — 학생 모드로 돌아갔어요');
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
      if (dd === 1 || dd === 5 || dd === 10) { state.dayCount = dd; info.hasDays = true; }
      else if (dd >= 1) { state.dayCount = dd >= 10 ? 10 : 5; info.hasDays = true; }
    }
    if (p.get('demo') === '1' || p.get('demo') === 'true') { state.demo = true; state.demoCount = 3; }
    else if (/^\d+$/.test((p.get('demo') || '').trim())) {
      var dn = parseInt(p.get('demo'), 10);
      if (dn >= 1 && dn <= 10) { state.demo = true; state.demoCount = dn > 1 ? dn : 3; }
    }
    if (p.get('manual') === '1' || p.get('manual') === 'true') {
      // v1.4.0 : URL 로는 절대 켜지지 않는다 — 교사 PIN 잠금 세션이 있을 때만
      if (isTeacherUnlocked()) state.settings.manual = true;
      else debug.events.push({ t: Date.now(), e: 'manual:url-blocked' });
    }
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

  /* ============================================================
     v1.5.1 🎲 랜덤 DAY 테스트 모드 (config.js RANDOM_DAY_TEST_MODE)
     - 테스트 기간: 로그인(auth) · 새로고침 · '다시 하기' 때마다 배정 단어장에서 무작위 DAY 1개(todayDays=1)
     - 직전에 뽑은 DAY(최근 5개)는 피해서 연속 중복을 줄인다 (localStorage LS.randomDay)
     - 음독(read)을 진행하는 도중에는 DAY를 바꾸지 않는다
     - 스위치를 false 로 바꾸면 시트 진도(todayStartDay / todayDays) 그대로 복귀
     ============================================================ */
  function randomDayTestOn() { return CFG.RANDOM_DAY_TEST_MODE === true; }

  function randomDayLogKey(name, bookName, versionName) {
    return [String(name || ''), String(bookName || ''), String(versionName || '')].join('|');
  }
  function readRandomDayLog(key) {
    var log = lsGet(LS.randomDay, null);
    if (!log || typeof log !== 'object' || log.key !== key || !Array.isArray(log.recent)) return [];
    return log.recent.filter(function (x) { return typeof x === 'number' && x > 0; });
  }
  function writeRandomDayLog(key, recent) {
    lsSet(LS.randomDay, { key: key, recent: recent, at: Date.now() });
  }

  /** 1..totalDays 중 최근에 뽑지 않은 DAY 하나를 무작위로 (후보가 없으면 전체에서) */
  function pickRandomDay(totalDays, recent, rng) {
    totalDays = parseInt(totalDays, 10) || 0;
    if (totalDays < 1) return 0;
    if (totalDays === 1) return 1;
    rng = rng || Math.random;
    var skip = {};
    (recent || []).forEach(function (d) { if (d >= 1 && d <= totalDays) skip[d] = 1; });
    var pool = [];
    for (var d = 1; d <= totalDays; d++) if (!skip[d]) pool.push(d);
    if (!pool.length) { for (var e = 1; e <= totalDays; e++) pool.push(e); }
    var k = Math.floor(rng() * pool.length);
    if (!(k >= 0)) k = 0;
    if (k >= pool.length) k = pool.length - 1;
    return pool[k];
  }

  /** 랜덤 DAY 1개를 뽑아 state.randomDayTest 와 최근 기록에 반영. 반환: 고른 DAY(불가하면 0) */
  function rollRandomDayTest(totalDays, reason, logKey) {
    if (!randomDayTestOn()) return 0;
    totalDays = parseInt(totalDays, 10) || 0;
    if (totalDays < 1) return 0;
    var recentOld = readRandomDayLog(logKey);
    var keep = Math.min(5, Math.max(0, totalDays - 2));   // 최근 5개 회피 (작은 단어장은 totalDays-2)
    var day = pickRandomDay(totalDays, recentOld, Math.random);
    if (!day) return 0;
    var prev = state.randomDayTest ? state.randomDayTest.day : null;
    var recent = [day].concat(recentOld.filter(function (x) { return x !== day; })).slice(0, keep);
    writeRandomDayLog(logKey, recent);
    state.randomDayTest = {
      enabled: true, day: day, prevDay: prev, totalDays: totalDays, recent: recent,
      pending: !(state.books && state.books.length),
      rolls: ((state.randomDayTest && state.randomDayTest.rolls) || []).concat([{ t: Date.now(), day: day, prev: prev, totalDays: totalDays, reason: reason || '' }])
    };
    debug.events.push({ t: Date.now(), e: 'randomday:roll', day: day, prev: prev, totalDays: totalDays, reason: reason || '' });
    return day;
  }

  /** v1.5.1: 배정을 받으면 오늘 범위를 무작위 DAY 1개로 바꾼 사본을 돌려준다 (음독 중에는 그대로) */
  function withRandomDayTest(a) {
    if (!randomDayTestOn()) return a;
    if (state.phase === 'read' && !state.finished) return a;   // 음독 진행 중 → DAY 고정
    var book = E.resolveBook(state.books, a.book, a.version);
    var total = Number(a.totalDays) || (book && book.dayCount) || 0;
    if (!(total > 0)) return a;
    var logKey = randomDayLogKey(a.name || state.name, a.book, a.version);
    var day = rollRandomDayTest(total, 'assignment', logKey);
    if (!day) return a;
    var copy = {};
    Object.keys(a).forEach(function (k) { copy[k] = a[k]; });
    copy.todayStartDay = day;
    copy.todayEndDay = day;
    copy.todayDays = 1;
    copy.todayRangeText = 'DAY ' + day;
    copy.todayWrapped = false;
    copy.randomDayTest = true;
    return copy;
  }

  /** 책 목록이 늦게 도착했을 때(새로고침 직후 부팅) 미뤄 둔 랜덤 DAY 를 다시 반영 */
  function reapplyPendingRandomDay() {
    var rd = state.randomDayTest;
    if (!rd || !rd.pending || !rd.day) return false;
    var book = state.book || currentBook();
    var day = rd.day;
    if (book) day = E.clampInt(day, 1, book.dayCount);
    state.startDay = day;
    state.dayCount = 1;
    rd.day = day;
    rd.pending = false;
    if (state.assignment) {
      state.assignment.todayStartDay = day;
      state.assignment.todayDays = 1;
      state.assignment.todayRangeText = 'DAY ' + day;
    }
    if ($('#startDaySelect')) $('#startDaySelect').value = String(day);
    syncDaysSeg();
    debug.events.push({ t: Date.now(), e: 'randomday:apply-pending', day: day });
    return true;
  }

  /** 부팅 시 배정은 받았는데 책 목록이 아직 없어 못 붙인 단어장을, 책 목록 도착 후 다시 붙인다 */
  function syncAssignmentBookAfterLoad() {
    var a = state.assignment;
    if (!a || !a.bookName || !state.books || !state.books.length) return false;
    var book = E.resolveBook(state.books, a.bookName, a.versionName);
    if (!book) return false;
    if (state.book && state.book.id === book.id) return false;
    state.book = book;
    if ($('#bookSelect')) $('#bookSelect').value = book.id;
    updateBookHint();
    return true;
  }

  /** '다시 하기' — 같은 배정 단어장에서 새 랜덤 DAY 1개를 다시 뽑는다 (음독 중에는 안 바뀜) */
  function rerollRandomDayFromState(reason) {
    if (!randomDayTestOn()) return 0;
    if (state.phase === 'read' && !state.finished) return 0;
    var a = state.assignment;
    if (!a) return 0;
    var book = state.book || currentBook();
    var total = (book && book.dayCount) || Number(a.totalDays) || 0;
    if (!(total > 0)) return 0;
    var logKey = randomDayLogKey(state.name, a.bookName || (book && book.book), a.versionName || (book && book.version));
    var day = rollRandomDayTest(total, reason || 'again', logKey);
    if (!day) return 0;
    if (book) day = E.clampInt(day, 1, book.dayCount);
    state.startDay = day;
    state.dayCount = 1;
    a.todayStartDay = day;
    a.todayDays = 1;
    a.todayRangeText = 'DAY ' + day;
    if ($('#startDaySelect')) $('#startDaySelect').value = String(day);
    syncDaysSeg();
    return day;
  }

  function applyAssignment(a) {
    if (!a) return false;
    if (randomDayTestOn()) a = withRandomDayTest(a);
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
    // v1.4.2 : 하루 DAY 수 1 DAY 배정도 그대로 반영한다 (1 · 5 · 10)
    var todayDays = (a.todayDays === 1 || a.todayDays === 5 || a.todayDays === 10) ? a.todayDays : ((a.days === 1 || a.days === 5 || a.days === 10) ? a.days : state.dayCount);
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
      row: a.row || null,
      // v1.5.1: 랜덤 DAY 테스트 — 다시 뽑을 때 같은 단어장인지 가릴 키
      bookName: a.book || (book ? book.book : ''),
      versionName: a.version || (book ? book.version : '')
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
    // v1.4.0 : GAS v1.4.0 이상(또는 2단계)에서는 이름만으로 배정을 열지 않는다 — action=auth 통과 후에만
    if (state.gas.supportsAuth || STAGE >= 2) return;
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
    ignoreUntil: 0,         // TTS 종료 직후 잔여 인식 결과 무시 창(ms)
    // v1.5.0 재시작 보강용
    lastResultAt: 0,        // 마지막으로 발화(결과)가 들어온 시각
    lastStartedAt: 0,       // 현재 세션이 시작된 시각
    inactiveSince: 0,       // rec.wanted인데 active가 아닌 상태가 시작된 시각
    speakingSince: 0,       // TTS 재생 시작 시각
    restarts: 0,            // 워치독/재시작으로 새 인식 세션을 연 횟수
    watchTimer: null         // 무한 워치독 인터벌
  };
  var micWatchTimer = null;
  var WATCH_IDLE_MS = 9000;      // 듣는 중인데 9초간 결과가 없으면 abort 후 재시작
  var WATCH_INACTIVE_MS = 3000;  // wanted인데 active가 3초 이상 아니면 새로 시작
  var WATCH_TICK_MS = 1000;
  var TTS_GUARD_MAX_MS = 6000;   // TTS 가드가 6초 넘게 걸려 있으면 강제 해제
  window.__echo.rec = rec;        // 테스트·진단용 (화면·동작 무관)

  function micSupported() { return !!SRClass; }

  function setMicUI(kind, text) {
    var dot = $('#micDot'), st = $('#micState'), tg = $('#btnMicToggle');
    if (dot) dot.className = 'mic-dot' + (kind === 'on' ? ' on' : kind === 'err' ? ' err' : '');
    if (st) st.textContent = text;
    var big = $('#btnBigMic'), bl = $('#bigMicLabel');
    if (big) {
      big.hidden = isManualActive();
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
    if (isManualActive()) {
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
        '<b>iPhone은 Safari</b>, PC·안드로이드는 <b>Chrome</b>으로 열어 주세요.',
        '해결 안 되면 <b>담당 선생님</b>께 말씀해 주세요.'
      ];
    } else if (reason === 'unsupported') {
      title = '이 브라우저는 음성 인식을 지원하지 않아요.';
      items = [
        '<b>iPhone은 Safari</b>, PC·안드로이드는 <b>Chrome</b>으로 열어 주세요.',
        '인앱 브라우저(카톡 · 인스타 등)에서는 마이크가 막혀요.',
        '해결 안 되면 <b>담당 선생님</b>께 말씀해 주세요.'
      ];
    } else if (reason === 'capture') {
      title = '마이크 장치를 찾지 못했어요.';
      items = [
        '기기의 <b>마이크</b>가 연결돼 있는지, 다른 앱이 쓰고 있지 않은지 확인해 주세요.',
        '<b>iPhone은 Safari</b>로 열어야 음성 인식이 돼요. (카톡·인스타 인앱 브라우저 X)',
        '해결 안 되면 <b>담당 선생님</b>께 말씀해 주세요.'
      ];
    } else {
      title = '마이크를 쓸 수 없어요.';
      items = [
        '주소창의 <b>마이크 권한</b>을 ‘허용’으로 바꿔 주세요.',
        '<b>iPhone은 Safari</b>로 열어야 음성 인식이 돼요. (카톡·인스타 인앱 브라우저 X)',
        '해결 안 되면 <b>담당 선생님</b>께 말씀해 주세요.'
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
      if (rec.recognizer !== r) return;   // 교체된 이전 세션의 늦은 이벤트 무시
      rec.active = true;
      rec.errors = 0;
      rec.inactiveSince = 0;
      rec.lastStartedAt = Date.now();
      rec.lastResultAt = Date.now();
      clearTimeout(micWatchTimer);
      // 새 인식 세션은 results 배열이 0부터 다시 시작한다 → 세그먼트 추적 초기화 (현재 단어 목표·스탬프는 유지)
      if (rec.counter) {
        rec.counter.reset();
        if (state.current) rec.counter.beginWord(state.current.word, state.settings.judgment);
      }
      debug.events.push({ t: Date.now(), e: 'rec:start' });
      setMicUI('on', '듣는 중… 이제 단어를 읽어 보세요');
    };
    r.onresult = function (ev) { if (rec.recognizer === r) handleRecognitionResult(ev); };
    r.onerror = function (ev) { if (rec.recognizer === r) handleRecognitionError(ev.error, ev.message); };
    r.onend = function () {
      if (rec.recognizer !== r) return;   // 교체된 이전 세션의 늦은 onend 무시
      rec.active = false;
      rec.inactiveSince = Date.now();
      debug.events.push({ t: Date.now(), e: 'rec:end' });
      // continuous를 무시하고 끊기는 브라우저(모바일 Chrome 간혈·iOS Safari)에서만 안전 재시작.
      // Android Chrome은 끊긴 인식기 인스턴스의 start()를 조용히 무시할 때가 있어 새 인스턴스로 다시 연다.
      if (rec.wanted && state.phase === 'read' && !state.finished && !isManualActive()) {
        clearTimeout(rec.restartTimer);
        rec.restartTimer = setTimeout(function () { safeStartRecognizer(true); }, 120);
      } else {
        setMicUI('off', isManualActive() ? '수동 테스트 모드' : '음성 인식 꺼짐');
      }
    };
    return r;
  }

  function safeStartRecognizer(forceNew) {
    if (!SRClass || !rec.wanted || isManualActive()) return;
    if (forceNew) rec.recognizer = null;
    if (!rec.recognizer) rec.recognizer = buildRecognizer();
    try {
      rec.recognizer.start();
      rec.lastStartedAt = Date.now();
    } catch (err) {
      if (err && err.name === 'InvalidStateError') return; // 이미 듣는 중
      handleRecognitionError('start-failed', err && err.message);
    }
  }

  /* v1.5.0: 듣기가 중간에 멀어지는(stuck) 경우를 스스로 복구하는 워치독 */
  function forceRestartRecognizer(reason) {
    if (!SRClass || !rec.wanted || isManualActive()) return;
    if (state.phase !== 'read' || state.finished) return;
    rec.restarts = (rec.restarts || 0) + 1;
    debug.events.push({ t: Date.now(), e: 'rec:watchdog-restart', reason: reason, restarts: rec.restarts });
    clearTimeout(rec.restartTimer);
    var old = rec.recognizer;
    rec.recognizer = null;      // 새 인스턴스로 교체 (이전 인스턴스의 늦은 이벤트는 identity 가드로 무시)
    rec.active = false;
    if (old) { try { if (old.abort) old.abort(); else if (old.stop) old.stop(); } catch (e) { /* noop */ } }
    safeStartRecognizer(true);
  }

  function recWatchdogTick() {
    if (!rec.wanted || isManualActive() || state.phase !== 'read' || state.finished) return;
    var now = Date.now();
    if (!rec.active) {
      if (!rec.inactiveSince) rec.inactiveSince = now;
      if (now - rec.inactiveSince >= WATCH_INACTIVE_MS) forceRestartRecognizer('inactive');
      return;
    }
    rec.inactiveSince = 0;
    if (isTtsSpeaking(now)) {
      // TTS 가드가 비정상적으로 길어지면 강제 해제하고, TTS 중에는 idle(무응답) 판정을 하지 않는다
      if (rec.speaking && rec.speakingSince && now - rec.speakingSince > TTS_GUARD_MAX_MS) {
        debug.events.push({ t: now, e: 'tts:guard-timeout' });
        rec.speaking = false;
        rec.ignoreUntil = now + 350;
        setSpeaking(false);
      }
      rec.lastResultAt = now;
      return;
    }
    var sinceResult = now - (rec.lastResultAt || rec.lastStartedAt || now);
    var sinceStart = now - (rec.lastStartedAt || now);
    if (sinceResult >= WATCH_IDLE_MS && sinceStart >= WATCH_IDLE_MS) {
      // 듣는 중인데 9초간 아무 결과가 없다 → stuck으로 보고 끊고 새 세션으로 재시작
      forceRestartRecognizer('idle');
    }
  }

  function startMic() {
    if (isManualActive()) { setMicUI('off', '수동 테스트 모드'); return; }
    if (!SRClass) {
      setMicUI('err', '음성 인식을 지원하지 않는 브라우저');
      showMicHelp(true, 'unsupported');
      return;
    }
    rec.wanted = true;
    rec.restarts = 0;
    rec.inactiveSince = 0;
    rec.lastResultAt = Date.now();
    clearTimeout(rec.restartTimer);
    clearTimeout(micWatchTimer);
    if (rec.watchTimer) { clearInterval(rec.watchTimer); rec.watchTimer = null; }
    rec.watchTimer = setInterval(recWatchdogTick, WATCH_TICK_MS);
    setMicUI('wait', '마이크를 준비하는 중…');
    safeStartRecognizer(true);
    // 5초 안에 시작하지 않으면 권한 창을 확인하라고 안내
    micWatchTimer = setTimeout(function () {
      if (rec.wanted && !rec.active && !isManualActive() && state.phase === 'read') {
        setMicUI('wait', '마이크 권한 창이 떴는지 확인해 주세요 — 안 보이면 주소창의 마이크 아이콘을 눌러 주세요');
      }
    }, 5000);
  }

  function stopMic() {
    rec.wanted = false;
    clearTimeout(rec.restartTimer);
    clearTimeout(micWatchTimer);
    if (rec.watchTimer) { clearInterval(rec.watchTimer); rec.watchTimer = null; }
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
    // ③ 무음 안내: 유효/중간 발화가 들어오면 타이머 리셋 + 배너 해제
    var heardAny = false;
    for (var q = 0; q < results.length; q++) {
      if (results[q] && collectAlternatives(results[q]).length) { heardAny = true; break; }
    }
    if (heardAny) { noteActivity(); rec.lastResultAt = now; }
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
      var out = counter.feed(i, alts, !!res.isFinal, now, results.length);
      if (out.added > 0) {
        addedTotal += out.added;
        if (out.matchedText) matchedText = out.matchedText;
      }
      if (out.miss) missTotal++;
      if (res.isFinal) finalText = alts[0];
      else liveText = alts[0];
    }

    // 들린 말 표시: 근사(음운) 매칭으로 통과한 경우 STT 철자(예: fuck, school)를 그대로 보여 주지 않고
    // 목표 단어를 보여 준다. 오발음(final)은 흐린 톤(is-miss)으로 표시해 '조금 달라요 · 다시 한 번' 안내와 어울리게 한다.
    if (addedTotal > 0 && matchedText) {
      var lit = heardHasTargetLiteral(matchedText, state.current.word);
      showHeard(lit ? matchedText : state.current.word, '');
    } else if (liveText) {
      showHeard(liveText, addedTotal > 0 ? '' : 'live');
    } else if (finalText) {
      showHeard(finalText, missTotal > 0 ? 'miss' : '');
    }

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

  /** 들린 텍스트 안에 목표 단어가 '철자 그대로의 토큰'으로 들어 있는지 (근사 매칭 여부 판별) */
  function heardHasTargetLiteral(text, target) {
    if (!text || !target) return false;
    var tt = E.tokenize(target, false), ht = E.tokenize(text, false);
    for (var i = 0; i < ht.length; i++) {
      for (var j = 0; j < tt.length; j++) if (ht[i] === tt[j]) return true;
    }
    return false;
  }

  function showHeard(text, cls) {
    var el = $('#heardText');
    el.textContent = text || '들린 말이 여기에 표시됩니다';
    el.classList.remove('is-empty', 'is-live', 'is-miss');
    if (!text) el.classList.add('is-empty');
    else if (cls === 'live') el.classList.add('is-live');
    else if (cls === 'miss') el.classList.add('is-miss');
  }

  /* ============================================================
     판정 → 스탬프 · 오발음 · 다음 단어
     ============================================================ */
  function addStamps(n, source) {
    if (state.phase !== 'read' || state.finished || state.transitioning || !state.current) return;
    var target = state.passTarget || 5;
    n = Math.min(Math.max(1, n | 0), target - state.stamps);
    if (n <= 0) return;
    state.stamps += n;
    state.totalPass += n;
    if (source !== 'manual') state.totalAttempts += n;
    updateStamps(true);
    updateProgress();
    flashCard('ok');
    playDing(state.stamps >= target ? 'complete' : 'pass');
    vibrate(25);
    if (state.stamps >= target) {
      state.transitioning = true;
      // 목표 통과 순간의 토큰 수를 컷으로 찍는다 — 마이크를 끄지 않고 다음 단어로 넘어간다
      if (rec.counter) rec.counter.completeWord();
      var inReview = !!state.review.active;
      // ② 취약 단어 수집 : 본 DAY 에서 오발음이 WEAK_THRESHOLD 이상 난 단어
      if (!inReview && state.current && state.wordWrong >= WEAK_THRESHOLD) {
        var already = state.weakWords.some(function (w) { return w.word === state.current.word && w.day === state.current.day; });
        if (!already) {
          state.weakWords.push({ word: state.current.word, meaning: state.current.meaning || '', day: state.current.day, num: state.current.num, wrong: state.wordWrong });
          debug.events.push({ t: Date.now(), e: 'weak:collected', word: state.current.word, wrong: state.wordWrong, day: state.current.day });
        }
      }
      var isLastMain = !inReview && state.index >= state.session.words.length - 1;
      var isLastReview = inReview && state.review.idx >= state.review.words.length - 1;
      if (isLastReview || (isLastMain && !state.weakWords.length)) stopTimer(); // 타이머는 복습까지 끝나야 정지
      setCoach((target === 3 ? '3회' : '5회') + ' 통과! 다음 단어로 넘어갑니다.', 'ok', '🎉');
      setTimeout(function () {
        state.transitioning = false;
        if (inReview) {
          if (isLastReview) finishSession();
          else { state.review.idx++; loadCurrentWord(); }
        } else if (isLastMain) {
          if (state.weakWords.length) startReviewStage();
          else finishSession();
        } else { state.index++; loadCurrentWord(); }
      }, 680);
    } else {
      setCoach('통과! ' + state.stamps + '/' + target + ' — 계속 읽어요.', 'ok', '✅');
    }
  }

  /* ============================================================
     ② 취약 단어 자동 복습 (오늘 3번 이상 틀린 단어만 한 번 더 · 단어당 3회 통과)
     ============================================================ */
  function startReviewStage() {
    state.review = { active: true, words: state.weakWords.slice(), idx: 0 };
    state.passTarget = WEAK_REVIEW_PASSES;
    debug.events.push({ t: Date.now(), e: 'review:start', count: state.review.words.length });
    loadCurrentWord();
    syncReviewUI();
    var msg = '오늘 3번 이상 틀린 단어 ' + state.review.words.length + '개만 한 번 더 읽어 볼까요? (단어당 ' + WEAK_REVIEW_PASSES + '회 통과)';
    setCoach(msg, 'info', '🔁');
    showToast(msg, 3600);
    noteActivity();
  }

  function syncReviewUI() {
    var b = $('#reviewBanner');
    var on = !!(state.review.active && state.phase === 'read');
    if (b) {
      b.hidden = !on;
      if (on) {
        var tx = $('#reviewBannerText');
        if (tx) tx.textContent = '한 번 더 읽어요 (' + state.review.words.length + '개 · 단어당 ' + WEAK_REVIEW_PASSES + '회 통과)';
      }
    }
    var st = $('#stamps');
    if (st) st.classList.toggle('review', (state.passTarget || 5) === 3);
  }

  function weakWordsText() {
    return (state.weakWords || []).map(function (w) { return w.word + '(' + w.wrong + ')'; }).join(', ');
  }

  /* ============================================================
     ③ 30초 무음 안내 배너 (음독 중 발화가 30초 이상 없으면 조용히 알림)
     - 발화/탭/수동 버튼 → 즉시 해제 + 타이머 리셋
     ============================================================ */
  var silenceTimerId = null;
  function silenceHide() {
    if (!state.silence.shown) return;
    state.silence.shown = false;
    var el = $('#silenceBanner');
    if (el) el.hidden = true;
  }
  function noteActivity() {
    state.silence.lastAt = Date.now();
    silenceHide();
  }
  function silenceTick() {
    if (state.phase !== 'read' || state.finished) { silenceHide(); return; }
    if (state.silence.shown) return;
    var idle = Date.now() - (state.silence.lastAt || 0);
    if (idle >= state.silence.thresholdMs) {
      state.silence.shown = true;
      state.silence.count++;
      debug.silence.shownCount++;
      var el = $('#silenceBanner');
      if (el) el.hidden = false;
      debug.events.push({ t: Date.now(), e: 'silence:shown', idleMs: idle });
    }
  }
  function startSilenceWatch() {
    stopSilenceWatch();
    state.silence.lastAt = Date.now();
    state.silence.shown = false;
    var el = $('#silenceBanner'); if (el) el.hidden = true;
    silenceTimerId = setInterval(silenceTick, 500);
  }
  function stopSilenceWatch() {
    if (silenceTimerId) { clearInterval(silenceTimerId); silenceTimerId = null; }
    silenceHide();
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
    $('#stampCaption').textContent = state.stamps + ' / ' + (state.passTarget || 5) + ' 회 통과';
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
    if (state.review && state.review.active) {
      var rtotal = state.review.words.length || 1;
      var rfrac = Math.min(1, (state.review.idx + state.stamps / (state.passTarget || WEAK_REVIEW_PASSES)) / rtotal);
      $('#progressBar').style.width = (rfrac * 100).toFixed(2) + '%';
      $('#wordProgress').textContent = '복습 ' + (state.review.idx + 1) + ' / ' + rtotal;
      return;
    }
    var total = state.session.words.length;
    var frac = total ? Math.min(1, (state.index + state.stamps / 5) / total) : 0;
    $('#progressBar').style.width = (frac * 100).toFixed(2) + '%';
    $('#wordProgress').textContent = (state.index + 1) + ' / ' + total;
  }

  /* 다음 단어로 넘기기 (작은 보조 버튼) — 마지막 단어는 5회 통과로 마무리 */
  function onNextWordClick() {
    if (state.phase !== 'read' || state.finished || state.transitioning || !state.session) return;
    if (state.review && state.review.active) {
      if (state.review.idx >= state.review.words.length - 1) {
        showToast('마지막 복습 단어예요. ' + WEAK_REVIEW_PASSES + '회 통과하면 완료돼요.');
        return;
      }
      if (rec.counter) rec.counter.completeWord();
      state.review.idx++;
      loadCurrentWord();
      debug.events.push({ t: Date.now(), e: 'review:skip', index: state.review.idx });
      return;
    }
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
    var inReview = !!(state.review && state.review.active);
    var w = inReview ? state.review.words[state.review.idx] : state.session.words[state.index];
    var target = state.passTarget || 5;
    state.current = w;
    state.stamps = 0;
    state.wordWrong = 0;
    state.transitioning = false;
    // 마이크를 끄지 않고 다음 단어로 전환 — 이 단어의 목표만 바꿔 끼운다
    var ctr = ensureCounter();
    if (ctr) ctr.beginWord(w.word, state.settings.judgment);
    var dc = $('#dayChip'); if (dc) dc.textContent = 'DAY ' + w.day;
    $('#wordMeta').textContent = inReview
      ? ('취약 단어 복습 · ' + (state.review.idx + 1) + '번째 · 오발음 ' + w.wrong + '회')
      : ('DAY ' + w.day + ' · ' + dayIndexInSession(w) + '번째 단어');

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

    $$('#stamps .stamp').forEach(function (el, i) {
      el.classList.remove('filled', 'just');
      el.hidden = (i + 1) > target;
    });
    var st = $('#stamps'); if (st) st.classList.toggle('review', target === 3);
    $('#stampCaption').textContent = '0 / ' + target + ' 회 통과';
    updateWrongCaption();
    showHeard('', 'empty');
    setSpeaking(false);
    setCoach('단어를 보고 영어로 따라 읽어 보세요.', '', '🎤');
    updateProgress();
    if (isManualActive()) {
      setCoach('수동 테스트 모드 — 아래 ‘테스트 통과’로 1회씩 세어 보세요.', 'info', '🧪');
    }
    if (inReview) setCoach('취약 단어 복습 — 한 번 더 또박또박 읽고 ' + target + '회 통과해요.', 'info', '🔁');
    debug.events.push({ t: Date.now(), e: 'word', index: inReview ? state.review.idx : state.index, word: w.word, day: w.day, review: inReview });
    noteActivity();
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
    rec.speakingSince = Date.now();
    rec.ignoreUntil = 0;
    return rec.ttsSeq;
  }
  function endTtsGuard(seq) {
    if (seq !== rec.ttsSeq) return;   // 뒤이은 TTS가 이미 시작됐으면 건드리지 않음
    rec.speaking = false;
    rec.speakingSince = 0;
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
    hideAuthBlocked();
    var btn = $('#btnStart');
    var span = btn.querySelector('span');
    var old = span ? span.textContent : '시작하기';
    if (authRequired()) {
      btn.disabled = true;
      if (span) span.textContent = '확인 중…';
      ensureStudentAuth().then(function (r) {
        btn.disabled = false;
        if (span) span.textContent = old;
        if (!r.ok) {
          showAuthBlocked(r.message || '이름 또는 개인 전용코드가 맞지 않아요.');
          if (r.reason === 'empty_code') { var ci = $('#codeInput'); if (ci) ci.focus(); }
          return;
        }
        startWithBook();
      });
      return;
    }
    startWithBook();
  }

  function startWithBook() {
    readStudentFields();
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
      if (err && err.authBlocked) return;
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
    session.source = data.source || 'public';
    state.session = session;
    state.book = state.books.find(function (b) { return b.id === state.book.id; }) || state.book;
    state.bookData = data;
    // v1.5.0: 교재 전체 단어 lexicon — 근사 매칭에서 '다른 교재 단어로 정확히 들린 경우'를 차단
    if (E.buildLexicon) {
      ensureCounter().setLexicon(E.buildLexicon((data.words || []).map(function (w) { return w.word; })));
    }
    state.index = 0; state.stamps = 0; state.wordWrong = 0;
    state.totalWrong = 0; state.totalPass = 0; state.totalAttempts = 0;
    state.finished = false; state.transitioning = false; state.lastRecord = null;
    // v1.4.0: 취약 단어 복습 초기화
    state.weakWords = [];
    state.review = { active: false, words: [], idx: 0 };
    state.passTarget = 5;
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
    syncReviewUI();
    startSilenceWatch();
    startTimer();
    if (isManualActive()) {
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
      manual: isManualActive(),
      callScore: '',
      status: '음독완료',
      retries: 0,
      sent: false,
      sentAt: null,
      sendError: null,
      // v1.4.0
      weakWords: weakWordsText(),
      weakCount: (state.weakWords || []).length,
      reviewDone: !!(state.review && state.review.active),
      callTabLeaves: 0,
      authMode: (state.auth && state.auth.status) || '',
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
    stopSilenceWatch();
    setSpeaking(false);
    var d = new Date();
    state.finishedAt = d;
    var record = buildRecord(d);
    syncReviewUI();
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
      // v1.4.0 : 취약 단어 · 확인 콜 이탈 · 개인 전용코드 인증
      action: 'record',
      code: state.studentCode || (state.auth && state.auth.code) || '',
      weakWords: r.weakWords || '',
      reviewDone: !!r.reviewDone,
      callTabLeaves: r.callTabLeaves || 0,
      authMode: r.authMode || (state.auth && state.auth.status) || '',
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
          record.sendError = (data && (data.error || data.message)) || ('HTTP ' + res.status);
          if (data && data.reason === 'withdrawn') {
            state.auth.status = 'blocked';
            state.auth.message = data.message || WITHDRAWN_MSG;
            clearStudentSession();
            showAuthBlocked(state.auth.message);
            debug.events.push({ t: Date.now(), e: 'record:withdrawn' });
          }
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
    targetDate: '',
    tabLeaves: 0,            // 확인 콜 진행 중 다른 앱으로 나간 횟수 (visibilitychange hidden / blur)
    tabLeaveEvents: []
  };
  state.call = call;

  /* ③ 확인 콜 꼼수 방지 — 진행 중 탭 숨김/포커스 이탈 횟수 기록 */
  function callNoteLeave(type) {
    if (state.phase !== 'call' || !call.active || call.result) return;
    var now = Date.now();
    var evs = call.tabLeaveEvents || (call.tabLeaveEvents = []);
    var last = evs[evs.length - 1];
    // 모바일에서 앱 전환 시 blur 와 visibilitychange(hidden) 가 잇달아 오는 것은 1회로 묶는다
    if (last && (now - last.at) < 1200) {
      if (last.types.indexOf(type) === -1) last.types.push(type);
      last.at = now;
    } else {
      evs.push({ types: [type], at: now });
      call.tabLeaves = evs.length;
      debug.callLeaves.push({ t: now, type: type, total: call.tabLeaves });
      debug.events.push({ t: now, e: 'call:tab-leave', type: type, total: call.tabLeaves });
    }
    saveCallState();
  }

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
      tabLeaves: call.tabLeaves || 0,
      tabLeaveEvents: (call.tabLeaveEvents || []).slice(-30),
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
    call.tabLeaves = Number(s.tabLeaves) || 0;
    call.tabLeaveEvents = Array.isArray(s.tabLeaveEvents) ? s.tabLeaveEvents : [];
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
    call.tabLeaves = 0; call.tabLeaveEvents = [];
    call.meta = {
      book: record.book, version: record.version, range: record.range, duration: record.duration,
      line: record.line, school: record.school, grade: record.grade, teacher: record.teacher,
      baseNote: record.baseNote || '', bookId: record.bookId,
      isMakeup: !!record.isMakeup, targetDate: record.targetDate || '',
      startDay: record.startDay, endDay: record.endDay, days: record.days, demo: record.demo,
      wordCount: record.wordCount, stampsTotal: record.stampsTotal, totalWrong: record.totalWrong,
      attempts: record.attempts, judgment: record.judgment, manual: record.manual, elapsedMs: record.elapsedMs,
      weakWords: record.weakWords || '', reviewDone: !!record.reviewDone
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
      manual: (m.manual != null) ? !!m.manual : isManualActive(),
      callScore: '', status: '음독완료', retries: 0, sent: false, sentAt: null, sendError: null,
      weakWords: m.weakWords || '', reviewDone: !!m.reviewDone, callTabLeaves: call.tabLeaves || 0,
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
    if ((call.tabLeaves || 0) > 0) parts.push('다른 앱 이탈 ' + call.tabLeaves + '회');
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
    rec.callTabLeaves = call.tabLeaves || 0;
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
    tg.hidden = isManualActive();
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
        '<b>iPhone은 Safari</b>, PC·안드로이드는 <b>Chrome</b>으로 열어 주세요.',
        '해결 안 되면 <b>담당 선생님</b>께 말씀해 주세요.'
      ];
    } else if (reason === 'unsupported') {
      title = '이 브라우저는 음성 인식을 지원하지 않아요.';
      items = [
        '<b>iPhone은 Safari</b>, PC·안드로이드는 <b>Chrome</b>으로 열어 주세요.',
        '인앱 브라우저(카톡 · 인스타 등)에서는 마이크가 막혀요.',
        '해결 안 되면 <b>담당 선생님</b>께 말씀해 주세요.'
      ];
    } else if (reason === 'capture') {
      title = '마이크 장치를 찾지 못했어요.';
      items = [
        '기기의 <b>마이크</b>가 연결돼 있는지, 다른 앱이 쓰고 있지 않은지 확인해 주세요.',
        '<b>iPhone은 Safari</b>로 열어야 음성 인식이 돼요. (카톡·인스타 인앱 브라우저 X)',
        '해결 안 되면 <b>담당 선생님</b>께 말씀해 주세요.'
      ];
    } else {
      title = '마이크를 쓸 수 없어요.';
      items = [
        '주소창의 <b>마이크 권한</b>을 ‘허용’으로 바꿔 주세요.',
        '<b>iPhone은 Safari</b>로 열어야 음성 인식이 돼요. (카톡·인스타 인앱 브라우저 X)',
        '해결 안 되면 <b>담당 선생님</b>께 말씀해 주세요.'
      ];
    }
    $('#callMicHelpTitle').textContent = title;
    $('#callMicHelpList').innerHTML = items.map(function (t) { return '<li>' + t + '</li>'; }).join('');
  }

  function syncCallManualUI() {
    var manual = isManualActive();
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
      if (callRec.wanted && call.screen && call.active && call.subphase === 'listening' && !isManualActive()) {
        clearTimeout(callRec.restartTimer);
        callRec.restartTimer = setTimeout(function () { safeStartCallRecognizer(); }, 160);
      } else if (call.screen) {
        setCallMicUI('off', isManualActive() ? '수동 테스트 모드' : '음성 인식 꺼짐');
      }
    };
    return r;
  }

  function safeStartCallRecognizer() {
    if (!SRClass || !callRec.wanted || isManualActive()) return;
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
      var lx = (rec.counter && rec.counter.getLexicon) ? rec.counter.getLexicon() : null;
      if (E.isMatch(target, alts[i], mode, lx)) { matched = alts[i]; break; }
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
    $('#callQState').textContent = isManualActive() ? '수동 테스트' : '듣는 중…';
    if (isManualActive()) {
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
    if (call.result !== '재도전' || !isManualActive()) return;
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
    if ($('#teacherOverlay').hidden && $('#previewOverlay').hidden && $('#installGuideOverlay').hidden) document.body.style.overflow = '';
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
      el.textContent = '구글시트 연동됨 — 완료 기록이 [에코] 기록원본으로 전송돼요.' +
        (state.gas && state.gas.version ? (' (GAS v' + state.gas.version + (state.gas.supportsAuth ? ' · 전용코드 로그인' : ' · 구버전') + ')') : '');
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
    if (isManualActive()) return;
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

    // 📲 v1.5.4 앱으로 설치하기 — 배너 버튼 · 닫기(이번 세션 숨김) · 설치 안내 모달 · 주소 복사
    $('#btnInstall').addEventListener('click', onInstallClick);
    $('#btnInstallClose').addEventListener('click', function () {
      ssSet(INSTALL.ssDismissed, true);
      hideInstallBanner();
      debug.events.push({ t: Date.now(), e: 'install:dismissed' });
    });
    $('#btnCloseInstallGuide').addEventListener('click', function () { closeOverlay('#installGuideOverlay'); });
    $('#btnCopyInstallUrl').addEventListener('click', function () { copyText(location.href, this, '복사됨'); });

    // 🔐 교사용 PIN 잠금 해제 / 잠금 (수동 테스트 모드)
    $('#btnTeacherUnlock').addEventListener('click', tryUnlockTeacher);
    $('#btnTeacherLock').addEventListener('click', function () { lockTeacher(false); });
    $('#teacherPinInput').addEventListener('input', function () { this.value = String(this.value || '').replace(/\D/g, '').slice(0, TEACHER_PIN_MAX); });
    $('#teacherPinInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); tryUnlockTeacher(); } });
    // 개인 전용코드: 숫자만
    if ($('#codeInput')) $('#codeInput').addEventListener('input', function () { this.value = String(this.value || '').replace(/\D/g, '').slice(0, 6); });
    // ③ 무음 안내: 음독 화면 탭 → 배너 해제 + 타이머 리셋
    var sread = $('#screen-read');
    if (sread) sread.addEventListener('pointerdown', function () { if (state.phase === 'read') noteActivity(); });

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
      if (state.demo && state.dayCount !== 1 && state.dayCount !== 5 && state.dayCount !== 10) state.dayCount = 10;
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
    $('#optManual').addEventListener('change', function () {
      if (this.checked && !isTeacherUnlocked()) { this.checked = false; setManual(false); return; }
      setManual(this.checked);
    });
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
    // v1.4.0: 안내창의 '수동 테스트 모드 켜기' 버튼은 제거 — 수동 패널은 PIN 잠금 해제 시에만 보이고 작동한다
    $('#btnManualPass').addEventListener('click', function () {
      if (!isManualActive() || state.phase !== 'read' || state.finished || state.transitioning) return;
      state.totalAttempts++;
      noteActivity();
      showHeard(state.current.word + '  (수동 통과)');
      onCorrect('manual');
    });
    $('#btnManualWrong').addEventListener('click', function () {
      if (!isManualActive() || state.phase !== 'read' || state.finished || state.transitioning) return;
      state.totalAttempts++;
      noteActivity();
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
      if (isManualActive()) return;
      if (callRec.wanted) {
        stopCallMic();
        setCallMicUI('off', '음성 인식 꺼짐 — 아래 버튼으로 다시 켜요');
      } else if (call.screen && call.active && !call.result && call.subphase === 'listening') {
        showCallMicHelp(false);
        beginCallListening();
      }
    });
    $('#btnCallManualPass').addEventListener('click', function () {
      if (!isManualActive() || state.phase !== 'call' || !call.active || call.result || call.subphase === 'feedback') return;
      call.attempts++;
      showCallHeard((call.current ? call.current.word : '') + '  (수동 정답)');
      onCallPass('manual');
    });
    $('#btnCallManualWrong').addEventListener('click', function () {
      if (!isManualActive() || state.phase !== 'call' || !call.active || call.result || call.subphase === 'feedback') return;
      call.attempts++;
      showCallHeard('(수동 오답)', 'live');
      onCallWrong('manual', 'wrong');
    });
    $('#btnCallManualEnd').addEventListener('click', function () {
      if (!isManualActive() || state.phase !== 'call' || !call.active || call.result) return;
      onCallTimeout(true);
    });
    $('#btnCallResend').addEventListener('click', function () {
      if (!state.lastRecord) return;
      sendRecordWhenIdle(state.lastRecord).then(function () { renderCallSaveCard(state.lastRecord); });
    });
    $('#btnAgain').addEventListener('click', function () {
      // v1.5.1: 랜덤 DAY 테스트 모드 — '다시 하기'면 같은 단어장에서 새 DAY 1개를 다시 뽑는다
      rerollRandomDayFromState('again');
      setScreen('setup');
      refreshRangeSummary();
    });
    $('#btnNewStudent').addEventListener('click', function () {
      // v1.5.1: '다른 학생' = 로그아웃 — 탭 세션의 학생 인증을 지워 다시 로그인하게 한다 (랜덤 DAY도 새로 뽑힘)
      clearStudentSession();
      state.auth = { status: 'none', name: '', code: '', token: '', message: '' };
      state.assignment = null;
      state.assignLoaded = false;
      if (state.randomDayTest) state.randomDayTest.day = null;
      syncCodeField();
      $('#nameInput').value = '';
      if ($('#codeInput')) $('#codeInput').value = '';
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
    ['#teacherOverlay', '#previewOverlay', '#installGuideOverlay'].forEach(function (sel) {
      $(sel).addEventListener('click', function (e) {
        if (e.target === this) closeOverlay(sel);
      });
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (!$('#previewOverlay').hidden) closeOverlay('#previewOverlay');
      else if (!$('#teacherOverlay').hidden) closeOverlay('#teacherOverlay');
      else if (!$('#installGuideOverlay').hidden) closeOverlay('#installGuideOverlay');
    });

    // ③ 확인 콜 진행 중 다른 앱/탭으로 이탈 → 횟수 기록
    window.addEventListener('blur', function () { callNoteLeave('blur'); });

    // 탭을 떠나면 발음 재생 정지 · 돌아오면 음독/확인 콜 중일 때 화면 잠금 재요청
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        callNoteLeave('hidden');
        try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (e) { /* noop */ }
        setSpeaking(false);
        if (rec.speaking) { rec.ttsSeq++; rec.speaking = false; rec.speakingSince = 0; rec.ignoreUntil = Date.now() + 350; }
        return;
      }
      syncWakeLock();
      if (rec.wanted && state.phase === 'read' && !state.finished && !isManualActive() && !rec.active) {
        clearTimeout(rec.restartTimer);
        rec.restartTimer = setTimeout(function () { safeStartRecognizer(true); }, 120);
      }
    });
  }

  function setManual(on) {
    on = !!on;
    if (on && !isTeacherUnlocked()) {
      // 🔐 교사 PIN 잠금 세션 없이는 절대 켜지지 않는다
      state.settings.manual = false;
      var om = $('#optManual'); if (om) om.checked = false;
      debug.events.push({ t: Date.now(), e: 'manual:denied' });
      showToast('수동 테스트 모드는 선생님 PIN 잠금 해제 후에만 켤 수 있어요');
      syncOptionUI();
      return;
    }
    state.settings.manual = on;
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
    stopSilenceWatch();
    releaseWakeLock();
    setSpeaking(false);
    state.finished = false;
    state.transitioning = false;
    state.current = null;
    state.phase = 'setup';
    state.review = { active: false, words: [], idx: 0 };
    state.passTarget = 5;
    syncManualUI();
    syncReviewUI();
  }

  function openTeacher() {
    renderWebhookStatus();
    applyLockUI();
    updateTeacherLockUI();
    syncOptionUI();
    openOverlay('#teacherOverlay', '#btnCloseTeacher');
  }

  /* ============================================================
     📲 v1.5.4 앱으로 설치하기 (PWA)
     - 설치된 앱(standalone)으로 열면 배너를 절대 띄우지 않는다.
     - 안드로이드 크롬 · 데스크톱 크롬/엣지: beforeinstallprompt 가 오면 배너 표시 → 누르면 설치 창
     - 아이폰 · 아이패드 Safari: 배너 표시 → 누르면 [공유] → [홈 화면에 추가] 2단계 안내
     - 카톡 · 인스타 · 네이버 등 인앱 브라우저: Chrome/Safari 로 열라는 안내 + 주소 복사
     ============================================================ */
  var INSTALL = {
    ssDismissed: 'alevel-echo:install-dismissed:v1',   // 이번 세션(탭)에서 닫기
    ssInstalled: 'alevel-echo:install-done:v1'          // 이번 세션에서 설치 완료(appinstalled)
  };
  var install = {
    ready: false,
    platform: 'unknown',   // standalone | ios | ios-other | inapp | android | desktop
    deferred: null,        // BeforeInstallPromptEvent (설치 창은 한 번만 쓸 수 있다)
    shown: false,
    installed: false
  };

  /** 설치된 앱(독립 화면)으로 실행 중인가 — 하나라도 참이면 배너·설치 버튼은 영원히 숨김 */
  function isStandaloneMode() {
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
      if (window.matchMedia && window.matchMedia('(display-mode: fullscreen)').matches) return true;
    } catch (e) { /* noop */ }
    if (window.navigator.standalone === true) return true;                       // iOS Safari 홈 화면 앱
    if (document.referrer && String(document.referrer).indexOf('android-app://') === 0) return true;
    return false;
  }

  /** 기기·브라우저 종류 — 배너 문구와 버튼 동작을 고른다 */
  function detectInstallPlatform() {
    var ua = String(navigator.userAgent || '');
    var isIOS = /iPad|iPhone|iPod/i.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1 && /Safari/i.test(ua));
    // 카톡 · 인스타 · 네이버 · 페이스북 · 라인 · 밴드 · 틱톡 · X · 스레드 · 안드로이드 웹뷰(wv)
    var inApp = /KAKAOTALK|Instagram|NAVER\(inapp|NAVER inapp|FBAN|FBAV|Line\/|Band\/|Snapchat|TikTok|Twitter|Threads|DaumApps|Everytime|;\s*wv\)/i.test(ua);
    if (inApp) return 'inapp';
    if (isIOS) {
      // 아이폰의 Safari 가 아닌 다른 브라우저(크롬·파이어폭스·엣지 등)는 홈 화면 추가 메뉴가 달라 Safari 를 안내
      if (/CriOS|FxiOS|EdgiOS|OPiOS|Whale|DuckDuckGo/i.test(ua)) return 'ios-other';
      return 'ios';
    }
    if (/Android/i.test(ua)) return 'android';
    return 'desktop';
  }

  function installBlockedThisSession() {
    return ssGet(INSTALL.ssDismissed, false) === true || ssGet(INSTALL.ssInstalled, false) === true;
  }

  function showInstallBanner() {
    if (isStandaloneMode() || install.installed || installBlockedThisSession()) { hideInstallBanner(); return; }
    var el = $('#installBanner');
    if (!el) return;
    el.hidden = false;
    install.shown = true;
    debug.events.push({ t: Date.now(), e: 'install:banner-shown', platform: install.platform });
  }

  function hideInstallBanner() {
    var el = $('#installBanner');
    if (el) el.hidden = true;
    install.shown = false;
  }

  function openInstallGuide() {
    var iosGuide = $('#installIosGuide'), inAppGuide = $('#installInAppGuide');
    var title = $('#installGuideTitle');
    if (install.platform === 'ios') {
      if (iosGuide) iosGuide.hidden = false;
      if (inAppGuide) inAppGuide.hidden = true;
      if (title) title.textContent = '아이폰·아이패드 앱으로 설치하기';
    } else {
      if (iosGuide) iosGuide.hidden = true;
      if (inAppGuide) inAppGuide.hidden = false;
      if (title) title.textContent = '이 앱 안에서는 설치할 수 없어요';
      var lead = $('#installInAppLead');
      var browsers = $('#installInAppBrowsers');
      if (install.platform === 'ios-other') {
        if (lead) lead.textContent = '지금 브라우저에서는 홈 화면에 추가가 안 돼요. Safari로 열어 주세요.';
        if (browsers) browsers.hidden = true;
      } else {
        if (lead) lead.textContent = '카톡·인스타 같은 앱 안에서는 마이크와 설치가 막혀 있어요.';
        if (browsers) browsers.hidden = false;
      }
      var urlEl = $('#installGuideUrl');
      if (urlEl) urlEl.textContent = location.href;
    }
    openOverlay('#installGuideOverlay', '#btnCloseInstallGuide');
    debug.events.push({ t: Date.now(), e: 'install:guide-open', platform: install.platform });
  }

  function onInstallClick() {
    if (isStandaloneMode()) { hideInstallBanner(); return; }
    if (install.platform === 'ios' || install.platform === 'inapp' || install.platform === 'ios-other') {
      openInstallGuide();
      return;
    }
    if (install.deferred && typeof install.deferred.prompt === 'function') {
      var ev = install.deferred;
      install.deferred = null;                       // 프롬프트는 한 번만 쓸 수 있다
      try { ev.prompt(); } catch (err) { showToast('설치 창을 열지 못했어요'); return; }
      debug.events.push({ t: Date.now(), e: 'install:prompt' });
      var choice = ev.userChoice;
      if (choice && typeof choice.then === 'function') {
        choice.then(function (res) {
          var outcome = (res && res.outcome) ? res.outcome : '';
          debug.events.push({ t: Date.now(), e: 'install:choice', outcome: outcome });
          if (outcome === 'accepted') {
            install.installed = true;
            ssSet(INSTALL.ssInstalled, true);
            hideInstallBanner();
          }
        }, function () { /* noop */ });
      }
      return;
    }
    showToast('브라우저 메뉴의 ‘앱 설치’ 또는 ‘홈 화면에 추가’를 이용해 주세요');
  }

  /* beforeinstallprompt 는 페이지 로드 직후 아주 일찍 올 수도 있어 스크립트 실행 즉시 잡는다 */
  function onBeforeInstallPrompt(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();   // 브라우저 기본 미니 안내줄 대신 우리 배너로
    if (!install.ready) initInstall();
    if (isStandaloneMode()) { install.platform = 'standalone'; hideInstallBanner(); return; }
    if (install.platform === 'standalone' || install.platform === 'ios' || install.platform === 'ios-other' || install.platform === 'inapp') {
      return;   // 아이폰·인앱 브라우저는 자체 안내를 쓴다
    }
    install.deferred = e;
    debug.events.push({ t: Date.now(), e: 'install:prompt-available', platform: install.platform });
    showInstallBanner();
  }

  function onAppInstalled() {
    install.installed = true;
    install.deferred = null;
    ssSet(INSTALL.ssInstalled, true);
    hideInstallBanner();
    if ($('#installGuideOverlay') && !$('#installGuideOverlay').hidden) closeOverlay('#installGuideOverlay');
    debug.events.push({ t: Date.now(), e: 'install:appinstalled' });
  }

  function initInstall() {
    if (install.ready) return;
    install.ready = true;

    // 1) 설치된 앱(standalone)으로 실행 중 → 배너는 절대 표시하지 않는다 · SW 등록만
    if (isStandaloneMode()) {
      install.platform = 'standalone';
      hideInstallBanner();
      try {
        var mq = window.matchMedia ? window.matchMedia('(display-mode: standalone)') : null;
        if (mq && mq.addEventListener) mq.addEventListener('change', function (ev) {
          if (ev && ev.matches) { install.platform = 'standalone'; hideInstallBanner(); }
        });
      } catch (e) { /* noop */ }
      registerEchoServiceWorker();
      return;
    }

    install.platform = detectInstallPlatform();
    var desc = $('#installBannerDesc');
    if (install.platform === 'ios') {
      if (desc) desc.textContent = 'Safari [공유] → [홈 화면에 추가]로 설치해요';
      showInstallBanner();
    } else if (install.platform === 'inapp' || install.platform === 'ios-other') {
      if (desc) desc.textContent = 'Chrome(안드로이드) / Safari(아이폰)로 열어 주세요';
      showInstallBanner();
    } else {
      // 안드로이드 · 데스크톱: beforeinstallprompt 가 와야만 배너 표시 (안 오면 숨김 유지)
      if (desc) desc.textContent = '홈 화면에 추가하면 다음부터 앱처럼 열려요';
      hideInstallBanner();
    }
    registerEchoServiceWorker();
  }

  /** v1.5.4: 최소 통과형 Service Worker(sw.js) 등록 — PWA 설치 자격용 · 캐시 없음 */
  function registerEchoServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' && location.protocol !== 'http:') return;
    try {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).then(function (reg) {
        debug.events.push({ t: Date.now(), e: 'sw:registered', scope: reg && reg.scope ? reg.scope : '' });
      }).catch(function (err) {
        debug.events.push({ t: Date.now(), e: 'sw:failed', message: String((err && err.message) || err) });
      });
    } catch (e) { /* noop */ }
  }

  window.__echo.install = {
    state: install,
    platform: function () { return install.platform; },
    isStandalone: isStandaloneMode,
    show: showInstallBanner,
    hide: hideInstallBanner
  };

  /* ============================================================
     🎨 v1.5.5 첫 실행 스플래시 (레드 글래스 · 음파)
     - 한 세션(sessionStorage)에 한 번만 — 이미 봤으면 즉시 숨김
     - pointer-events: none → 사용자 조작을 절대 막지 않는다
     - 약 0.85초 뒤 페이드아웃(0.42초) 후 hidden
     - prefers-reduced-motion: reduce → 움직임 없이 짧게 보여주고 바로 숨김
     ============================================================ */
  var SPLASH = {
    ssSeen: 'alevel-echo:splash-seen:v1',
    fadeAt: 850,          // 정상: 페이드아웃 시작
    hideAt: 1300,         // 정상: hidden 완료
    reduceFadeAt: 350,    // 감소된 움직임: 짧게 보여주고
    reduceHideAt: 420     //                    바로 숨김
  };
  var splash = { shown: false, timers: [] };

  function splashOverlay() { return $('#splashOverlay'); }

  function hideSplash(instant) {
    var el = splashOverlay();
    splash.timers.forEach(clearTimeout); splash.timers = [];
    if (!el) return;
    if (instant) {
      el.hidden = true; el.classList.remove('out');
    } else {
      el.classList.add('out');
      splash.timers.push(setTimeout(function () { el.hidden = true; }, 460));
    }
    splash.shown = false;
  }

  function initSplash() {
    var el = splashOverlay();
    if (!el) return;
    var seen = false;
    try { seen = sessionStorage.getItem(SPLASH.ssSeen) === '1'; } catch (e) { /* noop */ }
    if (seen || document.documentElement.classList.contains('splash-skip') || el.hidden) {
      hideSplash(true);
      return;
    }
    try { sessionStorage.setItem(SPLASH.ssSeen, '1'); } catch (e) { /* noop */ }
    var reduced = false;
    try { reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { /* noop */ }
    splash.shown = true;
    debug.events.push({ t: Date.now(), e: 'splash:shown', reduced: reduced });
    splash.timers.push(setTimeout(function () {
      var o = splashOverlay(); if (o) o.classList.add('out');
    }, reduced ? SPLASH.reduceFadeAt : SPLASH.fadeAt));
    splash.timers.push(setTimeout(function () {
      var o = splashOverlay(); if (o) o.hidden = true;
      splash.shown = false;
      splash.timers = [];
      debug.events.push({ t: Date.now(), e: 'splash:hidden' });
    }, reduced ? SPLASH.reduceHideAt : SPLASH.hideAt));
  }

  window.__echo.splash = {
    isShown: function () { return splash.shown; },
    hide: function () { hideSplash(false); },
    fadeAt: SPLASH.fadeAt,
    hideAt: SPLASH.hideAt
  };

  /* ============================================================
     초기화
     ============================================================ */
  function boot() {
    initSplash();
    loadSettings();
    state.teacherUnlocked = isTeacherUnlocked();
    debug.teacher.unlocked = state.teacherUnlocked;
    restoreStudentSession();
    bindEvents();
    initInstall();
    syncOptionUI();
    updateTeacherLockUI();
    syncCodeField();
    var mkSaved = lsGet(LS.makeup, null);
    if (mkSaved && mkSaved.savedOn === todayISO()) state.makeupDoneToday = true;
    applyLockUI();

    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.getVoices(); window.speechSynthesis.onvoiceschanged = loadVoices; } catch (e) { /* noop */ }
    }

    // v1.4.0 : GAS 버전 확인(?ping=1) 후에만 action=auth/words 를 사용한다 (구버전 GAS에 action 요청 금지)
    gasPing().then(function () {
      state.gas.checked = true;
      syncCodeField();
      var sa = getStudentSession();
      if (state.gas.supportsAuth && sa && sa.code) {
        // 탭 세션 복원 — 다시 한 번 서버 검증(그 사이 퇴원 처리됐으면 즉시 차단)
        return doStudentAuth(sa.name, sa.code).then(function (r) {
          if (!r.ok && r.reason === 'withdrawn') showAuthBlocked(r.message);
        });
      }
    }).then(startBooks);
  }

  function startBooks() {
    fetchBooks().then(function (books) {
      state.books = books;
      loadLast();
      populateBookSelect();
      syncAssignmentBookAfterLoad();
      populateStartDay();
      syncDaysSeg();
      syncDemoButton();

      var info = applyUrlParams();
      reapplyPendingRandomDay();
      if (!isTeacherUnlocked()) state.settings.manual = false;   // URL direct 조작 방어 (이중 확인)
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

  // 📲 v1.5.4: 설치 프롬프트는 로드 직후 아주 일찍 올 수 있어 스크립트 실행 즉시 잡는다
  window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
  window.addEventListener('appinstalled', onAppInstalled);

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

})();
