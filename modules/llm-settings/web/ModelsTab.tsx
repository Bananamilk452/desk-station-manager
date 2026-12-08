import { useHost } from "@desk/module-sdk/web";
import {
  LLM_PURPOSE_IDS,
  LLM_PURPOSE_LABELS,
  type LlmOverview,
  type LlmProvider,
  type LlmPurposeId,
} from "@desk/shared";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@desk/ui/components/card";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@desk/ui/components/select";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { DownloadIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { errorMessage, llmApi, modelOptions, OVERVIEW_KEY } from "./api.ts";
import { RemoteModelsDialog } from "./RemoteModelsDialog.tsx";

// 모델 탭 (T6.11): provider별 모델 등록과 용도별 기본 모델

const NONE = "__none";

const PURPOSE_HELP: Record<LlmPurposeId, string> = {
  agent: "에이전트 대화와 도구 사용. 도구 호출을 잘하는 모델을 고르세요.",
  fast: "분류, 제목 짓기 같은 짧은 작업.",
  summary: "메일/문서 요약.",
  memory:
    "Hindsight 메모리 서버가 내부에서 쓰는 LLM(사실 추출, 정리)입니다. 호출이 많으니 싼 모델을 권장합니다.",
};

export function ModelsTab({ overview, narrow }: { overview: LlmOverview; narrow: boolean }) {
  const [fetchFor, setFetchFor] = useState<string | null>(null);
  const fetchProvider = overview.providers.find((p) => p.id === fetchFor);

  return (
    <div className="grid gap-4">
      {overview.providers.length === 0 && (
        <p className="py-8 text-center text-sm text-muted-foreground">
          먼저 Provider 탭에서 provider를 연결하세요.
        </p>
      )}
      {overview.providers.map((p) => (
        <ProviderModels
          key={p.id}
          provider={p}
          narrow={narrow}
          canList={overview.registry.find((r) => r.id === p.providerId)?.canListModels ?? false}
          onFetch={() => setFetchFor(p.id)}
        />
      ))}
      <DefaultsCard overview={overview} narrow={narrow} />
      {fetchProvider !== undefined && (
        <RemoteModelsDialog provider={fetchProvider} onClose={() => setFetchFor(null)} />
      )}
    </div>
  );
}

function ProviderModels({
  provider: p,
  narrow,
  canList,
  onFetch,
}: {
  provider: LlmProvider;
  narrow: boolean;
  canList: boolean;
  onFetch: () => void;
}) {
  const host = useHost();
  const qc = useQueryClient();
  const [modelId, setModelId] = useState("");
  const refresh = () => void qc.invalidateQueries({ queryKey: OVERVIEW_KEY });

  const add = useMutation({
    mutationFn: (id: string) => llmApi.addModels(p.id, [{ modelId: id }]),
    onSuccess: () => {
      setModelId("");
      refresh();
    },
    onError: (err) =>
      host.toast({ title: "추가하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => llmApi.deleteModel(id),
    onSuccess: refresh,
    onError: (err) =>
      host.toast({ title: "지우지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const inputId = `llm-model-add-${p.id}`;

  return (
    <Card data-testid="llm-provider-models">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {p.label}
          {!p.enabled && <Badge variant="outline">꺼짐</Badge>}
        </CardTitle>
        <CardDescription>등록한 모델 {p.models.length}개</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {p.models.length > 0 && (
          <ul className="divide-y rounded-md border">
            {p.models.map((m) => (
              <li
                key={m.id}
                className={cn(
                  "flex items-center gap-2 text-sm",
                  narrow ? "min-h-11 py-1 pr-1 pl-3" : "px-3 py-1.5",
                )}
                data-testid="llm-model-row"
              >
                <span className="min-w-0 flex-1 truncate font-mono text-xs">
                  {m.modelId}
                  {m.label !== null && m.label !== m.modelId && (
                    <span
                      className={cn(
                        "font-sans text-muted-foreground",
                        narrow ? "block truncate" : "ml-2",
                      )}
                    >
                      {m.label}
                    </span>
                  )}
                </span>
                {!m.priced && (
                  <Badge variant="outline" className="shrink-0 border-amber-500 text-amber-600">
                    단가 미설정
                  </Badge>
                )}
                <Button
                  size="icon-sm"
                  variant="ghost"
                  className={cn(narrow && "touch-target")}
                  aria-label={`${m.modelId} 지우기`}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(m.id)}
                >
                  <Trash2Icon />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const id = modelId.trim();
            if (id !== "") add.mutate(id);
          }}
        >
          <div className={cn("min-w-48 flex-1 space-y-1.5", narrow && "basis-full")}>
            <Label htmlFor={inputId}>모델 ID 직접 추가</Label>
            <Input
              id={inputId}
              className="font-mono"
              value={modelId}
              onChange={(e) => setModelId(e.target.value)}
              placeholder="예: gpt-5-mini"
              spellCheck={false}
            />
          </div>
          <Button
            type="submit"
            variant="outline"
            className={cn(narrow && "min-h-11 flex-1")}
            disabled={add.isPending || modelId.trim() === ""}
          >
            <PlusIcon />
            추가
          </Button>
          {canList && (
            <Button
              type="button"
              variant="outline"
              className={cn(narrow && "min-h-11 flex-1")}
              onClick={onFetch}
            >
              <DownloadIcon />
              목록 가져오기
            </Button>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

function DefaultsCard({ overview, narrow }: { overview: LlmOverview; narrow: boolean }) {
  const host = useHost();
  const qc = useQueryClient();
  const options = modelOptions(overview);
  const settings = overview.settings;

  const save = useMutation({
    mutationFn: (defaults: LlmOverview["settings"]["defaults"]) =>
      llmApi.saveSettings({ ...settings, defaults }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: OVERVIEW_KEY });
      host.toast({ title: "기본 모델을 저장했습니다", severity: "success" });
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const change = (purpose: LlmPurposeId, value: string) => {
    const next: LlmOverview["settings"]["defaults"] = {};
    for (const p of LLM_PURPOSE_IDS) {
      const v = p === purpose ? (value === NONE ? undefined : value) : settings.defaults[p];
      if (v !== undefined) next[p] = v;
    }
    save.mutate(next);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>용도별 기본 모델</CardTitle>
        <CardDescription>
          기능은 여기서 정한 모델을 씁니다. 정하지 않은 용도는 해당 기능이 꺼지거나 에이전트 모델을
          대신 씁니다.
        </CardDescription>
      </CardHeader>
      <CardContent className={cn("grid gap-4", !narrow && "sm:grid-cols-2")}>
        {LLM_PURPOSE_IDS.map((purpose) => {
          const id = `llm-default-${purpose}`;
          const current = settings.defaults[purpose];
          const value =
            current !== undefined && options.some((o) => o.id === current) ? current : NONE;
          return (
            <div key={purpose} className="space-y-1.5">
              <Label htmlFor={id}>{LLM_PURPOSE_LABELS[purpose]}</Label>
              <Select
                value={value}
                onValueChange={(v) => change(purpose, v)}
                disabled={save.isPending}
              >
                <SelectTrigger
                  id={id}
                  className="w-full"
                  data-testid={`llm-default-select-${purpose}`}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>선택 안 함</SelectItem>
                  {options.map((o) => (
                    <SelectItem key={o.id} value={o.id}>
                      {o.providerLabel} / {o.modelId}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{PURPOSE_HELP[purpose]}</p>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
