import { useHost } from "@desk/module-sdk/web";
import type { LlmOverview, LlmProvider, RegistryEntry } from "@desk/shared";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@desk/ui/components/alert-dialog";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Switch } from "@desk/ui/components/switch";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BotIcon, CircleAlertIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import { errorMessage, llmApi, OVERVIEW_KEY } from "./api.ts";
import { KIND_LABEL, ProviderDialog } from "./ProviderDialog.tsx";
import { RemoteModelsDialog } from "./RemoteModelsDialog.tsx";

// Provider 탭 (T6.10): 연결된 provider 목록, 연결 테스트, 켜기/끄기, 추가/수정/삭제

type DialogState = { type: "edit"; provider: LlmProvider | null } | null;
interface Created {
  id: string;
  label: string;
  canListModels: boolean;
}

export function ProvidersTab({
  overview,
  narrow,
  onShowModels,
}: {
  overview: LlmOverview;
  narrow: boolean;
  onShowModels: () => void;
}) {
  const host = useHost();
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<DialogState>(null);
  const [removing, setRemoving] = useState<LlmProvider | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [fetchFor, setFetchFor] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, { ok: boolean; message: string }>>({});
  const refresh = () => void qc.invalidateQueries({ queryKey: OVERVIEW_KEY });

  const test = useMutation({
    mutationFn: (p: LlmProvider) => llmApi.testProvider(p.id),
    onSuccess: (res, p) => {
      setTests((t) => ({ ...t, [p.id]: res }));
      refresh();
      host.toast({
        title: res.ok ? "연결 정상" : "연결 실패",
        body: res.message,
        severity: res.ok ? "success" : "error",
      });
    },
    onError: (err) =>
      host.toast({ title: "테스트하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const toggle = useMutation({
    mutationFn: ({ p, enabled }: { p: LlmProvider; enabled: boolean }) =>
      host.withReauth(() => llmApi.updateProvider(p.id, { enabled })),
    onSuccess: refresh,
    onError: (err) =>
      host.toast({ title: "바꾸지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const remove = useMutation({
    mutationFn: (p: LlmProvider) => host.withReauth(() => llmApi.deleteProvider(p.id)),
    onSuccess: () => {
      setRemoving(null);
      refresh();
      host.toast({ title: "provider를 지웠습니다", severity: "success" });
    },
    onError: (err) =>
      host.toast({ title: "지우지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const registryOf = (p: LlmProvider): RegistryEntry | undefined =>
    overview.registry.find((r) => r.id === p.providerId);
  const fetchProvider = overview.providers.find((p) => p.id === fetchFor);

  return (
    <div className="grid gap-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          에이전트와 요약 같은 기능이 쓸 LLM provider를 연결합니다. 키는 서버에 암호화해 저장합니다.
        </p>
        <Button
          size={narrow ? "default" : "sm"}
          className={cn(narrow && "touch-target shrink-0")}
          onClick={() => setDialog({ type: "edit", provider: null })}
          data-testid="llm-provider-add"
        >
          <PlusIcon />
          추가
        </Button>
      </div>
      {overview.providers.length === 0 && (
        <div className="flex flex-col items-center gap-3 py-16 text-center text-muted-foreground">
          <BotIcon className="size-10 opacity-40" />
          <p>연결된 provider가 없습니다. 오른쪽 위의 “추가”로 시작하세요.</p>
        </div>
      )}
      {overview.providers.map((p) => {
        const reg = registryOf(p);
        const result = tests[p.id];
        const testing = test.isPending && test.variables.id === p.id;
        return (
          <section
            key={p.id}
            className={cn(
              "rounded-lg border bg-card",
              narrow ? "p-3" : "p-4",
              !p.enabled && "opacity-70",
            )}
            data-testid="llm-provider-row"
            data-status={p.status}
          >
            {/* 좁은 화면 (모바일): 정보 아래에 스위치와 버튼을 한 줄씩 쌓는다 */}
            <div className={cn("flex gap-3", narrow ? "flex-col" : "items-start")}>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-medium">{p.label}</h3>
                  <span className="text-xs text-muted-foreground">
                    {reg?.label ?? p.providerId}
                    {reg !== undefined && ` · ${KIND_LABEL[reg.kind]}`}
                  </span>
                  {p.status === "ok" ? (
                    <Badge variant="secondary">정상</Badge>
                  ) : p.status === "error" ? (
                    <Badge variant="destructive">오류</Badge>
                  ) : (
                    <Badge variant="outline">확인 안 됨</Badge>
                  )}
                  {!p.enabled && <Badge variant="outline">꺼짐</Badge>}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  모델 {p.models.length}개
                  {p.secretsSet.length > 0 && ` · 저장된 키: ${p.secretsSet.join(", ")}`}
                </p>
                {p.lastError !== null && (
                  <p className="mt-2 flex items-start gap-1 text-xs wrap-anywhere text-destructive">
                    <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0" />
                    {p.lastError}
                  </p>
                )}
                {result !== undefined && (
                  <p
                    className={cn(
                      "mt-2 text-xs",
                      result.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive",
                    )}
                    data-testid="llm-test-result"
                  >
                    {result.ok ? "✓" : "✗"} {result.message}
                  </p>
                )}
              </div>
              <div
                className={cn(
                  "flex shrink-0 flex-col gap-2",
                  narrow ? "items-stretch" : "items-end",
                )}
              >
                <div
                  className={cn("flex items-center gap-2", narrow && "min-h-11 justify-between")}
                >
                  <label
                    htmlFor={`llm-enabled-${p.id}`}
                    className={cn("text-muted-foreground", narrow ? "text-sm" : "text-xs")}
                  >
                    사용
                  </label>
                  <Switch
                    id={`llm-enabled-${p.id}`}
                    checked={p.enabled}
                    disabled={toggle.isPending}
                    onCheckedChange={(enabled) => toggle.mutate({ p, enabled })}
                    aria-label={`${p.label} 사용`}
                  />
                </div>
                <div
                  className={cn(
                    "flex flex-wrap gap-1.5",
                    narrow ? "[&>button]:min-h-11 [&>button]:flex-1" : "justify-end",
                  )}
                >
                  <Button
                    size={narrow ? "default" : "sm"}
                    variant="outline"
                    onClick={() => test.mutate(p)}
                    disabled={testing}
                    data-testid="llm-test-button"
                  >
                    <RefreshCwIcon className={cn(testing && "animate-spin")} />
                    연결 테스트
                  </Button>
                  <Button
                    size={narrow ? "default" : "sm"}
                    variant="outline"
                    onClick={() => setDialog({ type: "edit", provider: p })}
                  >
                    수정
                  </Button>
                  <Button
                    size={narrow ? "default" : "sm"}
                    variant="ghost"
                    className="text-destructive"
                    onClick={() => setRemoving(p)}
                  >
                    지우기
                  </Button>
                </div>
              </div>
            </div>
          </section>
        );
      })}

      {dialog !== null && (
        <ProviderDialog
          registry={overview.registry}
          provider={dialog.provider}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            refresh();
          }}
          onCreated={(id, entry, label) => {
            setDialog(null);
            refresh();
            setCreated({ id, label, canListModels: entry.canListModels });
          }}
        />
      )}

      <AlertDialog open={created !== null} onOpenChange={(o) => !o && setCreated(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{created?.label}을(를) 연결했습니다</AlertDialogTitle>
            <AlertDialogDescription>
              쓸 모델을 등록해야 기능에서 고를 수 있습니다.
              {created?.canListModels === true
                ? " provider에서 모델 목록을 가져올까요?"
                : " 이 provider는 목록을 주지 않으므로 모델 탭에서 모델 ID를 직접 넣으세요."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>나중에</AlertDialogCancel>
            {created?.canListModels === true ? (
              <AlertDialogAction
                onClick={() => {
                  setFetchFor(created.id);
                  setCreated(null);
                }}
              >
                모델 목록 가져오기
              </AlertDialogAction>
            ) : (
              <AlertDialogAction
                onClick={() => {
                  setCreated(null);
                  onShowModels();
                }}
              >
                모델 탭으로
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {fetchProvider !== undefined && (
        <RemoteModelsDialog provider={fetchProvider} onClose={() => setFetchFor(null)} />
      )}

      <AlertDialog open={removing !== null} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{removing?.label} provider를 지울까요?</AlertDialogTitle>
            <AlertDialogDescription>
              저장된 키와 등록한 모델이 지워지고, 이 provider의 모델을 기본으로 쓰던 기능은 다른
              모델을 골라야 합니다. 사용 기록은 남습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => removing !== null && remove.mutate(removing)}
              disabled={remove.isPending}
            >
              지우기 (본인 확인)
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
