import { useHost, useNarrow, type AppProps } from "@desk/module-sdk/web";
import { Tabs, TabsList, TabsTrigger } from "@desk/ui/components/tabs";
import { useQuery } from "@tanstack/react-query";
import { HardDriveIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { backupApi } from "./api.ts";
import { Overview } from "./Overview.tsx";
import { RunsTab } from "./Runs.tsx";
import { SettingsTab } from "./SettingsTab.tsx";
import { SnapshotsTab } from "./Snapshots.tsx";
import { TargetsTab } from "./Targets.tsx";
import { UpgradeTab } from "./Upgrade.tsx";

// 백업 앱 (SPEC 7.22, T14.3~T14.9, T14.15): 개요(지금 백업, 암호), 저장소, 스냅샷(탐색/일부 복원/내보내기/전체 복원),
// 실행 기록, 설정(스케줄/보존), 업그레이드(버전, 새 버전 확인, 업그레이드 방법)

const TABS = ["overview", "targets", "snapshots", "runs", "settings", "upgrade"] as const;
type Tab = (typeof TABS)[number];
const LABEL: Record<Tab, string> = {
  overview: "개요",
  targets: "저장소",
  snapshots: "스냅샷",
  runs: "기록",
  settings: "설정",
  upgrade: "업그레이드",
};

const isTab = (v: string | undefined): v is Tab => TABS.some((t) => t === v);

export default function BackupApp({ params, windowId }: AppProps) {
  const host = useHost();
  const [tab, setTab] = useState<Tab>(isTab(params["tab"]) ? params["tab"] : "overview");
  const [ref, narrow] = useNarrow();
  const status = useQuery({
    queryKey: ["backup", "status"],
    queryFn: backupApi.status,
    refetchInterval: (q) => (q.state.data?.running != null ? 2000 : 15_000),
  });

  useEffect(() => {
    host.setWindowTitle(windowId, "백업");
  }, [host, windowId]);
  const [seen, setSeen] = useState(params["tab"]);
  if (params["tab"] !== seen) {
    setSeen(params["tab"]);
    if (isTab(params["tab"])) setTab(params["tab"]);
  }

  return (
    <div
      ref={ref}
      className="flex h-full flex-col bg-background text-foreground"
      data-testid="backup-app"
      data-narrow={narrow}
    >
      <header className="flex items-center gap-3 overflow-x-auto border-b px-3 py-2">
        <HardDriveIcon className="size-4 shrink-0 text-primary" />
        <Tabs value={tab} onValueChange={(v) => isTab(v) && setTab(v)}>
          <TabsList>
            {TABS.map((t) => (
              <TabsTrigger key={t} value={t} data-testid={`backup-tab-${t}`}>
                {LABEL[t]}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        {tab === "overview" && (
          <Overview status={status.data ?? null} onTab={setTab} narrow={narrow} />
        )}
        {tab === "targets" && <TargetsTab narrow={narrow} />}
        {tab === "snapshots" && <SnapshotsTab narrow={narrow} />}
        {tab === "runs" && <RunsTab narrow={narrow} />}
        {tab === "settings" && <SettingsTab narrow={narrow} />}
        {tab === "upgrade" && <UpgradeTab narrow={narrow} />}
      </div>
    </div>
  );
}
