/* ============================================================
   A-LEVEL ECHO — Service Worker (v1.5.4 · 최소 통과형)
   ------------------------------------------------------------
   목적
     · 안드로이드 Chrome 이 단순 바로가기가 아니라 '진짜 앱(WebAPK · 주소창 없는
       독립 화면)'으로 설치될 수 있도록, 설치 가능 조건(서비스 워커 + fetch 핸들러)만
       최소한으로 갖춘다. → beforeinstallprompt 이벤트가 발생한다.

   캐시는 절대 하지 않는다
     · fetch 핸들러는 아무것도 가로채지 않는다(respondWith 호출 없음).
       → 모든 요청(config.js · engine.js · app.js · index.html · GAS API)은 항상
         브라우저가 네트워크에서 바로 가져온다. 낡은 응답이 캐시에서 나올 일이 없다.
     · Cache Storage(caches.open / caches.match)도 사용하지 않는다.

   참고
     · 업데이트: 새 sw.js 가 배포되면 skipWaiting + clients.claim 으로 바로 최신이 된다.
     · 인터넷은 음성 인식과 시트 전송에만 필요하고, 오프라인 동작은 제공하지 않는다.
   ============================================================ */
'use strict';

self.addEventListener('install', function (event) {
  // 새 버전을 기다리지 않고 즉시 활성화
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  // 열려 있는 탭이 새 워커를 바로 쓰도록
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', function (event) {
  // 통과(passthrough) 전용 — respondWith 를 호출하지 않으므로 브라우저 기본 동작(항상 네트워크)에 맡긴다.
  // (설치 가능 조건인 'fetch 이벤트 핸들러 존재'만 충족하고 캐시·가로채기는 하지 않는다.)
});
