import { ApiRequestError, type HostApi } from "@desk/module-sdk/web";
import { toast } from "sonner";
import { getDeviceId } from "../lib/device.ts";
import { disablePush, enablePush, getPushState, shownNotifications } from "../lib/push.ts";
import { applyUpdate, getPwaState, promptInstall, subscribePwa } from "../lib/pwa.ts";
import { useThemeStore } from "../lib/theme.ts";
import { registerPasskey } from "../lib/webauthn.ts";
import { webModuleMap } from "../modules/registry.ts";
import { backStack } from "./back.ts";
import { subscribeModuleEvent } from "./events.ts";
import { registerRefresh } from "./refresh.ts";
import { useReauthStore } from "./reauth.tsx";
import { getShellKind, subscribeShellKind, useShellPrefs } from "./shell-kind.ts";
import { useSpotlightStore } from "./spotlight/store.ts";
import { useWindowStore } from "./windows/store.ts";

/**
 * 앱 이름/크기는 매니페스트에서 가져온다. 모바일 셸에서는 앱마다 화면 하나라 모든 앱을 singleton처럼 연다
 * (이미 열려 있으면 앞으로 가져오고 딥링크 파라미터만 바꾼다).
 */
export function openApp(appId: string, params: Record<string, string> = {}): void {
  const mod = webModuleMap.get(appId);
  const app = mod?.manifest.app;
  if (mod === undefined || app === undefined) {
    toast.error(`앱을 찾을 수 없습니다: ${appId}`);
    return;
  }
  useWindowStore.getState().open(
    {
      appId,
      title: mod.manifest.name,
      defaultSize: app.defaultSize,
      minSize: app.minSize,
      singleton: app.singleton === true || getShellKind() === "mobile",
    },
    params,
  );
}

async function withReauth<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApiRequestError && err.code === "REAUTH_REQUIRED") {
      const ok = await useReauthStore.getState().request();
      if (!ok) throw new ApiRequestError(403, "REAUTH_REQUIRED", "본인 확인이 취소되었습니다");
      return fn();
    }
    throw err;
  }
}

/** 셸이 모듈 앱에 주는 기능 (module-sdk HostApi) */
export const hostApi: HostApi = {
  deviceId: getDeviceId(),
  requestReauth: () => useReauthStore.getState().request(),
  toast: ({ title, body, severity }) => {
    const opts = body === undefined ? {} : { description: body };
    if (severity === "error") toast.error(title, opts);
    else if (severity === "warning") toast.warning(title, opts);
    else if (severity === "success") toast.success(title, opts);
    else toast.info(title, opts);
  },
  openApp,
  setWindowTitle: (windowId, title) => useWindowStore.getState().setTitle(windowId, title),
  theme: {
    get: () => useThemeStore.getState().preference,
    set: (t) => useThemeStore.getState().setPreference(t),
  },
  push: {
    state: getPushState,
    enable: enablePush,
    disable: disablePush,
    shown: shownNotifications,
  },
  registerPasskey: (name) => withReauth(() => registerPasskey("/api/auth/passkeys", name)),
  withReauth,
  events: { subscribe: subscribeModuleEvent },
  appForFile,
  spotlight: {
    open: (q) => useSpotlightStore.getState().show(q),
    hotkeys: () => useSpotlightStore.getState().hotkeys,
    setHotkeys: (k) => useSpotlightStore.getState().setHotkeys(k),
  },
  pwa: {
    state: getPwaState,
    subscribe: subscribePwa,
    install: promptInstall,
    applyUpdate,
  },
  shell: {
    kind: getShellKind,
    subscribe: subscribeShellKind,
    mode: () => useShellPrefs.getState().mode,
    setMode: (m) => useShellPrefs.getState().setMode(m),
  },
  back: { push: (onBack) => backStack.push(onBack) },
  refresh: { register: registerRefresh },
};

/** 매니페스트 app.opens로 파일을 열 앱을 찾는다 (T2.21) */
export function appForFile(path: string): string | null {
  const name = path.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  const ext = name.slice(dot + 1).toLowerCase();
  for (const m of webModuleMap.values()) {
    if (m.manifest.app?.opens?.includes(ext) === true) return m.manifest.id;
  }
  return null;
}
