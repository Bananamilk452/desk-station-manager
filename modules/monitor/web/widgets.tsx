import { apiRequest } from "@desk/module-sdk/web";
import { monitorOverviewSchema } from "@desk/shared";
import { useQuery } from "@tanstack/react-query";

// monitor 개요 조회 (대시보드 위젯 "시스템 자원", "백업 상태"가 함께 쓴다)

export function useOverview(visible: boolean, refreshMs: number) {
  return useQuery({
    queryKey: ["monitor", "widget", "overview"],
    queryFn: () => apiRequest("/api/monitor/overview", { schema: monitorOverviewSchema }),
    refetchInterval: visible ? refreshMs : false,
  });
}

export function pct(used: number | null, total: number | null): number | null {
  if (used === null || total === null || total <= 0) return null;
  return Math.round((used / total) * 100);
}
