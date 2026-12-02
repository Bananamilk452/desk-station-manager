import { pushSubscriptionListSchema } from "@desk/shared";
import { apiRequest, type PushState } from "@desk/module-sdk/web";

// Web Push 구독 (T1.55, T1.56, T1.60). 지원 현황은 ADR 011 (R4) 참고.

export function isIos(): boolean {
  const ua = navigator.userAgent;
  // iPadOS 13+는 데스크톱 Safari처럼 보이므로 터치 지원으로 구분한다.
  return /iPad|iPhone|iPod/.test(ua) || (ua.includes("Macintosh") && navigator.maxTouchPoints > 1);
}

export function isStandalone(): boolean {
  const nav: Navigator & { standalone?: boolean } = navigator;
  return window.matchMedia("(display-mode: standalone)").matches || nav.standalone === true;
}

let registration: Promise<ServiceWorkerRegistration | null> | null = null;

/** 앱 시작 시 한 번 등록한다. 보안 컨텍스트가 아니면 등록할 수 없다. */
export function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  registration ??= (async () => {
    if (!window.isSecureContext || !("serviceWorker" in navigator)) return null;
    try {
      await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      return await navigator.serviceWorker.ready;
    } catch {
      return null;
    }
  })();
  return registration;
}

export async function getPushState(): Promise<PushState> {
  const ios = isIos();
  const standalone = isStandalone();
  const base = { secureContext: window.isSecureContext, ios, standalone };
  if (!window.isSecureContext) {
    return {
      ...base,
      supported: false,
      permission: "unsupported",
      subscribed: false,
      reason: "HTTPS(또는 localhost) 연결에서만 Push 알림을 받을 수 있습니다.",
    };
  }
  const supported =
    "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (!supported) {
    const reason =
      ios && !standalone
        ? "iPhone/iPad에서는 Safari 공유 메뉴의 '홈 화면에 추가'로 설치한 앱에서만 Push를 받을 수 있습니다 (iOS 16.4 이상)."
        : "이 브라우저는 Web Push를 지원하지 않습니다.";
    return { ...base, supported: false, permission: "unsupported", subscribed: false, reason };
  }
  const reg = await registerServiceWorker();
  const sub = reg === null ? null : await reg.pushManager.getSubscription();
  const permission = Notification.permission;
  return {
    ...base,
    supported: reg !== null,
    permission,
    subscribed: sub !== null && permission === "granted",
    reason:
      reg === null
        ? "Service Worker를 등록하지 못했습니다."
        : permission === "denied"
          ? "알림 권한이 차단되어 있습니다. 브라우저의 사이트 설정에서 알림을 허용하세요."
          : null,
  };
}

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4))
    .replaceAll("-", "+")
    .replaceAll("_", "/");
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** 권한 요청 → 구독 → 서버 등록. 클릭 같은 사용자 동작 안에서 불러야 한다 (Firefox/Safari 요구). */
export async function enablePush(deviceLabel?: string): Promise<void> {
  const reg = await registerServiceWorker();
  if (reg === null) throw new Error("Service Worker를 쓸 수 없습니다");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("알림 권한이 허용되지 않았습니다");
  const { publicKey } = await apiRequest("/api/notifications/push/subscriptions", {
    schema: pushSubscriptionListSchema,
  });
  let sub = await reg.pushManager.getSubscription();
  sub ??= await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(publicKey),
  });
  const json = sub.toJSON();
  await apiRequest("/api/notifications/push/subscriptions", {
    method: "POST",
    body: {
      endpoint: json.endpoint,
      keys: json.keys,
      deviceLabel: deviceLabel ?? defaultDeviceLabel(),
    },
  });
}

export async function disablePush(): Promise<void> {
  const reg = await registerServiceWorker();
  const sub = await reg?.pushManager.getSubscription();
  if (sub == null) return;
  await apiRequest("/api/notifications/push/unsubscribe", {
    method: "POST",
    body: { endpoint: sub.endpoint },
  }).catch(() => undefined);
  await sub.unsubscribe();
}

export async function shownNotifications(): Promise<
  Array<{ title: string; body: string; tag: string }>
> {
  const reg = await registerServiceWorker();
  if (reg === null) return [];
  const list = await reg.getNotifications();
  return list.map((n) => ({ title: n.title, body: n.body, tag: n.tag }));
}

function defaultDeviceLabel(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Chrome\//.test(ua)
      ? "Chrome"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Safari\//.test(ua)
          ? "Safari"
          : "Browser";
  const os = isIos()
    ? "iOS"
    : /Android/.test(ua)
      ? "Android"
      : /Windows/.test(ua)
        ? "Windows"
        : /Mac/.test(ua)
          ? "macOS"
          : /Linux/.test(ua)
            ? "Linux"
            : "";
  return `${browser}${os ? ` · ${os}` : ""}`;
}
