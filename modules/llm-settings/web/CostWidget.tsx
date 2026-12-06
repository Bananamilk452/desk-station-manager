import type { WidgetProps } from "@desk/module-sdk/web";
import { Progress } from "@desk/ui/components/progress";
import { useQuery } from "@tanstack/react-query";
import { formatCost, llmApi } from "./api.ts";

// 대시보드 위젯 "LLM 비용" (T12.19): 이번 달 합계와 예산

export default function CostWidget({ visible, refreshMs }: WidgetProps) {
  const q = useQuery({
    queryKey: ["llm", "widget", "month"],
    queryFn: () => llmApi.usage("month"),
    refetchInterval: visible ? refreshMs : false,
  });
  if (q.isError) return <p className="text-sm text-destructive">비용을 불러오지 못했습니다</p>;
  const b = q.data?.budget;
  const currency = q.data?.currency ?? "USD";
  return (
    <div className="flex h-full flex-col justify-center gap-1.5 text-sm">
      <p className="text-2xl font-semibold tabular-nums" data-testid="llm-month-cost">
        {formatCost(b?.monthCost ?? 0, currency)}
      </p>
      {b?.monthlyBudget != null ? (
        <>
          <Progress value={Math.min(100, (b.ratio ?? 0) * 100)} />
          <p className="text-xs text-muted-foreground">
            예산 {formatCost(b.monthlyBudget, currency)} 중 {Math.round((b.ratio ?? 0) * 100)}%
            {b.blocked && <span className="text-destructive"> · 호출 차단 중</span>}
          </p>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">이번 달 · 예산 없음</p>
      )}
    </div>
  );
}
