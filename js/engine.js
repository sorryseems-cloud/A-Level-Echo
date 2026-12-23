/* ============================================================
   A-LEVEL ECHO — engine.js
   화면과 무관한 순수 로직: 발음 판정(정규화·매칭), 범위 계산, 시간/날짜 형식, 배정 매핑.
   브라우저에서는 window.EchoEngine, Node 테스트에서는 module.exports 로 쓴다.
   ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.EchoEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- 동음이의어(같은 발음) 묶음: 기본 판정에서만 허용 ---------- */
  var HOMOPHONES = {
    'advice': 'advise', 'advise': 'advise',
    'principal': 'principle', 'principle': 'principle',
    'their': 'there', 'there': 'there', "they're": 'there',
    'weather': 'whether', 'whether': 'weather',
    'right': 'right', 'write': 'right', 'wright': 'right',
    'whole': 'whole', 'hole': 'whole',
    'hour': 'hour', 'our': 'hour',
    'sun': 'sun', 'son': 'sun',
    'sea': 'sea', 'see': 'sea',
    'wait': 'wait', 'weight': 'wait',
    'flower': 'flower', 'flour': 'flower',
    'one': 'one', 'won': 'one',
    'peace': 'peace', 'piece': 'peace',
    'brake': 'brake', 'break': 'brake',
    'buy': 'buy', 'by': 'buy', 'bye': 'buy',
    'cell': 'cell', 'sell': 'cell',
    'cent': 'cent', 'scent': 'cent', 'sent': 'cent',
    'cite': 'cite', 'site': 'cite', 'sight': 'cite',
    'dear': 'dear', 'deer': 'dear',
    'fair': 'fair', 'fare': 'fair',
    'for': 'for', 'four': 'for',
    'hear': 'hear', 'here': 'hear',
    'knight': 'knight', 'night': 'knight',
    'know': 'know', 'no': 'know',
    'made': 'made', 'maid': 'made',
    'mail': 'mail', 'male': 'mail',
    'main': 'main', 'mane': 'main',
    'meat': 'meat', 'meet': 'meat',
    'pair': 'pair', 'pear': 'pair',
    'plain': 'plain', 'plane': 'plain',
    'road': 'road', 'rode': 'road',
    'sail': 'sail', 'sale': 'sail',
    'steal': 'steal', 'steel': 'steal',
    'tail': 'tail', 'tale': 'tail',
    'threw': 'through', 'through': 'through',
    'vain': 'vain', 'vein': 'vain',
    'weak': 'weak', 'week': 'weak',
    'wood': 'wood', 'would': 'wood'
  };

  /* ---------- 정규화 ---------- */
  function toHalfWidth(s) {
    // 전각 영숫자·기호를 반각으로 (ＡＢＣ → ABC)
    return String(s).replace(/[\uFF01-\uFF5E]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    }).replace(/\u3000/g, ' ');
  }

  function normalizeText(text) {
    var s = toHalfWidth(String(text == null ? '' : text)).toLowerCase();
    s = s.replace(/[\u2018\u2019\u02BC]/g, "'");
    s = s.replace(/[\u201C\u201D]/g, '"');
    s = s.replace(/[^a-z0-9'\s]/g, ' ');   // 문장부호·기호 제거 (~ 포함)
    s = s.replace(/'/g, '');               // 축약형 아포스트로피 제거 (they're → theyre)
    s = s.replace(/\s+/g, ' ').trim();
    return s;
  }

  function tokenize(text, basic) {
    var norm = normalizeText(text);
    if (!norm) return [];
    var toks = norm.split(' ');
    if (basic) {
      toks = toks.map(function (t) { return HOMOPHONES[t] || t; });
    }
    return toks;
  }

  /* ---------- 어형(복수·시제·파생) 비교용 어간 ---------- */
  function baseStem(w) {
    var s = String(w);
    for (var k = 0; k < 2; k++) {
      if (s.length > 4 && /ies$/.test(s)) s = s.slice(0, -3) + 'y';
      else if (s.length > 4 && /(s|sh|ch|x|z|o)es$/.test(s)) s = s.slice(0, -2);
      else if (s.length > 3 && /s$/.test(s) && !/ss$/.test(s)) s = s.slice(0, -1);
      else if (s.length > 5 && /ing$/.test(s)) s = s.slice(0, -3);
      else if (s.length > 4 && /ied$/.test(s)) s = s.slice(0, -3) + 'y';
      else if (s.length > 4 && /ed$/.test(s)) s = s.slice(0, -2);
      else if (s.length > 4 && /ly$/.test(s)) s = s.slice(0, -2);
      else break;
    }
    s = s.replace(/e$/, '');                              // make ↔ making
    s = s.replace(/([bcdfghjklmnpqrstvwxz])\1$/, '$1');  // stopped ↔ stop
    return s;
  }

  function tokenEquals(a, b, basic) {
    if (a === b) return true;
    if (!basic) return false;
    if (a.length < 2 || b.length < 2) return false;
    if (HOMOPHONES[a] && HOMOPHONES[a] === (HOMOPHONES[b] || b)) return true;
    var sa = baseStem(a), sb = baseStem(b);
    if (sa === sb) return true;
    if (sa === b || a === sb) return true;
    return false;
  }

  /** heard 토큰 안에 target 토큰이 순서대로 들어 있는지 (부분 발화·문장 속 단어 허용) */
  function containsInOrder(heard, target, basic) {
    var ti = 0;
    for (var hi = 0; hi < heard.length && ti < target.length; hi++) {
      if (tokenEquals(target[ti], heard[hi], basic)) ti++;
    }
    return ti === target.length;
  }

  function arrayEquals(a, b, basic) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (!tokenEquals(a[i], b[i], basic)) return false;
    return true;
  }

  /**
   * 발음 판정.
   * @param {string} target 목표 단어(또는 구)
   * @param {string} heard  STT가 들린 대로 적은 텍스트
   * @param {"basic"|"strict"} mode
   * @returns {boolean}
   */
  function isMatch(target, heard, mode) {
    var basic = mode !== 'strict';
    var t = tokenize(target, basic);
    var h = tokenize(heard, basic);
    if (!t.length || !h.length) return false;

    // 1) 전체 일치
    if (arrayEquals(t, h, basic)) return true;

    if (!basic) {
      // 엄격: 전체가 정확히 같아야 한다 (문장부호·대소문자만 무시)
      return false;
    }

    // 2) 기본: 들린 말 안에 목표 단어(구)가 순서대로 들어 있으면 통과
    if (t.length === 1) {
      // 한 단어 목표는 heard 토큰 하나와만 비교 (page ≠ age)
      for (var i = 0; i < h.length; i++) if (tokenEquals(t[0], h[i], true)) return true;
      return false;
    }
    return containsInOrder(h, t, true);
  }

  /* ---------- 범위 · 세션 단어 ---------- */
  function clampInt(v, min, max) {
    v = parseInt(v, 10);
    if (isNaN(v)) return min;
    return Math.max(min, Math.min(max, v));
  }

  function maxDayOf(words) {
    var m = 0;
    for (var i = 0; i < words.length; i++) if (words[i].day > m) m = words[i].day;
    return m;
  }

  /**
   * 세션 단어 목록을 뽑는다.
   * @param {Array} allWords 전체 단어
   * @param {number} startDay
   * @param {number} dayCount 5 | 10
   * @param {boolean} demo true면 startDay의 첫 demoCount단어만 (기본 3)
   * @param {number} [demoCount] 시범 모드 단어 수 (1~10, 기본 3)
   */
  function buildSessionWords(allWords, startDay, dayCount, demo, demoCount) {
    var maxDay = maxDayOf(allWords);
    var start = clampInt(startDay, 1, Math.max(1, maxDay));
    var picked = [];
    if (demo) {
      var n = parseInt(demoCount, 10);
      if (isNaN(n) || n < 1) n = 3;
      if (n > 10) n = 10;
      var dayWords = allWords.filter(function (w) { return w.day === start; })
        .sort(function (a, b) { return a.num - b.num; });
      picked = dayWords.slice(0, n);
      return { words: picked, startDay: start, endDay: start, requestedDays: 1, demo: true, demoCount: n, rangeLabel: 'DAY ' + start + ' 시범 ' + n + '단어' };
    }
    var count = Math.max(1, parseInt(dayCount, 10) || 1);
    var endRaw = start + count - 1;
    var wrapped = endRaw > maxDay;
    var end = wrapped ? (endRaw - maxDay) : endRaw;
    if (wrapped) {
      // 책 끝을 넘으면 1부터 순환 회독 (예: 총 40 DAY · DAY 35부터 10DAY → DAY 35~40 / DAY 1~4)
      picked = allWords.filter(function (w) { return w.day >= start || w.day <= end; });
      picked.sort(function (a, b) {
        var ka = a.day >= start ? a.day : a.day + maxDay;
        var kb = b.day >= start ? b.day : b.day + maxDay;
        return (ka - kb) || (a.num - b.num);
      });
    } else {
      picked = allWords.filter(function (w) { return w.day >= start && w.day <= end; })
        .sort(function (a, b) { return (a.day - b.day) || (a.num - b.num); });
    }
    var label;
    if (!wrapped) label = start === end ? ('DAY ' + start) : ('DAY ' + start + '~' + end);
    else label = 'DAY ' + start + '~' + maxDay + ' / DAY 1~' + end;
    return {
      words: picked, startDay: start, endDay: end, requestedDays: count, demo: false, wrapped: wrapped,
      rangeLabel: label
    };
  }

  /* ---------- 시간 · 날짜 ---------- */
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function formatDuration(ms) {
    var totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
    var mm = Math.floor(totalSec / 60);
    var ss = totalSec % 60;
    return pad2(mm) + ':' + pad2(ss);
  }

  function dateShort(d) {
    d = d || new Date();
    return (d.getMonth() + 1) + '/' + d.getDate();
  }

  function dateISO(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function resultLine(d, rangeLabel, ms) {
    return dateShort(d) + ' ' + rangeLabel + ' ' + formatDuration(ms);
  }

  /* ---------- 랜덤 N개 ---------- */
  function pickRandom(arr, n, rng) {
    rng = rng || Math.random;
    var copy = arr.slice();
    var out = [];
    while (copy.length && out.length < n) {
      var i = Math.floor(rng() * copy.length) % copy.length;
      out.push(copy.splice(i, 1)[0]);
    }
    return out;
  }

  /* ---------- [에코] 학생배정 → 교재 매핑 ---------- */
  function key(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/[\s()\[\]_\-·]/g, '');
  }

  function resolveBook(books, bookName, versionName) {
    if (!books || !books.length) return null;
    var kb = key(bookName);
    var kv = key(versionName);
    var pool = books.filter(function (b) { return key(b.book) === kb; });
    if (!pool.length) return null;
    if (!kv) return pool[0];

    var exact = pool.find(function (b) { return key(b.version) === kv; });
    if (exact) return exact;

    // 버전 표기 관대 매칭: '신판(26개정)' ↔ '26개정', '구판(2019)' ↔ '2019'
    var num = (kv.match(/\d{2,4}/) || [null])[0];
    if (num) {
      var byNum = pool.find(function (b) { return key(b.version).indexOf(num) !== -1; });
      if (byNum) return byNum;
    }
    // '기타' 등 판본 불명: 후보가 하나뿐이면 그 교재
    if ((kv === key('기타') || kv === '') && pool.length === 1) return pool[0];
    if (kv === key('기타') && pool.length > 1) {
      // 판본이 '기타'면 기본(신판/최신) 후보 우선
      var modern = pool.find(function (b) { return b.version.indexOf('신판') !== -1; });
      if (modern) return modern;
    }
    return null;
  }

  /* ---------- URL 파라미터용 교재 찾기 ---------- */
  function findBookByIdOrName(books, text) {
    if (!books || !text) return null;
    var kt = key(text);
    var byId = books.find(function (b) { return key(b.id) === kt; });
    if (byId) return byId;
    // "고등 수능2000 신판 26개정" 같은 느슨한 표기
    var pool = books.filter(function (b) { return kt.indexOf(key(b.book)) !== -1; });
    if (!pool.length) return null;
    if (pool.length === 1) return pool[0];
    var withNum = pool.find(function (b) {
      var nums = key(b.version).match(/\d{2,4}/);
      return nums && kt.indexOf(nums[0]) !== -1;
    });
    if (withNum) return withNum;
    return pool.find(function (b) { return b.version.indexOf('신판') !== -1; }) || pool[0];
  }

  return {
    HOMOPHONES: HOMOPHONES,
    normalizeText: normalizeText,
    tokenize: tokenize,
    baseStem: baseStem,
    tokenEquals: tokenEquals,
    isMatch: isMatch,
    buildSessionWords: buildSessionWords,
    clampInt: clampInt,
    maxDayOf: maxDayOf,
    formatDuration: formatDuration,
    dateShort: dateShort,
    dateISO: dateISO,
    resultLine: resultLine,
    pickRandom: pickRandom,
    resolveBook: resolveBook,
    findBookByIdOrName: findBookByIdOrName,
    key: key
  };
});
