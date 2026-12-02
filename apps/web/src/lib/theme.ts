import type { ThemePreference } from "@desk/module-sdk/web";
import { create } from "zustand";

// 다크/라이트 테마 (T1.49). 기본 팔레트는 사쿠라(벚꽃) — packages/ui/src/styles/globals.css.
// 깜빡임을 막으려고 localStorage에도 두고, device 설정(shell.theme)과 동기화한다.

const KEY = "desk.theme";

export function readStoredTheme(): ThemePreference {
  const v = localStorage.getItem(KEY);
  return v === "light" || v === "dark" ? v : "system";
}

export function resolveTheme(pref: ThemePreference): "light" | "dark" {
  if (pref !== "system") return pref;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function applyTheme(pref: ThemePreference): void {
  document.documentElement.classList.toggle("dark", resolveTheme(pref) === "dark");
  document.documentElement.style.colorScheme = resolveTheme(pref);
}

interface ThemeStore {
  preference: ThemePreference;
  setPreference: (p: ThemePreference) => void;
}

export const useThemeStore = create<ThemeStore>((set) => ({
  preference: readStoredTheme(),
  setPreference: (preference) => {
    localStorage.setItem(KEY, preference);
    applyTheme(preference);
    set({ preference });
  },
}));

function onSystemThemeChange() {
  if (useThemeStore.getState().preference === "system") applyTheme("system");
}

/** 시스템 설정이 바뀌면 "system"일 때 다시 적용 */
export function watchSystemTheme(): () => void {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = onSystemThemeChange;
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}
