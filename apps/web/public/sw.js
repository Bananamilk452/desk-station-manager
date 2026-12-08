// Desk Station Service Worker
// - 앱 셸 캐시 (T9.1, ADR 042): 로그인/바탕화면 코드를 미리 받아 두고, 오프라인이면 캐시한 셸을 연다.
// - Web Push 표시, 알림 클릭 딥링크, 액션 버튼 (T1.55, ADR 011).
// - PWA 공유 타깃 (T13.9, ADR 053): `POST /share-target`을 가로채 IndexedDB에 잠시 보관하고 `/share`로 보낸다.
//   서버에는 바로 쓰지 않는다. 저장 위치는 로그인한 `/share` 화면에서 사용자가 고른다.
// 빌드 없이 복사되는 파일이다. BUILD는 빌드 때 apps/web/build/sw-precache.ts가 이번 빌드의 셸 목록으로 바꾼다.
// 개발 서버에서는 null이라 캐시를 쓰지 않는다.
/// <reference lib="webworker" />

const BUILD = /* @desk-precache */ null;

const CACHE_PREFIX = "desk-shell-";
const CACHE = BUILD === null ? null : CACHE_PREFIX + BUILD.version;
const SHELL_URL = "/index.html";
/** 서비스 워커가 손대지 않는 경로: API, DAV, 공개 공유 링크, 잘 알려진 경로 */
const BYPASS = ["/api/", "/dav/", "/s/", "/.well-known/"];
/** 해시 없는 정적 파일 중 캐시해 두는 것 (stale-while-revalidate) */
const STATIC = ["/favicon.svg", "/manifest.webmanifest", "/icons/"];

self.addEventListener("install", (event) => {
  if (CACHE === null) {
    self.skipWaiting();
    return;
  }
  // 이미 다른 버전이 페이지를 제어 중이면 기다린다. 앱이 "새 버전" 안내를 띄우고, 사용자가 누르면 SKIP_WAITING을 보낸다.
  // 열린 페이지가 이전 버전의 청크를 계속 받을 수 있게 하기 위해서다.
  event.waitUntil(precache());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      if (CACHE !== null) {
        for (const key of await caches.keys()) {
          if (key.startsWith(CACHE_PREFIX) && key !== CACHE) await caches.delete(key);
        }
      }
      await purgeExpiredShare().catch(() => undefined);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

async function precache() {
  const cache = await caches.open(CACHE);
  const urls = [SHELL_URL, ...BUILD.shell.map((f) => `/${f}`)];
  // HTTP 캐시를 거치지 않고 서버에서 받는다
  await cache.addAll(urls.map((u) => new Request(u, { cache: "reload" })));
}

// ── 공유 타깃 (T13.9) ─────────────────────────────────────
// apps/web/src/share/store.ts와 같은 DB/형식이다. 공유는 한 번에 하나만 보관한다(새 공유가 이전 것을 바꾼다).
const SHARE_ACTION = "/share-target";
const SHARE_DB = "desk-share";
const SHARE_STORE = "pending";
const SHARE_KEY = "current";
/** 보관 기간. 지나면 `/share` 화면과 Service Worker가 지운다 */
const SHARE_TTL_MS = 60 * 60 * 1000;
const SHARE_MAX_FILES = 20;
const SHARE_MAX_TEXT = 100000;

function openShareDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB, 1);
    req.addEventListener("upgradeneeded", () => {
      if (!req.result.objectStoreNames.contains(SHARE_STORE))
        req.result.createObjectStore(SHARE_STORE);
    });
    req.addEventListener("success", () => resolve(req.result));
    req.addEventListener("error", () => reject(req.error));
  });
}

function shareTx(mode, fn) {
  return openShareDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(SHARE_STORE, mode);
        const out = fn(tx.objectStore(SHARE_STORE));
        tx.addEventListener("complete", () => {
          db.close();
          resolve(out && "result" in out ? out.result : undefined);
        });
        tx.addEventListener("error", () => {
          db.close();
          reject(tx.error);
        });
      }),
  );
}

function sameOrigin(path) {
  return new URL(path, self.location.origin).href;
}

function shareString(form, name, max) {
  const v = form.get(name);
  return typeof v === "string" && v !== "" ? v.slice(0, max) : null;
}

/** 공유 요청 → 보관할 값. 파일은 Blob 그대로 둔다 */
async function readShare(req) {
  const form = await req.formData();
  const files = [];
  for (const v of form.getAll("files")) {
    if (typeof v === "string" || (v.size === 0 && v.name === "")) continue;
    if (files.length >= SHARE_MAX_FILES) break;
    files.push({ name: String(v.name || ""), type: String(v.type || ""), size: v.size, blob: v });
  }
  return {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    createdAt: Date.now(),
    title: shareString(form, "title", 500),
    text: shareString(form, "text", SHARE_MAX_TEXT),
    url: shareString(form, "url", 4096),
    files,
  };
}

