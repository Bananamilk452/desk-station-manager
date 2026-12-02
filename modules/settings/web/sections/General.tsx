import { useHost, type ThemePreference } from "@desk/module-sdk/web";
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
    </>
  );
}
