import { useQuery } from "@tanstack/react-query";
import { cx } from "@desk/ui";
import { Tooltip } from "radix-ui";
import { fetchHealth } from "../api/client.ts";
import { useShellStore } from "./store.ts";

export function Desktop() {
  const launcherOpen = useShellStore((s) => s.launcherOpen);
  const toggleLauncher = useShellStore((s) => s.toggleLauncher);
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => fetchHealth(),
    refetchInterval: 30_000,
  });

  const status = health.isError ? "down" : (health.data?.status ?? "loading");

  return (
    <div className="flex h-full flex-col bg-gradient-to-br from-slate-800 via-slate-900 to-black text-slate-100">
      <main
        data-testid="desktop"
        className="relative flex-1"
        onClick={() => useShellStore.getState().closeLauncher()}
      >
        {launcherOpen && (
          <div
            role="dialog"
            aria-label="앱 런처"
            className="absolute bottom-2 left-2 w-72 rounded-lg bg-slate-800/95 p-4 text-sm shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            설치된 앱이 없습니다.
          </div>
        )}
      </main>
      <footer
        data-testid="taskbar"
        className="flex h-11 items-center gap-2 border-t border-white/10 bg-slate-950/80 px-2 backdrop-blur"
      >
        <button
          type="button"
          className="rounded px-3 py-1 text-sm hover:bg-white/10"
          onClick={toggleLauncher}
          aria-expanded={launcherOpen}
        >
          시작
        </button>
        <div className="flex-1" />
        <Tooltip.Provider delayDuration={200}>
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <span
                data-testid="health"
                data-status={status}
                className={cx(
                  "inline-block size-2.5 rounded-full",
                  status === "ok" && "bg-emerald-400",
                  status === "degraded" && "bg-amber-400",
                  status === "down" && "bg-red-500",
                  status === "loading" && "bg-slate-500",
                )}
              />
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Content
                className="rounded bg-slate-700 px-2 py-1 text-xs text-white"
                sideOffset={6}
              >
                서버 상태: {status}
                {health.data ? ` (v${health.data.version})` : ""}
              </Tooltip.Content>
            </Tooltip.Portal>
          </Tooltip.Root>
        </Tooltip.Provider>
      </footer>
    </div>
  );
}
