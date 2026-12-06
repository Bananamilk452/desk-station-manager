import {
  AiResultPanel,
  ExtractEditor,
  type AiRunRequest,
  type AiRunState,
} from "@desk/module-ai-actions/web/AiActions";
import { useHost } from "@desk/module-sdk/web";
import { unifiedDiff } from "@desk/shared";
import { Button } from "@desk/ui/components/button";
import { cn } from "@desk/ui/lib/utils";
import { useMemo, useState } from "react";
import { notesApi } from "./api.ts";

// 메모 AI 액션 결과와 적용 (T10.20). 교정/번역은 diff를 보여 주고, 적용할 때 실행 시점 etag로 저장한다
// (그사이 메모가 바뀌었으면 충돌로 실패한다). 분류는 태그를 덧붙이고, 추출은 고른 항목만 만든다.

function DiffView({ diff }: { diff: string }) {
  return (
    <pre
      className="max-h-72 overflow-auto rounded-md border bg-background p-2 font-mono text-xs leading-5"
      data-testid="ai-diff"
    >
      {diff.split("\n").map((line, i) => (
        <div
          key={i}
          className={cn(
            line.startsWith("+") &&
              !line.startsWith("+++") &&
              "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
            line.startsWith("-") &&
              !line.startsWith("---") &&
              "bg-red-500/15 text-red-700 dark:text-red-300",
            line.startsWith("@@") && "text-muted-foreground",
          )}
        >
          {line || " "}
        </div>
      ))}
    </pre>
  );
}

export function NoteAiPanel({
  ai,
  rel,
  absPath,
  content,
  onApplied,
  onRun,
  onClose,
}: {
  ai: AiRunState;
  /** 볼트 기준 경로 (저장 API) */
  rel: string;
  /** 파일 볼륨 경로 (AI 액션 대상, 링크) */
  absPath: string;
  /** 지금 편집기 내용 (diff의 왼쪽) */
  content: string;
  onApplied: () => void;
  onRun: (req: AiRunRequest) => void;
  onClose: () => void;
}) {
  const host = useHost();
  const [busy, setBusy] = useState(false);
  const action = ai.request?.actionId;
  const rewrite = (action === "proofread" || action === "translate") && ai.status === "done";
  const next = useMemo(() => {
    if (!rewrite) return "";
    // 결과 끝 줄바꿈은 원문에 맞춘다
    const body = ai.text.replace(/\s+$/, "");
    return content.endsWith("\n") ? `${body}\n` : body;
  }, [rewrite, ai.text, content]);
  const diff = useMemo(
    () => (rewrite ? unifiedDiff(content, next, { fromLabel: rel, toLabel: rel }) : ""),
    [rewrite, content, next, rel],
  );

  const save = async (text: string, what: string) => {
    if (ai.meta?.etag === null || ai.meta === null) return;
    setBusy(true);
    try {
      await notesApi.save(rel, text, ai.meta.etag);
      host.toast({ title: `${what} 적용했습니다`, severity: "success" });
      onApplied();
      onClose();
    } catch (err) {
      host.toast({
        title: "적용하지 못했습니다",
        body: `${err instanceof Error ? err.message : String(err)} (다시 실행해 최신 내용으로 만드세요)`,
        severity: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const actions =
    ai.result?.kind === "extract" ? (
      <ExtractEditor
        key={ai.meta?.createdAt}
        items={ai.result.data.items}
        source={{ kind: "note", id: absPath }}
        onDone={onClose}
      />
    ) : ai.result?.kind === "classify" ? (
      (() => {
        const tag = ai.result.data.label.replace(/[\s#,]+/g, "_");
        const has = new RegExp(`(^|\\s)#${tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`).test(
          content,
        );
        return (
          <Button
            size="sm"
            disabled={busy || has}
            onClick={() => void save(`${content.replace(/\s+$/, "")}\n\n#${tag}\n`, "태그를")}
            data-testid="ai-apply-tag"
          >
            {has ? `#${tag} 태그가 이미 있습니다` : `#${tag} 태그 붙이기`}
          </Button>
        );
      })()
    ) : rewrite ? (
      <div className="w-full space-y-2">
        {next === content ? (
          <p className="text-xs text-muted-foreground">바꿀 곳이 없습니다.</p>
        ) : (
          <DiffView diff={diff} />
        )}
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={busy || next === content}
            onClick={() => void save(next, action === "proofread" ? "교정을" : "번역을")}
            data-testid="ai-apply-rewrite"
          >
            메모에 적용
          </Button>
          <Button size="sm" variant="outline" onClick={onClose}>
            버리기
          </Button>
        </div>
      </div>
    ) : undefined;

  return (
    <AiResultPanel
      state={ai}
      onClose={onClose}
      onRegenerate={() => {
        if (ai.request !== null) onRun({ ...ai.request, regenerate: true });
      }}
      actions={actions}
      hideTextWhenDone={rewrite}
      className="max-h-[50%] shrink-0 overflow-y-auto"
    />
  );
}
