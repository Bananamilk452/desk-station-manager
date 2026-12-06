import type { PwaState } from "@desk/module-sdk/web";
import { isIos, isStandalone, registerServiceWorker } from "./push.ts";

// PWA 설치 안내와 업데이트 (T9.1, ADR 042).
// - 설치: Chrome/Edge는 beforeinstallprompt를 잡아 두었다가 설정 화면 버튼으로 띄운다. iOS Safari는 안내 문구만.
// - 업데이트: 새 Service Worker는 기다리게 두고(sw.js), 셸이 "새 버전" 안내를 띄운다. 누르면 SKIP_WAITING → 새로고침.

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const UPDATE_CHECK_MS = 60 * 60 * 1000;
const RELOAD_GUARD_KEY = "desk:chunk-reload-at";

let state: PwaState = {
  secureContext: typeof window !== "undefined" && window.isSecureContext,
  ios: false,
  standalone: false,
  canInstall: false,
  installed: false,
  offlineReady: false,
  updateReady: false,
};
const listeners = new Set<() => void>();
let deferredPrompt: BeforeInstallPromptEvent | null = null;
let waitingWorker: ServiceWorker | null = null;
let reloading = false;

function set(patch: Partial<PwaState>): void {
  const next = { ...state, ...patch };
  // 값이 전부 boolean이라 직렬화로 비교한다
  if (JSON.stringify(next) === JSON.stringify(state)) return;
  state = next;
  for (const fn of listeners) fn();
}

export function getPwaState(): PwaState {
  return state;
}

export function subscribePwa(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function isBeforeInstallPrompt(e: Event): e is BeforeInstallPromptEvent {
  return "prompt" in e && typeof e.prompt === "function";
}

export async function promptInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
  const prompt = deferredPrompt;
  if (prompt === null) return "unavailable";
  deferredPrompt = null;
  set({ canInstall: false });
  await prompt.prompt();
  const { outcome } = await prompt.userChoice;
  return outcome;
}

export function applyUpdate(): void {
  if (waitingWorker === null) {
    window.location.reload();
    return;
  }
  reloading = true;
  // ServiceWorker.postMessage에는 targetOrigin 인자가 없다 (window.postMessage용 규칙)
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  waitingWorker.postMessage({ type: "SKIP_WAITING" });
}

function trackWaiting(reg: ServiceWorkerRegistration): void {
  const markIfWaiting = () => {
    // controller가 없으면 첫 설치라 기다리지 않고 바로 활성화된다
    if (reg.waiting !== null && navigator.serviceWorker.controller !== null) {
      waitingWorker = reg.waiting;
      set({ updateReady: true });
    }
  };
  markIfWaiting();
  reg.addEventListener("updatefound", () => {
    const installing = reg.installing;
    installing?.addEventListener("statechange", () => {
      if (installing.state === "installed") markIfWaiting();
    });
  });
}

async function refreshOfflineReady(): Promise<void> {
  if (navigator.serviceWorker.controller === null || !("caches" in window)) {
    set({ offlineReady: false });
    return;
  }
  const keys = await caches.keys().catch(() => []);
  set({ offlineReady: keys.some((k) => k.startsWith("desk-shell-")) });
}

/** 배포가 바뀌어 예전 청크가 없어졌을 때(동적 import 실패) 한 번만 새로고침한다 */
function handleStaleChunks(): void {
  window.addEventListener("vite:preloadError", (event) => {
    const last = Number(sessionStorage.getItem(RELOAD_GUARD_KEY) ?? "0");
    if (Date.now() - last < 10_000) return;
    event.preventDefault();
    sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
    applyUpdate();
  });
}

/** 앱 시작 시 한 번 */
export function initPwa(): void {
  set({ ios: isIos(), standalone: isStandalone(), secureContext: window.isSecureContext });
  window.addEventListener("beforeinstallprompt", (e) => {
    if (!isBeforeInstallPrompt(e)) return;
    // 브라우저 기본 미니 배너 대신 설정 화면의 버튼으로 띄운다
    e.preventDefault();
    deferredPrompt = e;
    set({ canInstall: true });
  });
  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    set({ canInstall: false, installed: true });
  });
  window
    .matchMedia("(display-mode: standalone)")
    .addEventListener("change", () => set({ standalone: isStandalone() }));
  handleStaleChunks();

  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloading) {
      window.location.reload();
      return;
    }
    void refreshOfflineReady();
  });
  void registerServiceWorker().then((reg) => {
    if (reg === null) return;
    trackWaiting(reg);
    void refreshOfflineReady();
    const check = () => void reg.update().catch(() => undefined);
    setInterval(check, UPDATE_CHECK_MS);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") check();
    });
  });
}