async function receiveShare(req) {
  try {
    const record = await readShare(req);
    await shareTx("readwrite", (store) => store.put(record, SHARE_KEY));
    return Response.redirect(sameOrigin(`/share?received=${encodeURIComponent(record.id)}`), 303);
  } catch {
    return Response.redirect(sameOrigin("/share?status=error"), 303);
  }
}

/** 보관 기간이 지난 공유를 지운다 */
async function purgeExpiredShare() {
  const cur = await shareTx("readonly", (store) => store.get(SHARE_KEY));
  if (cur && typeof cur.createdAt === "number" && Date.now() - cur.createdAt > SHARE_TTL_MS)
    await shareTx("readwrite", (store) => store.delete(SHARE_KEY));
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // 공유 타깃은 개발 서버(캐시 없음)에서도 처리한다
  if (req.method === "POST" && url.pathname === SHARE_ACTION) {
    event.respondWith(receiveShare(req));
    return;
  }
  if (CACHE === null) return;
  if (req.method !== "GET") return;
  const path = url.pathname;
  if (path === "/sw.js" || BYPASS.some((p) => path.startsWith(p))) return;

  if (req.mode === "navigate") {
    event.respondWith(navigation(req));
  } else if (path.startsWith("/assets/") && !req.headers.has("range")) {
    event.respondWith(cacheFirst(event, req));
  } else if (STATIC.some((p) => (p.endsWith("/") ? path.startsWith(p) : path === p))) {
    event.respondWith(staleWhileRevalidate(event, req));
  }
});

/** 화면 이동: 항상 서버의 최신 index.html을 먼저 쓰고, 연결이 안 되면 캐시한 셸을 연다 */
async function navigation(req) {
  try {
    const res = await fetch(req);
    // 리버스 프록시 뒤에서 gateway가 내려가 있으면 502/503/504가 온다
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      return (await cachedShell()) ?? res;
    }
    return res;
  } catch (err) {
    const shell = await cachedShell();
    if (shell) return shell;
    throw err;
  }
}

async function cachedShell() {
  const cache = await caches.open(CACHE);
  return cache.match(SHELL_URL);
}

/** /assets/는 파일 이름에 내용 해시가 있어 바뀌지 않는다 */
async function cacheFirst(event, req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.type === "basic") event.waitUntil(cache.put(req, res.clone()));
  return res;
}

async function staleWhileRevalidate(event, req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  const update = fetch(req).then((res) => {
    if (res.ok && res.type === "basic") return cache.put(req, res.clone()).then(() => res);
    return res;
  });
  if (hit) {
    event.waitUntil(update.catch(() => undefined));
    return hit;
  }
  return update;
}

function safeParse(data) {
  try {
    return data ? data.json() : {};
  } catch {
    return { title: data ? data.text() : "알림" };
  }
}

/** 같은 origin의 앱 내부 경로만 허용한다 */
function safeLink(link) {
  if (typeof link !== "string" || !link.startsWith("/") || link.startsWith("//")) return "/";
  return link;
}

self.addEventListener("push", (event) => {
  const payload = safeParse(event.data);
  const title = typeof payload.title === "string" ? payload.title : "Desk Station";
  const options = {
    body: typeof payload.body === "string" ? payload.body : "",
    tag: typeof payload.tag === "string" && payload.tag ? payload.tag : payload.id,
    renotify: Boolean(payload.tag),
    data: { id: payload.id, link: safeLink(payload.link), category: payload.category },
    actions: Array.isArray(payload.actions)
      ? payload.actions.slice(0, 2).map((a) => ({ action: String(a.id), title: String(a.title) }))
      : [],
    badge: "/icons/icon-192.png",
    icon: "/icons/icon-192.png",
  };
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(title, options);
      // 열린 탭에 수신 사실을 알린다 (설정 화면의 수신 확인용)
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows)
        client.postMessage({ type: "push-received", id: payload.id, title });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  const n = event.notification;
  const data = n.data || {};
  n.close();
  event.waitUntil(
    (async () => {
      if (event.action && data.id) {
        // 승인/거부 같은 액션은 서버에 바로 보낸다. 세션 쿠키(SameSite=Strict)는 같은 origin 요청이라 함께 간다.
        await fetch(
          `/api/notifications/${encodeURIComponent(data.id)}/actions/${encodeURIComponent(event.action)}`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: "{}",
          },
        ).catch(() => undefined);
        return;
      }
      const link = safeLink(data.link);
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing = windows.find((c) => new URL(c.url).origin === self.location.origin);
      if (existing) {
        await existing.focus();
        existing.postMessage({ type: "open-link", link, id: data.id });
        return;
      }
      await self.clients.openWindow(link);
    })(),
  );
});
