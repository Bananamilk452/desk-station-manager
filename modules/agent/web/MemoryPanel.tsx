import { useHost } from "@desk/module-sdk/web";
import { Alert, AlertDescription } from "@desk/ui/components/alert";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import { Switch } from "@desk/ui/components/switch";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DownloadIcon, TrashIcon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { agentApi, errorMessage } from "./api.ts";

// 메모리 탭 (T6.53, T6.54): 목록/검색/출처 run/오염 표시/삭제/전체 삭제(재인증)/내보내기와 메모리 설정

const memSettings = z.object({
  memoryEnabled: z.boolean().default(true),
  memoryAutoRetain: z.boolean().default(true),
  memoryRetainToolResults: z.boolean().default(false),
  memoryExcludeModules: z.array(z.string()).default([]),
  memoryRecallTokens: z.number().default(2000),
});

export function MemoryPanel({ onOpenRun }: { onOpenRun: (id: string) => void }) {
  const host = useHost();
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ["agent", "memory", query],
    queryFn: () => agentApi.memory(query, 0),
  });
  const settings = useQuery({ queryKey: ["agent", "settings"], queryFn: agentApi.settings });
  const s = memSettings.parse(settings.data ?? {});
  const save = useMutation({
    mutationFn: async (patch: Partial<z.infer<typeof memSettings>>) => {
      const current = await agentApi.settings();
      await agentApi.saveSettings({ ...current, ...patch });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["agent", "settings"] }),
    onError: (err) => setError(errorMessage(err)),
  });
  const forget = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => host.withReauth(fn),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["agent", "memory"] }),
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <div className="flex flex-col gap-4 p-4 text-sm" data-testid="memory-panel">
      <div className="grid grid-cols-2 gap-3 rounded-md border p-3">
        <label className="flex items-center justify-between gap-2">
          장기 메모리 사용
          <Switch
            checked={s.memoryEnabled}
            onCheckedChange={(v) => save.mutate({ memoryEnabled: v })}
          />
        </label>
        <label className="flex items-center justify-between gap-2">
          대화 끝나면 자동 저장
          <Switch
            checked={s.memoryAutoRetain}
            onCheckedChange={(v) => save.mutate({ memoryAutoRetain: v })}
          />
        </label>
        <label className="flex items-center justify-between gap-2">
          도구 결과 원문도 저장 (메일 본문 등)
          <Switch
            checked={s.memoryRetainToolResults}
            onCheckedChange={(v) => save.mutate({ memoryRetainToolResults: v })}
          />
        </label>
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="mem-exclude">저장 제외 모듈</Label>
          <Input
            id="mem-exclude"
            className="h-8 w-48"
            placeholder="mail, files"
            defaultValue={s.memoryExcludeModules.join(", ")}
            onBlur={(e) =>
              save.mutate({
                memoryExcludeModules: e.target.value
                  .split(",")
                  .map((x) => x.trim())
                  .filter(Boolean),
              })
            }
          />
        </div>
        <div className="col-span-2 flex items-center justify-between gap-2">
          <Label htmlFor="mem-tokens">recall 토큰 예산</Label>
          <Input
            id="mem-tokens"
            type="number"
            className="h-8 w-32"
            min={200}
            max={8000}
            defaultValue={s.memoryRecallTokens}
            onBlur={(e) =>
              save.mutate({
                memoryRecallTokens: Math.min(8000, Math.max(200, Number(e.target.value) || 2000)),
              })
            }
          />
        </div>
      </div>
      {list.data !== undefined && !list.data.available && (
        <Alert>
          <AlertDescription>
            메모리 서버(Hindsight)가 꺼져 있거나 준비되지 않았습니다. compose에서{" "}
            <code>COMPOSE_PROFILES=memory</code>로 켜고, LLM 설정에서 &quot;메모리&quot; 용도 모델을
            고르세요.
          </AlertDescription>
        </Alert>
      )}
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(q);
        }}
      >
        <Input
          aria-label="기억 검색"
          placeholder="기억 검색"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <Button type="submit" variant="outline">
          검색
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => window.open("/api/agent/memory/export", "_blank")}
        >
          <DownloadIcon />
          내보내기
        </Button>
        <Button
          type="button"
          variant="destructive"
          onClick={() => {
            if (window.confirm("모든 기억을 지웁니다. 되돌릴 수 없습니다. 계속할까요?"))
              forget.mutate(() => agentApi.forgetAll());
          }}
        >
          전체 삭제
        </Button>
      </form>
      {error !== null && <p className="text-xs text-destructive">{error}</p>}
      <div className="divide-y rounded-md border">
        {(list.data?.items ?? []).map((m) => (
          <div key={m.id} className="flex items-start gap-2 p-2" data-testid="memory-item">
            <div className="min-w-0 flex-1">
              <p>{m.text}</p>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {m.date !== null && <span>{m.date.slice(0, 10)}</span>}
                {m.type !== null && <Badge variant="outline">{m.type}</Badge>}
                {m.tainted && <Badge variant="destructive">외부 콘텐츠 출처</Badge>}
                {m.runId !== null && (
                  <button
                    type="button"
                    className="underline"
                    onClick={() => onOpenRun(m.runId ?? "")}
                  >
                    출처 대화
                  </button>
                )}
              </div>
            </div>
            <Button
              size="icon"
              variant="ghost"
              aria-label="기억 삭제"
              onClick={() => forget.mutate(() => agentApi.forgetItem(m.id))}
            >
              <TrashIcon />
            </Button>
          </div>
        ))}
        {list.data?.available === true && list.data.items.length === 0 && (
          <p className="p-3 text-muted-foreground">저장된 기억이 없습니다.</p>
        )}
      </div>
      {list.data !== undefined && list.data.total > list.data.items.length && (
        <p className="text-xs text-muted-foreground">
          전체 {list.data.total}개 중 {list.data.items.length}개
        </p>
      )}
    </div>
  );
}
