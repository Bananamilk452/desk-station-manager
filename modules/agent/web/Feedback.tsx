import { Button } from "@desk/ui/components/button";
import { Input } from "@desk/ui/components/input";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ThumbsDownIcon, ThumbsUpIcon } from "lucide-react";
import { useState } from "react";
import { agentApi, errorMessage, type FeedbackItem } from "./api.ts";

// 답변 피드백 버튼 (T15.18): 👍/👎, 👎이면 무엇이 별로였는지 한 줄. 같은 버튼을 다시 누르면 지운다.
// 👎 코멘트는 장기 메모리에 사용자 피드백으로 저장된다 (메모리가 켜져 있을 때).

export function Feedback({
  runId,
  eventIndex,
  current,
}: {
  runId: string;
  eventIndex: number;
  current: FeedbackItem | undefined;
}) {
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [comment, setComment] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (v: { rating: 1 | -1 | 0; comment?: string }) =>
      agentApi.setFeedback(runId, eventIndex, v.rating, v.comment),
    onSuccess: async (r, v) => {
      setAsking(false);
      setComment("");
      setNote(v.rating === -1 && r.remembered ? "다음부터 참고하도록 기억했습니다" : null);
      await qc.invalidateQueries({ queryKey: ["agent", "feedback", runId] });
    },
    onError: (err) => setNote(errorMessage(err)),
  });
  const rating = current?.rating;

  return (
    <div className="mt-1 flex flex-col gap-1" data-testid="feedback">
      <div className="flex items-center gap-1 text-muted-foreground">
        <Button
          size="icon"
          variant="ghost"
          className={cn("size-6", rating === 1 && "text-primary")}
          aria-label="좋은 답변"
          aria-pressed={rating === 1}
          disabled={save.isPending}
          onClick={() => save.mutate({ rating: rating === 1 ? 0 : 1 })}
        >
          <ThumbsUpIcon className="size-3.5" />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className={cn("size-6", rating === -1 && "text-destructive")}
          aria-label="아쉬운 답변"
          aria-pressed={rating === -1}
          disabled={save.isPending}
          onClick={() => {
            if (rating === -1) save.mutate({ rating: 0 });
            else setAsking((a) => !a);
          }}
        >
          <ThumbsDownIcon className="size-3.5" />
        </Button>
        {current?.comment != null && current.comment !== "" && (
          <span className="truncate text-xs" title={current.comment}>
            “{current.comment}”
          </span>
        )}
        {note !== null && <span className="text-xs">{note}</span>}
      </div>
      {asking && (
        <form
          className="flex max-w-md items-center gap-1"
          onSubmit={(ev) => {
            ev.preventDefault();
            save.mutate({
              rating: -1,
              ...(comment.trim() === "" ? {} : { comment: comment.trim() }),
            });
          }}
        >
          <Input
            autoFocus
            className="h-7 text-xs"
            maxLength={2000}
            placeholder="무엇이 아쉬웠나요? (선택, 다음부터 참고합니다)"
            aria-label="피드백 내용"
            value={comment}
            onChange={(ev) => setComment(ev.target.value)}
          />
          <Button type="submit" size="sm" className="h-7" disabled={save.isPending}>
            보내기
          </Button>
        </form>
      )}
    </div>
  );
}
