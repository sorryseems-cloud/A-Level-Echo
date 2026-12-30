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

   SECURITY_STAGE  (v1.4.0 보안 2단계 스위치 — 한 줄만 바꾸면 됩니다)
     · 1 = 1차(전환 중) : GAS가 아직 v1.4.0이 아니면 예전 방식(공개 data/*.json)으로 계속 동작.
                          GAS v1.4.0이 배포되면 자동으로 개인 전용코드 로그인·비공개 단어 API를 사용.
                          (전용코드가 아직 비어 있는 학생은 1단계에서는 예전처럼 입장)
     · 2 = 2단계(최종) : 개인 전용코드 인증을 통과한 재원생만 이용. 단어는 GAS action=words(비공개)
                          에서만 받고, 공개 data/*.json은 사용하지 않습니다.
                          ※ 2로 바꾸기 전에 ① GAS v1.4.0 재배포 ② [에코] 단어데이터 탭 업로드
                            ③ [에코] 학생배정의 전용코드 입력을 먼저 끝내세요. (DEPLOY.md 참고)
     · v1.4.1부터 2 = 최종 운영값 (GAS v1.4.0 배포 확인 후 공개 data/*.json 삭제 완료).

   TEACHER_PIN_HASH
     · 교사용 '수동 테스트 모드' 잠금 해제 PIN의 SHA-256 해시입니다.
       ※ PIN 평문은 이 파일·주석·README 어디에도 적지 마세요.
       ※ PIN을 바꾸려면: sha256sum 으로 새 PIN(4~6자리 숫자)의 해시를 구해 아래 값을 바꾸면 됩니다.
         예) printf '새PIN' | sha256sum
   ------------------------------------------------------------
   배포·연동 방법은 DEPLOY.md 를 보세요.
   ============================================================ */
window.ECHO_CONFIG = {
  // ↓↓↓ Apps Script 웹앱 배포 URL을 여기에 붙여 넣으세요 (비어 있으면 로컬 저장만) ↓↓↓
  SHEETS_WEBHOOK_URL: "https://script.google.com/macros/s/AKfycbyQoAv4c4pYu4JTB99HbeJ6XvjfAxoaWD1umRWH7V97v0O6DZMlaUYmuSAXvtceFu5H/exec",

  // 화면·기록에 표시되는 버전
  APP_VERSION: "1.5.5",

  // v1.5.5: 원장님이 고른 A안(레드 글래스 · 음파) 아이콘으로 홈 화면 아이콘 세트·첫 실행 스플래시·
  //         헤더 아이콘·주요 CTA/배지/마이크 활성 링의 딥 크림슨~루비 톤을 통일. (기능·로직 변경 없음)

  // v1.5.4: '앱으로 설치하기' 버튼(PWA) — sw.js(최소 통과형 Service Worker · 캐시 없음) 등록으로
  //         안드로이드 Chrome 설치 프롬프트(beforeinstallprompt)를 띄우고, 설치된 앱(standalone)으로
  //         열면 배너가 자동으로 사라진다. 아이폰은 [공유] → [홈 화면에 추가] 2단계 안내,
  //         카톡·인스타 등 인앱 브라우저는 Chrome/Safari로 열라는 안내 + 주소 복사.
  //         (설치 UI 로직은 js/app.js·index.html·css/style.css, 스위치는 아래 RANDOM_DAY_TEST_MODE 그대로)

  // v1.5.3: 안드로이드 크롬 누적 정제("apple" → "apple apple" → "apple apple apple")에서 같은 단어를
  //         세 번 읽었는데 다섯 번으로 세지도록 같은 인덱스 확장·새 인덱스 연속 누적을 한 번씩만 센다.
  //         (engine.js createWordCounter · splitSpanMatch — ill legal/I'll legal 같은 분할 인식도 통과)

  // v1.5.1 🎲 랜덤 DAY 테스트 모드 (테스트 기간 전용 스위치)
  //   • true : 로그인(auth)·새로고침·'다시 하기' 때마다 배정 단어장에서 무작위 DAY 1개를 뽑아
  //            오늘 범위를 그 DAY(1 DAY)로 잡는다. (음독 진행 중에는 DAY 고정 · 직전에 뽑은 DAY는 피함)
  //            v1.5.2: 테스트 기간에는 '어제 보충' 카드·버튼과 '이번 주 미완료 N회 · 주말 등원 대상' 안내도 숨긴다.
  //   • false: 시트 배정의 원래 진도(todayStartDay / todayDays) 모드로 즉시 복귀 +
  //            '어제 보충' 카드·버튼·안내와 '이번 주 미완료' 문구가 자동으로 100% 다시 보인다.
  //   ※ 정식 오픈 때 false 로 바꾸고 배포하면 됩니다. (앱 코드 수정 불필요)
  RANDOM_DAY_TEST_MODE: true,

  // v1.4.0 보안 2단계 스위치 (1 = 전환 중 · 2 = 전용코드 인증 + 비공개 단어 전용)
  // v1.4.1: 2 = 최종 운영 (전용코드 인증 + 비공개 단어 API 전용 · 공개 data/*.json 없음)
  SECURITY_STAGE: 2,

  // 교사용 테스트 모드 잠금 해제 PIN (SHA-256 hex, 평문 금지)
  TEACHER_PIN_HASH: "bcb2c2ec064c43eec72ccbd52b3ed7e8744f322cba90b524052902ed3bcfb750",
  TEACHER_PIN_MIN_LEN: 4,
  TEACHER_PIN_MAX_LEN: 6,

  // (선택·향후) GAS에 verifyTeacherPin이 생기면 여기에 주소를 넣으면 서버 검증을 먼저 시도합니다.
  // 비어 있으면 위 TEACHER_PIN_HASH 로컬 검증만 합니다.
  TEACHER_PIN_VERIFY_URL: "",

  // ③ 숙제 꼼수 방지
  SILENCE_NOTICE_SEC: 30,      // 음독 중 발화가 이 시간(초) 동안 없으면 조용한 안내 배너
  // ② 취약 단어 자동 복습
  WEAK_THRESHOLD: 3,           // 한 단어 오발음이 이 횟수 이상이면 '취약 단어'로 수집
  WEAK_REVIEW_PASSES: 3,       // 복습 단계에서 단어당 통과 횟수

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
