/* ============================================================
   A-LEVEL ECHO — 설정 파일 (config.js)
   ------------------------------------------------------------
   여기 한 곳만 고치면 됩니다.

   SHEETS_WEBHOOK_URL
     · Google Apps Script 웹앱을 배포하고 받은 URL을 그대로 붙여 넣으세요.
       예) https://script.google.com/macros/s/AKfycb.../exec
     · 비워 두면: 완료 기록은 이 기기(localStorage)에만 저장되고 안내 문구가 표시됩니다.
     · 값을 넣으면: 완료 시 [에코] 기록원본 시트로 JSON이 자동 POST 됩니다.
                   (같은 URL에 ?name=학생이름 으로 GET 하면 [에코] 학생배정을 조회합니다.)
   ------------------------------------------------------------
   배포·연동 방법은 DEPLOY.md 를 보세요.
   ============================================================ */
window.ECHO_CONFIG = {
  // ↓↓↓ Apps Script 웹앱 배포 URL을 여기에 붙여 넣으세요 (비어 있으면 로컬 저장만) ↓↓↓
  SHEETS_WEBHOOK_URL: "https://script.google.com/macros/s/AKfycbyQoAv4c4pYu4JTB99HbeJ6XvjfAxoaWD1umRWH7V97v0O6DZMlaUYmuSAXvtceFu5H/exec",

  // 화면·기록에 표시되는 버전
  APP_VERSION: "1.2.0",

  // 판정 기본값: "basic" (복수·시제·동음이의어 허용) | "strict" (정확히 일치)
  DEFAULT_JUDGMENT: "basic",

  // 원어민 TTS 기본 속도 (0.6 ~ 1.1)
  DEFAULT_TTS_RATE: 0.85,

  // 인앱 확인 콜 규칙 (④ 확인 콜)
  CALL_DURATION_SEC: 120,   // 문제 풀이 제한 시간 (2분)
  CALL_WAIT_SEC: 120,       // 실패 후 재도전 대기 시간 (2분)
  CALL_MAX_ATTEMPTS: 5,     // 하루 최대 도전 횟수
  CALL_TARGET: 5            // 목표 통과 개수 (범위가 짧으면 min(5, 단어수)로 자동 조정)
};
