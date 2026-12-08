import { useHost } from "@desk/module-sdk/web";
import type { LlmProvider } from "@desk/shared";
import { Button } from "@desk/ui/components/button";
import { Checkbox } from "@desk/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@desk/ui/components/dialog";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { errorMessage, llmApi, OVERVIEW_KEY } from "./api.ts";

// provider의 모델 목록을 가져와 골라 등록한다 (T6.11)

export function RemoteModelsDialog({
  provider,
  onClose,
}: {
  provider: LlmProvider;
  onClose: () => void;
}) {
  const host = useHost();
  const qc = useQueryClient();
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const remote = useQuery({
    queryKey: ["llm", "remote-models", provider.id],
    queryFn: () => llmApi.remoteModels(provider.id),
  });
  const registered = new Set(provider.models.map((m) => m.modelId));
  const q = filter.trim().toLowerCase();
  const items = (remote.data?.items ?? []).filter((id) => q === "" || id.toLowerCase().includes(q));

  const add = useMutation({
    mutationFn: () =>
      llmApi.addModels(
        provider.id,
        [...picked].map((modelId) => ({ modelId })),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: OVERVIEW_KEY });
      host.toast({ title: `모델 ${picked.size}개를 추가했습니다`, severity: "success" });
      onClose();
    },
    onError: (err) =>
      host.toast({ title: "추가하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const toggle = (id: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{provider.label} 모델 목록</DialogTitle>
          <DialogDescription>
            provider가 알려 준 모델 중에서 쓸 모델을 고르세요. 이미 등록한 모델은 표시만 합니다.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="llm-remote-filter">필터</Label>
          <Input
            id="llm-remote-filter"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="예: gpt, claude, mini"
          />
        </div>
        <div className="max-h-80 min-h-24 overflow-y-auto rounded-md border p-2">
          {remote.isPending && <p className="p-2 text-sm text-muted-foreground">불러오는 중…</p>}
          {remote.isError && (
            <p className="p-2 text-sm text-destructive">{errorMessage(remote.error)}</p>
          )}
          {remote.isSuccess && items.length === 0 && (
            <p className="p-2 text-sm text-muted-foreground">모델이 없습니다.</p>
          )}
          <ul className="space-y-1">
            {items.map((id, i) => {
              const already = registered.has(id);
              const cid = `llm-remote-${i}`;
              return (
                <li
                  key={id}
                  className="flex min-h-11 items-center gap-2 rounded px-1 py-0.5 hover:bg-muted sm:min-h-0"
                >
                  <Checkbox
                    id={cid}
                    checked={already || picked.has(id)}
                    disabled={already}
                    onCheckedChange={(v) => toggle(id, v === true)}
                  />
                  <Label
                    htmlFor={cid}
                    className="min-h-11 flex-1 font-mono text-xs font-normal wrap-anywhere sm:min-h-0"
                  >
                    {id}
                    {already && <span className="ml-2 text-muted-foreground">(등록됨)</span>}
                  </Label>
                </li>
              );
            })}
          </ul>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            닫기
          </Button>
          <Button disabled={picked.size === 0 || add.isPending} onClick={() => add.mutate()}>
            선택한 {picked.size}개 추가
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
