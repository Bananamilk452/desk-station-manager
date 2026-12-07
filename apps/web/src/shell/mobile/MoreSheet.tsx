import type { SerializedModule } from "@desk/module-sdk";
import { MOBILE_HOME_ID } from "@desk/shared";
import { Button } from "@desk/ui/components/button";
import { cn } from "@desk/ui/lib/utils";
import {
  BellIcon,
  HomeIcon,
  LogOutIcon,
  MonitorIcon,
  MoonIcon,
  PinIcon,
  SettingsIcon,
  SunIcon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { resolveTheme, useThemeStore } from "../../lib/theme.ts";
import { webModuleMap } from "../../modules/registry.ts";
import { useShellPrefs } from "../shell-kind.ts";
import type { WindowState } from "../windows/store.ts";

// 모바일 "더보기" (T13.3): 최근 앱 전환, 전체 앱, 알림 센터, 설정, 하단 고정 앱 편집(기기별), 데스크톱 셸로 전환.

export function togglePinned(pinned: string[], id: string): string[] {
  if (pinned.includes(id)) return pinned.filter((x) => x !== id);
  return pinned.length >= 4 ? pinned : [...pinned, id];
}

export function MoreSheet({
  apps,
  windows,
  currentId,
  onSelect,
  onFocus,
  onClose,
  onNotifications,
  onLogout,
}: {
  apps: SerializedModule[];
  windows: WindowState[];
  currentId: string | null;
  onSelect: (id: string) => void;
  onFocus: (windowId: string) => void;
  onClose: (windowId: string) => void;
  onNotifications: () => void;
  onLogout: () => void;
}) {
  const [editPins, setEditPins] = useState(false);
  const pinned = useShellPrefs((s) => s.pinned);
  const theme = useThemeStore((s) => s.preference);
  const dark = resolveTheme(theme) === "dark";
  const recent = windows.toSorted((a, b) => b.z - a.z);

  return (
    <div
      className="absolute inset-0 z-30 overflow-y-auto overscroll-contain bg-background px-3 pt-3 pb-6"
      data-testid="mobile-more"
    >
      {recent.length > 0 && (
        <section className="mb-5" aria-labelledby="more-recent">
          <h2 id="more-recent" className="mb-2 text-xs font-semibold text-muted-foreground">
            최근 앱
          </h2>
          <ul className="flex gap-2 overflow-x-auto pb-1" data-testid="mobile-recent">
            {recent.map((w) => (
              <li
                key={w.id}
                className={cn(
                  "relative flex w-28 shrink-0 flex-col items-center gap-1 rounded-xl border bg-card p-3",
                  w.id === currentId && "ring-2 ring-primary/40",
                )}
              >
                <button
                  type="button"
                  className="flex flex-col items-center gap-1"
                  onClick={() => onFocus(w.id)}
                  data-testid="mobile-recent-item"
                  data-app={w.appId}
                >
                  <span className="text-2xl leading-none">
                    {webModuleMap.get(w.appId)?.manifest.icon}
                  </span>
                  <span className="line-clamp-1 text-xs">{w.title}</span>
                </button>
                <button
                  type="button"
                  aria-label={`${w.title} 닫기`}
                  className="touch-target absolute -top-1 -right-1 flex items-center justify-center rounded-full text-muted-foreground"
                  onClick={() => onClose(w.id)}
                >
                  <XIcon className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mb-5" aria-labelledby="more-apps">
        <div className="mb-2 flex items-center justify-between">
          <h2 id="more-apps" className="text-xs font-semibold text-muted-foreground">
            {editPins ? "하단에 고정할 앱 (최대 4개)" : "모든 앱"}
          </h2>
          <Button
            variant={editPins ? "default" : "ghost"}
            size="sm"
            onClick={() => setEditPins(!editPins)}
            data-testid="mobile-edit-pins"
          >
            <PinIcon /> {editPins ? "완료" : "하단 앱 편집"}
          </Button>
        </div>
        <div className="grid grid-cols-4 gap-1">
          {editPins && (
            <PinButton
              id={MOBILE_HOME_ID}
              label="홈"
              icon={<HomeIcon className="size-6" />}
              pinned={pinned}
            />
          )}
          {apps.map((m) =>
            editPins ? (
              <PinButton key={m.id} id={m.id} label={m.name} icon={m.icon} pinned={pinned} />
            ) : (
              <button
                key={m.id}
                type="button"
                className="flex min-h-20 flex-col items-center justify-center gap-1 rounded-xl p-2 text-center active:bg-accent"
                onClick={() => onSelect(m.id)}
                data-testid="mobile-app-launch"
                data-app={m.id}
              >
                <span className="text-2xl leading-none">{m.icon}</span>
                <span className="line-clamp-2 text-xs">{m.name}</span>
              </button>
            ),
          )}
        </div>
      </section>

      <section className="flex flex-col divide-y rounded-xl border bg-card" aria-label="바로가기">
        <MoreRow icon={<BellIcon />} label="알림 센터" onClick={onNotifications} />
        <MoreRow icon={<SettingsIcon />} label="설정" onClick={() => onSelect("settings")} />
        <MoreRow
          icon={dark ? <SunIcon /> : <MoonIcon />}
          label={dark ? "라이트 테마" : "다크 테마"}
          onClick={() => useThemeStore.getState().setPreference(dark ? "light" : "dark")}
        />
        <MoreRow
          icon={<MonitorIcon />}
          label="데스크톱 화면으로 전환"
          onClick={() => useShellPrefs.getState().setMode("desktop")}
          testId="mobile-switch-desktop"
        />
        <MoreRow icon={<LogOutIcon />} label="로그아웃" onClick={onLogout} />
      </section>
    </div>
  );
}

function PinButton({
  id,
  label,
  icon,
  pinned,
}: {
  id: string;
  label: string;
  icon: ReactNode;
  pinned: string[];
}) {
  const on = pinned.includes(id);
  const full = !on && pinned.length >= 4;
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={full}
      className={cn(
        "relative flex min-h-20 flex-col items-center justify-center gap-1 rounded-xl border p-2 text-center",
        on ? "border-primary bg-primary/10" : "border-transparent",
        full && "opacity-40",
      )}
      onClick={() => useShellPrefs.getState().setPinned(togglePinned(pinned, id))}
      data-testid="mobile-pin"
      data-app={id}
    >
      {on && (
        <span className="absolute top-1 right-1 rounded-full bg-primary px-1.5 text-[10px] text-primary-foreground">
          {pinned.indexOf(id) + 1}
        </span>
      )}
      <span className="text-2xl leading-none">{icon}</span>
      <span className="line-clamp-2 text-xs">{label}</span>
    </button>
  );
}

function MoreRow({
  icon,
  label,
  onClick,
  testId,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  testId?: string;
}) {
  return (
    <button
      type="button"
      className="flex min-h-12 items-center gap-3 px-4 text-left text-sm active:bg-accent [&_svg]:size-5 [&_svg]:text-primary"
      onClick={onClick}
      data-testid={testId}
    >
      {icon}
      {label}
    </button>
  );
}
