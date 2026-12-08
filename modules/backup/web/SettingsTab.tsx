import { useHost } from "@desk/module-sdk/web";
import { Button } from "@desk/ui/components/button";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import { Switch } from "@desk/ui/components/switch";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { backupSettingsSchema, type BackupSettings } from "../manifest.ts";
import { backupApi } from "./api.ts";
import { errorMessage } from "./common.tsx";

// 스케줄과 보존 정책 (T14.5). 시각은 소유자 시간대 기준 cron

export function SettingsTab({ narrow }: { narrow: boolean }) {
  const q = useQuery({ queryKey: ["backup", "settings"], queryFn: backupApi.settings });
  if (q.data === undefined)
    return <p className="p-4 text-sm text-muted-foreground">불러오는 중…</p>;
  return <SettingsForm initial={backupSettingsSchema.parse(q.data.values)} narrow={narrow} />;
}

function SettingsForm({ initial, narrow }: { initial: BackupSettings; narrow: boolean }) {
  const host = useHost();
  const qc = useQueryClient();
  const [v, setV] = useState(initial);
  const set = <K extends keyof BackupSettings>(k: K, val: BackupSettings[K]) =>
    setV((p) => ({ ...p, [k]: val }));
  const save = useMutation({
    mutationFn: () => backupApi.saveSettings(v),
    onSuccess: () => {
      host.toast({ title: "저장했습니다", severity: "success" });
      void qc.invalidateQueries({ queryKey: ["backup"] });
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const num = (
    k: "keepDaily" | "keepWeekly" | "keepMonthly" | "checkReadDataPercent" | "exportRetentionHours",
  ) => (
    <Input
      type="number"
      min={0}
      value={v[k]}
      onChange={(e) => set(k, Math.max(0, Number(e.target.value) || 0))}
      className="w-24"
    />
  );
  return (
    <div
      className={cn("flex max-w-xl flex-col gap-5 text-sm", narrow ? "p-3" : "p-4")}
      data-testid="backup-settings"
    >
      <section className="flex flex-col gap-3">
        <h3 className="font-medium">정기 백업</h3>
        <label className="flex items-center gap-2">
          <Switch checked={v.scheduleEnabled} onCheckedChange={(c) => set("scheduleEnabled", c)} />{" "}
          켜기
        </label>
        <div className="flex flex-col gap-1">
          <Label>시각 (cron: 분 시 일 월 요일)</Label>
          <Input
            value={v.schedule}
            onChange={(e) => set("schedule", e.target.value)}
            className="font-mono"
            data-testid="backup-schedule"
          />
          <p className="text-xs text-muted-foreground">
            예: 30 3 * * * (매일 03:30), 0 */6 * * * (6시간마다)
          </p>
        </div>
      </section>
      <section className="flex flex-col gap-3">
        <h3 className="font-medium">보존 정책 (restic forget --prune)</h3>
        <label className="flex items-center gap-2">
          <Switch
            checked={v.pruneAfterBackup}
            onCheckedChange={(c) => set("pruneAfterBackup", c)}
          />{" "}
          백업 뒤 적용
        </label>
        <div className="flex flex-wrap gap-4">
          <div className="flex items-center gap-2">일별 {num("keepDaily")}</div>
          <div className="flex items-center gap-2">주별 {num("keepWeekly")}</div>
          <div className="flex items-center gap-2">월별 {num("keepMonthly")}</div>
        </div>
      </section>
      <section className="flex flex-col gap-3">
        <h3 className="font-medium">저장소 검사 (restic check)</h3>
        <div className="flex flex-col gap-1">
          <Label>시각 (cron)</Label>
          <Input
            value={v.checkSchedule}
            onChange={(e) => set("checkSchedule", e.target.value)}
            className="font-mono"
          />
        </div>
        <div className="flex items-center gap-2">
          데이터 읽기 비율(%) {num("checkReadDataPercent")}
        </div>
      </section>
      <section className="flex flex-col gap-3">
        <h3 className="font-medium">대상</h3>
        <label className="flex items-center gap-2">
          <Switch
            checked={v.includeHindsight}
            onCheckedChange={(c) => set("includeHindsight", c)}
          />{" "}
          에이전트 메모리 DB (memory 프로필)
        </label>
        <label className="flex items-center gap-2">
          <Switch
            checked={v.includeKdeconnect}
            onCheckedChange={(c) => set("includeKdeconnect", c)}
          />{" "}
          폰 연결 정보 (kdeconnect-state)
        </label>
        <p className="text-xs text-muted-foreground">
          Tailscale 노드 상태(ts-state)는 root 소유라 넣지 않습니다. 복원 뒤 TS_AUTHKEY로 다시
          로그인하세요.
        </p>
        <div className="flex items-center gap-2">
          내보낸 아카이브 보관(시간) {num("exportRetentionHours")}
        </div>
      </section>
      <Button
        className={narrow ? "h-11 self-stretch" : "self-start"}
        onClick={() => save.mutate()}
        disabled={save.isPending}
        data-testid="backup-settings-save"
      >
        저장
      </Button>
    </div>
  );
}
