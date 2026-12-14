/* 서비스 워커: 앱 파일을 휴대폰에 저장해 두고(오프라인 실행), 다음 실행 때 새 버전으로 갱신 */
const CACHE = "smartcity-v4";
const FILES = [
  "./",
  "./index.html",
  "./styles.css",
  "./data.js",
  "./bus-live.js",
  "./app.js",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png",
  "./icons/favicon-32.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// 저장본을 먼저 보여주고(빠름·오프라인), 뒤에서 새 파일을 받아 저장본을 갱신
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  const key = req.mode === "navigate" ? "./index.html" : req;
  const update = caches.open(CACHE).then((cache) =>
    fetch(req).then((res) => (res.ok ? cache.put(key, res.clone()).then(() => res) : res))
  );
  e.respondWith(
    caches.match(key, { ignoreSearch: true })
      .then((cached) => cached || update)
      .catch(() => caches.match("./index.html"))
  );
  e.waitUntil(update.catch(() => {})); // 오프라인이면 갱신은 조용히 건너뜀
});

// 알림을 누르면 앱을 열거나 이미 열린 앱으로 이동
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      const c = list.find((w) => "focus" in w);
      return c ? c.focus() : self.clients.openWindow("./");
    })
  );
});
