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

  /* ---------- 근사(음운) 발음 매칭 — basic 전용 (v1.5.0) ----------
     한국 학생의 발음(ㄹ/ㄴ·L/R 혼동, F↔P, B↔V, T↔D, C↔K, 모음 뭉침, 받침 탈락)과
     STT가 비슷하게 적은 형태(fuck↔focus, school↔scold, shall↔social …)를 너그럽게 받는다.
       · 철자 → 음소 계열열: 모음은 모두 V, 자음은 계열 기호(P,B,T,K,S,C,L,N,M,J,W,H)
       · 가중 편집거리(×2): 모음 교체·삽입·탈락 1 / 자음 삽입·탈락 2(허용된 자리만) / 다른 계열 자음 교체 불가
         - 자음 탈락: 어말 자음(S,T,K,P,L,N,B) · 유음 L/R · 마찰음 S 만
         - 자음 삽입: 들린 말의 어말 S/T/L 만 (focus→focuss, scold→scolds, social→soshall)
       · 첫 음소 계열이 다르면 거부(page↔age, income↔come)
       · 아나그램 거부(quiet↔quite)
       · 목표가 모음으로 끝나는데 들린 말이 자음으로 끝나면 거부(apple↔app, banana↔banan)
       · 교재의 다른 단어로 정확히 들린 경우(lexicon)는 근사 매칭하지 않는다 (tokenEquals에서 차단)
       · 최소대립쌍(STRICT_PAIRS)은 근사 매칭 금지 */
  var STRICT_PAIRS = {
    'age|page': 1, 'page|age': 1,
    'approach|reproach': 1, 'reproach|approach': 1,
    'ship|sheep': 1, 'sheep|ship': 1,
    'quiet|quite': 1, 'quite|quiet': 1,
    'accept|except': 1, 'except|accept': 1,
    'facial|social': 1, 'social|facial': 1,
    'famous|focus': 1, 'focus|famous': 1
  };
  var PHONE_DROP_FINAL = { S: 1, T: 1, K: 1, P: 1, L: 1, N: 1, B: 1 };
  var PHONE_ADD_FINAL = { S: 1, T: 1, L: 1 };
  // 한국 학생이 섞어 쓰는 인접 음소 계열(교체 비용 1로 허용)
  var PHONE_CONFUSE = {
    K: { S: 1, J: 1 },          // c의 경음/연음(accept→akkept), g/k(aboriginal→aborikinal)
    S: { K: 1 },
    J: { K: 1 },
    P: { B: 1 },                // ㅂ/ㅍ (p↔b)
    B: { P: 1 }
  };
  var PHONO_INF = 99;

  /** 철자 → 음소 계열 토큰열 */
  function phoneticSeq(word) {
    var s = String(word == null ? '' : word).toLowerCase().replace(/[^a-z]/g, '');
    var out = [], i = 0, n = s.length;
    function isV(ch) { return ch === 'a' || ch === 'e' || ch === 'i' || ch === 'o' || ch === 'u' || ch === 'y'; }
    while (i < n) {
      var tri = s.substr(i, 3), two = s.substr(i, 2), c = s.charAt(i);
      var c2 = i + 1 < n ? s.charAt(i + 1) : '';
      var c3 = i + 2 < n ? s.charAt(i + 2) : '';
      if (tri === 'sch') { out.push('S', 'K'); i += 3; continue; }
      if (tri === 'tch') { out.push('C'); i += 3; continue; }
      if (tri === 'dge') { out.push('J'); i += 3; continue; }
      if (tri === 'igh') { out.push('V'); i += 3; continue; }
      if (two === 'ti' && isV(c3)) { out.push('S'); i += 2; continue; }
      if (two === 'ci' && isV(c3)) { out.push('S'); i += 2; continue; }
      if (two === 'sh') { out.push('S'); i += 2; continue; }
      if (two === 'ch') { out.push('C'); i += 2; continue; }
      if (two === 'th') { out.push('T'); i += 2; continue; }
      if (two === 'ph') { out.push('P'); i += 2; continue; }
      if (two === 'wh') { out.push('W'); i += 2; continue; }
      if (two === 'ck') { out.push('K'); i += 2; continue; }
      if (two === 'qu') { out.push('K', 'W'); i += 2; continue; }
      if (two === 'ng') { out.push('N'); i += 2; continue; }
      if (two === 'gh') { i += 2; continue; }
      if ((two === 'kn' || two === 'gn') && i === 0) { out.push('N'); i += 2; continue; }
      if (two === 'wr' && i === 0) { out.push('L'); i += 2; continue; }
      if (two === 'mb' && i + 2 === n) { out.push('M'); i += 2; continue; }
      if (two === 'bt' && i + 2 === n) { out.push('T'); i += 2; continue; }
      if (two === 'mn' && i + 2 === n) { out.push('M'); i += 2; continue; }
      if (isV(c)) { out.push('V'); i += 1; continue; }
      if (c === 'p' || c === 'f') out.push('P');
      else if (c === 'b' || c === 'v') out.push('B');
      else if (c === 't' || c === 'd') out.push('T');
      else if (c === 'k' || c === 'q') out.push('K');
      else if (c === 'c') out.push((c2 === 'e' || c2 === 'i' || c2 === 'y') ? 'S' : 'K');
      else if (c === 'x') { out.push('K', 'S'); }
      else if (c === 's' || c === 'z') out.push('S');
      else if (c === 'l' || c === 'r') out.push('L');
      else if (c === 'n') out.push('N');
      else if (c === 'm') out.push('M');
      else if (c === 'j') out.push('J');
      else if (c === 'g') out.push((c2 === 'e' || c2 === 'i' || c2 === 'y') ? 'J' : 'K');
      else if (c === 'h') out.push('H');
      else if (c === 'w') out.push('W');
      else out.push('?');
      i += 1;
    }
    return out;
  }

  /** 음소 계열열 가중 편집거리 (제한된 연산만 허용) */
  function phonoDist(a, b) {
    var la = a.length, lb = b.length;
    if (Math.abs(la - lb) > 5) return PHONO_INF;
    var prev = new Array(lb + 1), cur, i, j;
    prev[0] = 0;
    for (j = 1; j <= lb; j++) {
      var bj = b[j - 1];
      var addb = bj === 'V' ? 1 : ((j === lb && PHONE_ADD_FINAL[bj]) ? 2 : PHONO_INF);
      prev[j] = prev[j - 1] + addb;
      if (prev[j] > PHONO_INF) prev[j] = PHONO_INF;
    }
    for (i = 1; i <= la; i++) {
      var ai = a[i - 1];
      var del;
      if (ai === 'V') del = 1;
      else if ((i === la && PHONE_DROP_FINAL[ai]) || ai === 'L' || ai === 'S') del = 2;
      else del = PHONO_INF;
      cur = new Array(lb + 1);
      cur[0] = prev[0] + del;
      if (cur[0] > PHONO_INF) cur[0] = PHONO_INF;
      for (j = 1; j <= lb; j++) {
        var bjj = b[j - 1];
        var sc;
        if (ai === bjj) sc = 0;
        else if (ai === 'V' && bjj === 'V') sc = 1;
        else if (PHONE_CONFUSE[ai] && PHONE_CONFUSE[ai][bjj]) sc = 1;
        else sc = PHONO_INF;
        var addj = bjj === 'V' ? 1 : ((j === lb && PHONE_ADD_FINAL[bjj]) ? 2 : PHONO_INF);
        var v1 = prev[j] + del;
        var v2 = cur[j - 1] + addj;
        var v3 = prev[j - 1] + sc;
        var m = v1 < v2 ? v1 : v2;
        if (v3 < m) m = v3;
        cur[j] = m > PHONO_INF ? PHONO_INF : m;
      }
      prev = cur;
    }
    return prev[lb];
  }

  function sortedLetters(w) {
    return String(w).split('').sort().join('');
  }

  function wordVowelCons(seq) {
    var v = 0;
    for (var i = 0; i < seq.length; i++) if (seq[i] === 'V') v++;
    return { v: v, c: seq.length - v };
  }

  /* ---------- 쪼개진 인식(v1.5.1) — 한 단어가 2개 이상 토큰으로 쪼개져 인식된 경우 ----------
     discover ← this cover / dis cover / the scover (d·t ↔ th 는 phoneticSeq 에서 모두 T)
       · basic 전용 · 목표는 한 토큰(단어) · 들린 쪽은 2토큰 이상의 '이웃한 토큰 뭉치'
       · 공백을 지운 뭉치의 음소 계열열이 목표 단어와 '정확히' 같을 때만 통과(편집거리 0)
         — 한 글자라도 다르면 거부: cover · this · recover · go over · set up …
       · 뭉친 철자가 교재의 '다른 단어'면 거부(lexicon). 목표와 같은 철자(dis+cover)는 허용
         — 조각 각각이 교재 단어(this·cover)여도 된다: 쪼개진 경우이므로 조각 단위 차단은 하지 않는다
       · STRICT_PAIRS(최소대립쌍)·아나그램(다른 철자 같은 글자) 거부 */
  var SPLIT_MAX_TOKENS = 4;     // dis·c·o·ver 처럼 잘게 쪼개진 경우까지
  var SPLIT_LEN_SLACK = 3;      // 뭉친 철자 길이 허용 오차(th↔d, ph↔f, x→ks …)

  /** v1.5.3: 분할 경계에서 같은 글자가 겹쳐 늘어난 철자만 줄이면 target 과 같아지는지
      ill legal → joined "illlegal" → "illegal" ✓ (겹친 l 3개 → 2개) · apple ← aple ✗ (겹침이 적으면 늘려야 하므로 불일치) */
  function collapseExtraRuns(joined, target) {
    if (!joined || !target || joined.length <= target.length) return false;
    var i = 0, j = 0, n = joined.length, m = target.length;
    while (i < n && j < m) {
      if (joined.charAt(i) !== target.charAt(j)) return false;
      var ri = i; while (ri < n && joined.charAt(ri) === joined.charAt(i)) ri++;
      var rj = j; while (rj < m && target.charAt(rj) === target.charAt(j)) rj++;
      if (ri - i < rj - j) return false;
      i = ri; j = rj;
    }
    return i === n && j === m;
  }

  /** 들린 토큰 start 위치에서 시작해 목표 단어와 '정확히' 음운 동치인 토큰 뭉치 길이(2~4). 없으면 0
      targetToken·heardTokens 는 basic 동음이의 매핑 전의 '원 철자' 토큰을 넘긴다
      (매핑이 철자를 바꿔 공백 제거 비교가 틀어지는 것 방지 — 예: air plane 의 plane→plain) */
  function splitSpanMatch(targetToken, heardTokens, start, lex) {
    if (!targetToken || targetToken.length < 3 || !/^[a-z]+$/.test(targetToken)) return 0;
    var pt = phoneticSeq(targetToken);
    if (!pt.length) return 0;
    var n = heardTokens.length;
    var joined = '';
    for (var j = start; j < n && (j - start) < SPLIT_MAX_TOKENS; j++) {
      var tk = heardTokens[j];
      if (!tk || !/^[a-z]+$/.test(tk)) break;
      joined += tk;
      if (j === start) continue;
      if (joined.length > targetToken.length + SPLIT_LEN_SLACK) break;
      if (joined.length < targetToken.length - SPLIT_LEN_SLACK) continue;
      if (joined === targetToken) return j - start + 1;
      if ((HOMOPHONES[joined] || joined) === (HOMOPHONES[targetToken] || targetToken)) return j - start + 1;   // break ← br eak (동음이의 표기)
      if (STRICT_PAIRS[targetToken + '|' + joined] || STRICT_PAIRS[joined + '|' + targetToken]) continue;
      if (lex && lex[joined]) continue;
      if (sortedLetters(targetToken) === sortedLetters(joined)) continue;
      // v1.5.3: 분할 경계에서 같은 자음이 겹쳐 늘어난 누적 철자 (ill legal · I'll legal → illlegal = illegal)
      if (collapseExtraRuns(joined, targetToken)) {
        if (lex && lexiconHasOtherPhoneWord(lex, phoneticSeq(targetToken), targetToken)) continue;
        return j - start + 1;
      }
      var pj = phoneticSeq(joined);
      if (pj.length !== pt.length) continue;
      var same = true;
      for (var k = 0; k < pt.length; k++) { if (pt[k] !== pj[k]) { same = false; break; } }
      if (!same) continue;
      if (lex && lexiconHasOtherPhoneWord(lex, pj, targetToken)) continue;
      return j - start + 1;
    }
    return 0;
  }

  /** lexicon 안에 같은 음소 계열열을 가진 '다른' 교재 단어가 있는지
      (v1.5.1 쪼개진 인식 우회 차단: 같은 소리 다른 교재 단어 adapt ↔ adopt 가 있을 때 athopt 같은 변형 분할 금지) */
  function lexiconHasOtherPhoneWord(lex, phoneArr, targetToken) {
    var idx = lex.__phoneIndex;
    if (!idx) {
      idx = Object.create(null);
      for (var k in lex) {
        if (!Object.prototype.hasOwnProperty.call(lex, k)) continue;
        if (k === '__phoneIndex' || !/^[a-z]+$/.test(k)) continue;
        var pk = phoneticSeq(k).join('');
        if (!idx[pk]) idx[pk] = [];
        idx[pk].push(k);
      }
      try { Object.defineProperty(lex, '__phoneIndex', { value: idx, enumerable: false, configurable: true }); }
      catch (e) { lex.__phoneIndex = idx; }
    }
    var arr = idx[phoneArr.join('')];
    if (!arr) return false;
    for (var i = 0; i < arr.length; i++) if (arr[i] !== targetToken) return true;
    return false;
  }

  /** 근사(음운) 매칭: strict/lexicon 규칙과 무관한 순수 음운 비교 */
  function fuzzyTokenEquals(a, b) {
    if (a === b) return true;
    if (!a || !b || a.length < 3 || b.length < 3) return false;
    if (STRICT_PAIRS[a + '|' + b]) return false;
    if (sortedLetters(a) === sortedLetters(b)) return false;           // 아나그램(quiet↔quite)
    var pa = phoneticSeq(a), pb = phoneticSeq(b);
    if (!pa.length || !pb.length) return false;
    if (pa[0] !== pb[0]) return false;                               // page↔age, income↔come
    var va = wordVowelCons(pa), vb = wordVowelCons(pb);
    if (Math.abs(va.v - vb.v) > 1 || Math.abs(va.c - vb.c) > 1) return false;
    if (pa[pa.length - 1] === 'V' && pb[pb.length - 1] !== 'V') return false;   // apple↔app, banana↔banan
    return phonoDist(pa, pb) <= 5;
  }

  function sortedLettersKey(a, b) {
    return a < b ? (a + '|' + b) : (b + '|' + a);
  }


  function tokenEquals(a, b, basic, lex) {
    if (a === b) return true;
    if (!basic) return false;
    if (a.length < 2 || b.length < 2) return false;
    if (HOMOPHONES[a] && HOMOPHONES[a] === (HOMOPHONES[b] || b)) return true;
    var sa = baseStem(a), sb = baseStem(b);
    if (sa === sb) return true;
    if (sa === b || a === sb) return true;
    if (lex && lex[b]) return false;   // 들린 토큰이 교재의 '다른 단어'로 정확히 들리면 근사 매칭 금지
    return fuzzyTokenEquals(a, b);
  }

  /** 교재 단어 목록 → lexicon(토큰 맵). state.bookData.words 에서 만든다. */
  function buildLexicon(words) {
    var lex = Object.create(null);
    if (!words || !words.length) return lex;
    for (var i = 0; i < words.length; i++) {
      var raw = words[i];
      if (raw && typeof raw === 'object') raw = raw.word;
      var toks = tokenize(raw, false);
      for (var j = 0; j < toks.length; j++) {
        lex[toks[j]] = 1;
        if (HOMOPHONES[toks[j]]) lex[HOMOPHONES[toks[j]]] = 1;   // basic 모드 토큰 매핑(break→brake)도 같은 단어로 취급
      }
    }
    return lex;
  }

  /** heard 토큰 안에 target 토큰이 순서대로 들어 있는지 (부분 발화·문장 속 단어 허용) */
  function containsInOrder(heard, target, basic, lex) {
    var ti = 0;
    for (var hi = 0; hi < heard.length && ti < target.length; hi++) {
      if (tokenEquals(target[ti], heard[hi], basic, lex)) ti++;
    }
    return ti === target.length;
  }

  function arrayEquals(a, b, basic, lex) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (!tokenEquals(a[i], b[i], basic, lex)) return false;
    return true;
  }

  /**
   * 발음 판정.
   * @param {string} target 목표 단어(또는 구)
   * @param {string} heard  STT가 들린 대로 적은 텍스트
   * @param {"basic"|"strict"} mode
   * @param {Object} [lex] buildLexicon() 맵 — basic 근사 매칭에서 '다른 교재 단어' 차단용
   * @returns {boolean}
   */
  function isMatch(target, heard, mode, lex) {
    var basic = mode !== 'strict';
    var t = tokenize(target, basic);
    var h = tokenize(heard, basic);
    if (!t.length || !h.length) return false;

    // 1) 전체 일치
    if (arrayEquals(t, h, basic, lex)) return true;

    if (!basic) {
      // 엄격: 전체가 정확히 같아야 한다 (문장부호·대소문자만 무시)
      return false;
    }

    // 2) 기본: 들린 말 안에 목표 단어(구)가 순서대로 들어 있으면 통과
    if (t.length === 1) {
      // 한 단어 목표는 heard 토큰 하나와 비교 (page ≠ age) — v1.5.1: 여러 토큰으로 쪼개진 경우도 통과
      for (var i = 0; i < h.length; i++) if (tokenEquals(t[0], h[i], true, lex)) return true;
      var tRaw = tokenize(target, false);       // 원 철자 토큰 (쪼개진 인식 비교용)
      var hRaw = tokenize(heard, false);
      for (var si = 0; si < hRaw.length; si++) {
        if (splitSpanMatch(tRaw[0], hRaw, si, lex) > 1) return true;
      }
      return false;
    }
    return containsInOrder(h, t, true, lex);
  }

  /* ---------- 연속 발화: 목표 단어 매칭 횟수 · 세그먼트 카운터 ---------- */
  /** 들린 토큰열에서 목표 토큰열이 매칭된 횟수와 근사 비용(정확할수록 0) */
  function tokenPairCost(t, h, basic, lex) {
    if (t === h) return 0;
    if (HOMOPHONES[t] && HOMOPHONES[t] === (HOMOPHONES[h] || h)) return 0;
    var st = baseStem(t), sh = baseStem(h);
    if (st === sh || st === h || t === sh) return 0;
    if (lex && lex[h]) return 0;
    var d = phonoDist(phoneticSeq(t), phoneticSeq(h));
    return d >= PHONO_INF ? 0 : d;
  }

  function scanMatches(targetTokens, heardTokens, basic, lex, targetRawTokens, heardRawTokens) {
    var count = 0, cost = 0;
    if (!targetTokens.length || !heardTokens.length) return { count: 0, cost: 0 };
    if (targetTokens.length === 1) {
      var t0 = targetTokens[0];
      var t0raw = (targetRawTokens && targetRawTokens.length === 1) ? targetRawTokens[0] : t0;
      var heardRaw = (heardRawTokens && heardRawTokens.length === heardTokens.length) ? heardRawTokens : heardTokens;
      var hi = 0;
      while (hi < heardTokens.length) {
        if (tokenEquals(t0, heardTokens[hi], basic, lex)) {
          count++;
          cost += tokenPairCost(t0, heardTokens[hi], basic, lex);
          hi++;
          continue;
        }
        // v1.5.1: 한 단어가 여러 토큰으로 쪼개져 인식된 경우 (discover ← this cover)
        var span = basic ? splitSpanMatch(t0raw, heardRaw, hi, lex) : 0;
        if (span > 1) {
          count++;
          cost += tokenPairCost(t0raw, heardRaw.slice(hi, hi + span).join(''), basic, lex);
          hi += span;
          continue;
        }
        hi++;
      }
      return { count: count, cost: cost };
    }
    var ti = 0;
    for (var hi = 0; hi < heardTokens.length; hi++) {
      if (tokenEquals(targetTokens[ti], heardTokens[hi], basic, lex)) {
        cost += tokenPairCost(targetTokens[ti], heardTokens[hi], basic, lex);
        ti++;
        if (ti === targetTokens.length) { count++; ti = 0; }
      }
    }
    return { count: count, cost: cost };
  }

  /** 들린 토큰 안에서 목표 토큰열이 몇 번 나왔는지 (한 단어는 토큰 개수, 구는 겹치지 않게 순서대로) */
  function countTokenMatches(targetTokens, heardTokens, basic, lex, targetRawTokens, heardRawTokens) {
    return scanMatches(targetTokens, heardTokens, basic, lex, targetRawTokens, heardRawTokens).count;
  }

  /** 들린 텍스트 안에 목표 단어(또는 구)가 몇 번 나왔는지 — isMatch와 같은 판정 규칙을 그대로 쓴다 */
  function countMatches(target, heard, mode, lex) {
    var basic = mode !== 'strict';
    var t = tokenize(target, basic), h = tokenize(heard, basic);
    if (!basic) return countTokenMatches(t, h, false, lex);
    return countTokenMatches(t, h, true, lex, tokenize(target, false), tokenize(heard, false));
  }

  function tokensAllFrom(prevTokens, tokens, basic, lex, prevRawTokens, tokensRaw) {
    if (!prevTokens.length || !tokens.length) return false;
    var tRaw = (tokensRaw && tokensRaw.length === tokens.length) ? tokensRaw : tokens;
    var pRaw = (prevRawTokens && prevRawTokens.length === prevTokens.length) ? prevRawTokens : prevTokens;
    for (var i = 0; i < tokens.length; i++) {
      var ok = false;
      for (var j = 0; j < prevTokens.length; j++) if (tokenEquals(prevTokens[j], tokens[i], basic, lex)) { ok = true; break; }
      if (!ok && basic) {
        // v1.5.1: 이전 단어가 여러 토큰으로 쪼개져 들어온 잔여 발화(discover ← this cover)도 이전 단어 몫
        for (var p = 0; p < prevTokens.length; p++) {
          var span = splitSpanMatch(pRaw[p], tRaw, i, lex);
          if (span > 1) { i += span - 1; ok = true; break; }
        }
      }
      if (!ok) return false;
    }
    return true;
  }

  /**
   * 연속 음성 인식용 단어 카운터.
   * SpeechRecognition 결과 세그먼트(ev.results[i])마다 이미 카운트한 매칭 횟수(consumed)와
   * 단어 전환 시점의 컷(cuts: 그때까지의 토큰 수)을 추적한다.
   *  - interim이 길어지거나 같은 결과가 다시 배달돼도 이중 카운트하지 않는다.
   *  - 오발음(miss)은 isFinal 시점에, 그 세그먼트에서 유효 매칭이 0건이고
   *    컷 이후 새 발화가 있을 때만 1회 센다.
   *  - completeWord()는 5/5 통과 순간에 호출: 지금까지의 토큰 수를 컷으로 찍어
   *    이후 발화(남은 발음·다음 단어)만 새 단어의 몫으로 남긴다.
   *  - absorb()는 TTS 재생 중 자기 목소리 인식 결과를 버릴 때 호출한다.
   */
  var DUP_FINAL_MS = 450;   // 같은 세그먼트의 final이 이 간격 안에 다시 오면 '재배달'로 보고 무시

  /** v1.5.3: curText 가 prevText 의 '엄격한 토큰 접두 확장'이면 prevText 의 토큰 수, 아니면 0.
      안드로이드 크롬의 누적 정제("apple" → "apple apple" → "apple apple apple") 판별용.
      같은 텍스트(등호)는 확장이 아니다 — 데스크톱·iOS 의 정상 반복(apple, apple, apple)을 접지 않는다. */
  function strictPrefixTokens(prevText, curText) {
    var pt = tokenize(prevText, false);
    var ct = tokenize(curText, false);
    if (!pt.length || ct.length <= pt.length) return 0;
    for (var i = 0; i < pt.length; i++) if (pt[i] !== ct[i]) return 0;
    return pt.length;
  }

  /** v1.5.3: 두 텍스트가 같은 발화의 점진 확정으로 이어지는 관계인지 (한쪽이 다른 쪽의 접두 — 어형·근사 포함)
      단어 전환 뒤 같은 인덱스에 '전혀 다른' 새 발화가 들어온 경우를 가려낸다. */
  function relatedPrefix(prevText, curText, basic, lex) {
    var pt = tokenize(prevText, false), ct = tokenize(curText, false);
    if (!pt.length || !ct.length) return false;
    var n = Math.min(pt.length, ct.length);
    for (var i = 0; i < n; i++) if (!tokenEquals(pt[i], ct[i], basic, lex)) return false;
    return true;
  }

  function createWordCounter() {
    var segs = {};
    var targetTokens = [];
    var targetRawTokens = [];   // v1.5.1: 동음이의 매핑 전 원 철자 토큰 (쪼개진 인식 비교용)
    var prevTokens = [];
    var prevRawTokens = [];
    var basic = true;
    var lexicon = null;     // 교재 단어 맵(buildLexicon) — 근사 매칭에서 '다른 단어' 차단

    function newSeg() {
      return { cuts: {}, toks: {}, consumed: 0, missDone: false, finalSeen: false, finalText: '', finalAt: 0, carry: false, lastText: '', lastAt: 0 };
    }
    function resetSeg(st) {
      st.cuts = {}; st.toks = {}; st.consumed = 0; st.missDone = false;
      st.finalSeen = false; st.finalText = ''; st.finalAt = 0; st.carry = false;
      st.lastText = ''; st.lastAt = 0;
    }
    function getSeg(i) { return segs[i] || (segs[i] = newSeg()); }
    function cleanAlts(alts) {
      var out = [];
      if (!alts) return out;
      for (var k = 0; k < alts.length; k++) {
        var t = String(alts[k] == null ? '' : alts[k]).trim();
        if (t) out.push(t);
      }
      return out;
    }
    function normKey(s) { return normalizeText(s || ''); }

    function reset() { segs = {}; targetTokens = []; targetRawTokens = []; prevTokens = []; prevRawTokens = []; basic = true; }

    function setLexicon(wordsOrMap) {
      if (wordsOrMap === null || wordsOrMap === undefined) { lexicon = null; return; }
      if (typeof wordsOrMap === 'object' && !Array.isArray(wordsOrMap) && !(typeof wordsOrMap.length === 'number' && typeof wordsOrMap.push === 'function')) {
        lexicon = wordsOrMap; return;
      }
      lexicon = buildLexicon(wordsOrMap);
    }
    function getLexicon() { return lexicon; }

    function beginWord(target, mode) {
      basic = mode !== 'strict';
      targetTokens = tokenize(target, basic);
      targetRawTokens = basic ? tokenize(target, false) : targetTokens;
      var keys = Object.keys(segs);
      for (var i = 0; i < keys.length; i++) {
        segs[keys[i]].consumed = 0;
        segs[keys[i]].missDone = false;
      }
    }

    function completeWord() {
      prevTokens = targetTokens.slice();
      prevRawTokens = targetRawTokens.slice();
      var keys = Object.keys(segs);
      for (var i = 0; i < keys.length; i++) {
        var st = segs[keys[i]];
        for (var a in st.toks) if (Object.prototype.hasOwnProperty.call(st.toks, a)) st.cuts[a] = st.toks[a];
        st.consumed = 0;
        st.carry = true;
      }
    }

    /**
     * @param {number} index  ev.results 인덱스
     * @param {string[]} alts  대안 텍스트들 (top 우선)
     * @param {boolean} isFinal
     * @param {number} now
     * @param {number} [segCount]  ev.results.length — 같은 인덱스 재사용(새 발화) 판별용
     */
    function feed(index, alts, isFinal, now, segCount) {
      alts = cleanAlts(alts);
      var tnow = typeof now === 'number' ? now : 0;
      var st = getSeg(index);
      var prevLastText = st.lastText;                      // 이번 발화를 덮어쓰기 전의 직전 텍스트
      st.lastAt = tnow;                                  // 같은 onresult 이벤트는 모든 세그먼트가 같은 now 로 들어온다
      if (alts.length) st.lastText = alts[0];
      // 같은 세그먼트의 확정 결과가 다시 배달돼도 중복 카운트·중복 오발음 없음.
      // 단, Android Chrome continuous 모드는 '같은 인덱스(i)를 여러 발화에 재사용'한다:
      //  - 세그먼트가 마지막(또는 segCount 미지정)이고,
      //  - 직전 final과 간격이 DUP_FINAL_MS보다 크거나 텍스트가 다르면
      //  → 재배달이 아니라 '같은 인덱스의 새 발화'로 보고 새로 센다. (정확히 3회에서 멈추던 버그)
      // v1.5.3: 다만 새 final이 직전 final의 '엄격한 토큰 접두 확장'이면(같은 인덱스 누적 정제)
      //  새 발화가 아니라 같은 발화의 확장이므로 resetSeg·중복 처리 없이 기존 consumed 로 늘어난 몫만 센다.
      if (isFinal && st.finalSeen) {
        var extSame = (st.finalText && alts.length) ? strictPrefixTokens(st.finalText, alts[0]) : 0;
        if (!extSame) {
          var gap = tnow - (st.finalAt || 0);
          var isLast = (typeof segCount !== 'number') || (index >= segCount - 1);
          var rapid = gap >= 0 && gap <= DUP_FINAL_MS;
          var sameText = st.finalText ? (normKey(alts[0] || '') === normKey(st.finalText)) : (alts.length === 0);
          if (!(isLast && (!rapid || !sameText))) {
            return { added: 0, miss: false, matchedText: null, duplicate: true, consumed: st.consumed };
          }
          resetSeg(st);   // 같은 인덱스를 재사용한 새 발화
          st.lastAt = tnow;
          if (alts.length) st.lastText = alts[0];
        }
      }
      // 확정된 뒤 같은 인덱스에 다시 중간 결과가 오면(일부 브라우저의 인덱스 재사용) 새 발화로 본다
      // v1.5.3: 그 interim 이 직전 final 의 '더 긴 접두 확장'이면 같은 발화의 누적 정제 → 이어서 센다.
      if (!isFinal && st.finalSeen) {
        var extInterim = (st.finalText && alts.length) ? strictPrefixTokens(st.finalText, alts[0]) : 0;
        if (!extInterim) {
          resetSeg(st);
          st.lastAt = tnow;
          if (alts.length) st.lastText = alts[0];
        }
      }
      if (!alts.length) {
        if (isFinal) { st.finalSeen = true; st.finalAt = tnow; st.finalText = ''; st.missDone = true; st.toks = {}; }
        return { added: 0, miss: false, matchedText: null, consumed: st.consumed };
      }
      // v1.5.3: 단어 전환(completeWord) 뒤 같은 인덱스에 '전혀 다른' 새 발화가 오면 이전 단어의 컷이
      //  새 발화를 통째로 삼킨다(전환 680ms 중 다음 단어 첫 발화가 잘리던 엣지) → 컷을 버리고 새 발화로 센다.
      if (st.carry && prevLastText && !relatedPrefix(prevLastText, alts[0], basic, lexicon)) {
        resetSeg(st);
        st.lastAt = tnow;
        st.lastText = alts[0];
      }
      // v1.5.3: 새 인덱스(i)가 직전 항목(i-1) 텍스트의 '엄격한 접두 확장'이면
      //  (같은 이벤트에 함께 배달된 안드로이드 크롬 누적 정제) 앞부분은 이미 셈 → 접두에서 나온 매칭 수(base)를
      //  빼고 덧붙은 토큰 몫만 센다. 같은 텍스트(등호)나 별개 발화(데스크톱 표준)는 접지 않는다.
      var contLen = 0, contPrev = null;
      if (index > 0) {
        var pst = segs[index - 1];
        if (pst && pst.lastAt === tnow && pst.lastText) {
          contLen = strictPrefixTokens(pst.lastText, alts[0]);
          if (contLen > 0) contPrev = pst;
        }
      }
      var maxCount = 0, bestText = null, bestCost = 1e9, effAny = [], effAnyRaw = [];
      for (var k = 0; k < alts.length; k++) {
        var toks = tokenize(alts[k], basic);
        var toksRaw = basic ? tokenize(alts[k], false) : toks;
        st.toks[k] = toks.length;
        var cut = st.cuts[k] || 0;
        if (toks.length <= cut) continue;
        var eff = toks.slice(cut);
        var effRaw = toksRaw.slice(cut);
        if (eff.length > effAny.length) { effAny = eff; effAnyRaw = effRaw; }
        var sc = scanMatches(targetTokens, eff, basic, lexicon, targetRawTokens, effRaw);
        var scCount = sc.count;
        if (contLen > 0 && cut === 0 && toks.length > contLen) {
          // 분할 매칭이 접두 경계를 걸칠 수 있으므로(ill legal) 잘라내지 않고 접두 몫만 빼서 센다.
          // 다만 직전 세그먼트에서 컷(cuts)보다 앞이라 실제로 세지 않은 몫(TTS 흡수·단어 전환 잔여)은 빼지 않는다.
          var pcut = Math.min(contLen, (contPrev && contPrev.cuts && contPrev.cuts[k]) || 0);
          var pre = scanMatches(targetTokens, toks.slice(pcut, contLen), basic, lexicon, targetRawTokens, toksRaw.slice(pcut, contLen));
          scCount = Math.max(0, sc.count - pre.count);
        }
        // 같은 횟수면 근사 비용이 더 작은 후보(정확히 일치하는 후보)를 고른다 — top alt가 욕/오타여도 정확 후보를 표시
        if (scCount > maxCount || (scCount === maxCount && scCount > 0 && sc.cost < bestCost)) {
          maxCount = scCount; bestCost = sc.cost; bestText = alts[k];
        }
      }
      var added = Math.max(0, maxCount - st.consumed);
      if (added > 0) st.consumed = maxCount;
      var miss = false;
      if (isFinal) {
        st.finalSeen = true; st.finalAt = tnow; st.finalText = alts[0];
        if (!st.missDone) {
          st.missDone = true;
          if (st.consumed === 0 && effAny.length > 0) {
            // 컷 이전 단어의 잔여 발화만 이어서 들어온 경우는 새 단어 오발음으로 세지 않는다
            var stale = st.carry && tokensAllFrom(prevTokens, effAny, basic, lexicon, prevRawTokens, effAnyRaw);
            if (!stale) miss = true;
          }
        }
      }
      return { added: added, miss: miss, matchedText: bestText, consumed: st.consumed };
    }

    function absorb(index, alts, isFinal, now) {
      alts = cleanAlts(alts);
      var tnow = typeof now === 'number' ? now : 0;
      var st = getSeg(index);
      if (isFinal && st.finalSeen) return;
      if (!isFinal && st.finalSeen) resetSeg(st);
      st.lastAt = tnow;
      if (alts.length) st.lastText = alts[0];
      for (var k = 0; k < alts.length; k++) {
        var len = tokenize(alts[k], basic).length;
        st.toks[k] = len;
        st.cuts[k] = len;
      }
      st.consumed = 0;
      if (isFinal) {
        st.finalSeen = true; st.finalAt = tnow; st.finalText = alts[0] || ''; st.missDone = true;
      }
    }

    function segments() {
      var out = {};
      Object.keys(segs).forEach(function (k) { out[k] = JSON.parse(JSON.stringify(segs[k])); });
      return out;
    }

    return {
      reset: reset,
      setLexicon: setLexicon,
      getLexicon: getLexicon,
      beginWord: beginWord,
      completeWord: completeWord,
      feed: feed,
      absorb: absorb,
      segments: segments
    };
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
   * @param {number} dayCount 1 | 5 | 10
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
    STRICT_PAIRS: STRICT_PAIRS,
    normalizeText: normalizeText,
    tokenize: tokenize,
    baseStem: baseStem,
    tokenEquals: tokenEquals,
    fuzzyTokenEquals: fuzzyTokenEquals,
    splitSpanMatch: splitSpanMatch,
    phoneticSeq: phoneticSeq,
    phonoDist: phonoDist,
    buildLexicon: buildLexicon,
    isMatch: isMatch,
    countTokenMatches: countTokenMatches,
    countMatches: countMatches,
    createWordCounter: createWordCounter,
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
