import { useHost, type ThemePreference } from "@desk/module-sdk/web";
import { SPOTLIGHT_HOTKEYS, type SpotlightHotkey } from "@desk/shared";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@desk/ui/components/card";
import { cn } from "@desk/ui/lib/utils";
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import { useState } from "react";
import { SectionHeader } from "./common.tsx";
import { InstallCard } from "./InstallCard.tsx";

const OPTIONS: Array<{ id: ThemePreference; label: string; icon: typeof SunIcon }> = [
  { id: "light", label: "라이트", icon: SunIcon },
  { id: "dark", label: "다크", icon: MoonIcon },
  { id: "system", label: "시스템", icon: MonitorIcon },
];

export function GeneralSection() {
  const host = useHost();
  const [theme, setTheme] = useState(host.theme.get());
  return (
    <>
      <SectionHeader title="일반" description="이 기기(브라우저)에만 적용되는 설정입니다." />
      <InstallCard />
      <Card>
        <CardHeader>
          <CardTitle>테마</CardTitle>
          <CardDescription>기본 팔레트는 사쿠라(벚꽃)입니다. 밝기만 고릅니다.</CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-3 gap-3">
          {OPTIONS.map((o) => (
            <button
              key={o.id}
              type="button"
              onClick={() => {
                host.theme.set(o.id);
                setTheme(o.id);
              }}
              className={cn(
                "flex flex-col items-center gap-2 rounded-lg border p-4 text-sm transition-colors hover:bg-accent",
                theme === o.id && "border-primary bg-accent ring-2 ring-primary/30",
              )}
              aria-pressed={theme === o.id}
            >
              <o.icon className="size-5 text-primary" />
              {o.label}
            </button>
          ))}
        </CardContent>
      </Card>
      <ShellModeCard />
      <SpotlightHotkeysCard />
    </>
  );
}

const SHELL_OPTIONS: Array<{ id: "auto" | "desktop" | "mobile"; label: string; hint: string }> = [
  { id: "auto", label: "자동", hint: "화면 폭 768px 미만이나 터치 기기면 모바일" },
  { id: "desktop", label: "데스크톱", hint: "창 관리자와 작업표시줄" },
  { id: "mobile", label: "모바일", hint: "앱 하나를 전체 화면으로, 하단 내비게이션" },
];

/** 셸 선택 (T13.2). 이 기기에만 저장된다 */
function ShellModeCard() {
  const host = useHost();
  const [mode, setMode] = useState(host.shell.mode());
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>화면 구성</CardTitle>
        <CardDescription>
          이 기기에서 쓸 셸을 고릅니다. 지금은{" "}
          {host.shell.kind() === "mobile" ? "모바일" : "데스크톱"} 셸입니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2 sm:grid-cols-3">
        {SHELL_OPTIONS.map((o) => (
          <button
            key={o.id}
            type="button"
            data-testid={`shell-mode-${o.id}`}
            onClick={() => {
              host.shell.setMode(o.id);
              setMode(o.id);
            }}
            className={cn(
              "flex flex-col items-start gap-1 rounded-lg border p-3 text-left text-sm transition-colors hover:bg-accent",
              mode === o.id && "border-primary bg-accent ring-2 ring-primary/30",
            )}
            aria-pressed={mode === o.id}
          >
            <span className="font-medium">{o.label}</span>
            <span className="text-xs text-muted-foreground">{o.hint}</span>
          </button>
        ))}
      </CardContent>
    </Card>
  );
}

const HOTKEY_LABEL: Record<SpotlightHotkey, string> = {
  "ctrl+k": "Ctrl + K",
  "alt+space": "Alt + Space",
  "meta+k": "⌘ + K",
  "ctrl+space": "Ctrl + Space",
  "ctrl+shift+f": "Ctrl + Shift + F",
};

/** 스포트라이트 단축키 (T5.13). 이 기기에만 저장된다 */
function SpotlightHotkeysCard() {
  const host = useHost();
  const [keys, setKeys] = useState<SpotlightHotkey[]>(host.spotlight.hotkeys());
  const toggle = (k: SpotlightHotkey) => {
    const next = keys.includes(k) ? keys.filter((x) => x !== k) : [...keys, k];
    if (next.length === 0) return;
    host.spotlight.setHotkeys(next);
    setKeys(next);
  };
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle>스포트라이트 단축키</CardTitle>
        <CardDescription>
          앱, 설정, 파일, 메모, 메일, 일정, 연락처를 한곳에서 찾습니다. 하나 이상 고릅니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        {SPOTLIGHT_HOTKEYS.map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => toggle(k)}
            aria-pressed={keys.includes(k)}
            className={cn(
              "rounded-md border px-3 py-1.5 font-mono text-xs transition-colors hover:bg-accent",
              keys.includes(k) && "border-primary bg-accent ring-2 ring-primary/30",
            )}
          >
            {HOTKEY_LABEL[k]}
          </button>
        ))}
      </CardContent>
    </Card>
  );
}
