import { apiRequest } from "@desk/module-sdk/web";
import { DEFAULT_SPOTLIGHT_HOTKEYS, settingsResponseSchema, SPOTLIGHT_HOTKEYS } from "@desk/shared";
import { useSpotlightStore } from "./spotlight/store.ts";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { deviceHeaders } from "../lib/device.ts";
import { useThemeStore } from "../lib/theme.ts";
import { webModuleMap } from "../modules/registry.ts";
import { useWindowStore, type AppWindowSpec, type SavedWindow } from "./windows/store.ts";

// 레이아웃 복원 (T1.47) + 테마 동기화 (T1.49): shell 모듈의 device 범위 설정에 저장한다.

const savedWindowSchema = z.object({
  appId: z.string(),
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
  minimized: z.boolean(),
  maximized: z.boolean(),
  params: z.record(z.string(), z.string()),
});

const shellValues = z.object({
  theme: z.enum(["system", "light", "dark"]).catch("system"),
  restoreLayout: z.boolean().catch(true),
  layout: z.array(savedWindowSchema).catch([]),
  spotlightHotkeys: z.array(z.enum(SPOTLIGHT_HOTKEYS)).catch(DEFAULT_SPOTLIGHT_HOTKEYS),
});

function specs(): Map<string, AppWindowSpec> {
  const m = new Map<string, AppWindowSpec>();
  for (const [id, mod] of webModuleMap) {
    const app = mod.manifest.app;
    if (app !== undefined)
      m.set(id, {
        appId: id,
        title: mod.manifest.name,
        defaultSize: app.defaultSize,
        minSize: app.minSize,
        singleton: app.singleton,
      });
  }
  return m;
}

async function save(values: {
  theme: string;
  restoreLayout: boolean;
  layout: SavedWindow[];
  spotlightHotkeys: string[];
}) {
  await apiRequest("/api/settings/shell", {
    method: "PUT",
    body: { values },
    headers: deviceHeaders(),
  });
}

/** 마운트 시 설정을 읽어 창을 복원하고, 이후 변경을 디바운스해 저장한다. 복원이 끝나면 true */
export function useShellLayout(): boolean {
  const [ready, setReady] = useState(false);
  const restoreRef = useRef(true);

  useEffect(() => {
    let cancelled = false;
    apiRequest("/api/settings/shell", { schema: settingsResponseSchema, headers: deviceHeaders() })
      .then((res) => {
        if (cancelled) return;
        const v = shellValues.parse(res.values);
        restoreRef.current = v.restoreLayout;
        if (v.theme !== useThemeStore.getState().preference)
          useThemeStore.getState().setPreference(v.theme);
        useSpotlightStore.getState().setHotkeys(v.spotlightHotkeys);
        if (v.restoreLayout && useWindowStore.getState().windows.length === 0)
          useWindowStore.getState().hydrate(v.layout, specs());
      })
      .catch(() => undefined)
      .finally(() => !cancelled && setReady(true));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!ready) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void save({
          theme: useThemeStore.getState().preference,
          restoreLayout: restoreRef.current,
          layout: useWindowStore.getState().serialize(),
          spotlightHotkeys: useSpotlightStore.getState().hotkeys,
        }).catch(() => undefined);
      }, 800);
    };
    const unsubHotkeys = useSpotlightStore.subscribe((s, prev) => {
      if (s.hotkeys !== prev.hotkeys) schedule();
    });
    const unsubWindows = useWindowStore.subscribe((s, prev) => {
      if (s.windows !== prev.windows) schedule();
    });
    const unsubTheme = useThemeStore.subscribe((s, prev) => {
      if (s.preference !== prev.preference) schedule();
    });
    return () => {
      clearTimeout(timer);
      unsubWindows();
      unsubTheme();
      unsubHotkeys();
    };
  }, [ready]);

  return ready;
}
