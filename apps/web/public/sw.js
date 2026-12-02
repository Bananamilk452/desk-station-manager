// Desk Station Service Worker (T1.55): Web Push 표시, 알림 클릭 딥링크, 액션 버튼.
// 빌드 없이 그대로 서빙되는 파일이다. 앱 셸 캐시는 9단계(PWA)에서 추가한다.
/// <reference lib="webworker" />

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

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
    badge: "/favicon.svg",
    icon: "/favicon.svg",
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
