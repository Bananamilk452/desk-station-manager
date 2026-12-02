import type { SerializedModule } from "@desk/module-sdk";
import { Button } from "@desk/ui/components/button";
import { Input } from "@desk/ui/components/input";
import { Popover, PopoverContent, PopoverTrigger } from "@desk/ui/components/popover";
import { LogOutIcon, SearchIcon } from "lucide-react";
import { useState } from "react";
import { webModuleMap } from "../modules/registry.ts";
import { openApp } from "./host.ts";

/** 앱 런처 (T1.43): GET /api/modules ∩ 웹 레지스트리 */
export function Launcher({
  modules,
  onLogout,
}: {
  modules: SerializedModule[];
  onLogout: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const apps = modules.filter(
    (m) => m.app !== undefined && webModuleMap.get(m.id)?.entry !== undefined,
  );
  const shown = apps.filter((m) =>
    `${m.name} ${m.description ?? ""} ${m.id}`.toLowerCase().includes(q.trim().toLowerCase()),
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="default" size="sm" className="gap-1.5 px-3" aria-expanded={open}>
          <span aria-hidden>🌸</span> 시작
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-80 p-3" aria-label="앱 런처">
        <div className="relative mb-3">
          <SearchIcon className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="앱 검색"
            className="pl-8"
          />
        </div>
        {shown.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">설치된 앱이 없습니다.</p>
        ) : (
          <div className="grid grid-cols-3 gap-1">
            {shown.map((m) => (
              <button
                key={m.id}
                type="button"
                className="flex flex-col items-center gap-1 rounded-lg p-2 text-center hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                onClick={() => {
                  openApp(m.id);
                  setOpen(false);
                  setQ("");
                }}
                title={m.description}
              >
                <span className="text-2xl leading-none">{m.icon}</span>
                <span className="line-clamp-2 text-xs">{m.name}</span>
              </button>
            ))}
          </div>
        )}
        <div className="mt-3 flex justify-end border-t pt-2">
          <Button variant="ghost" size="sm" onClick={onLogout}>
            <LogOutIcon /> 로그아웃
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
