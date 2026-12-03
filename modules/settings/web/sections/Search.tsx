import { apiRequest, useHost } from "@desk/module-sdk/web";
import { reindexProgressSchema, searchStatusSchema, type ReindexProgress } from "@desk/search";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@desk/ui/components/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@desk/ui/components/table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { z } from "zod";
import { errorMessage, formatDate, SectionHeader } from "./common.tsx";

// 검색 (T5.6, T5.11): 엔진 상태, 소스별 문서 수, 전체 재인덱싱(손상/불일치 복구)

const STATUS_LABEL = {
  ok: "정상",
  degraded: "준비 중",
  down: "연결 안 됨",
  disabled: "꺼짐",
} as const;

export function SearchSection() {
  const host = useHost();
  const qc = useQueryClient();
  const [progress, setProgress] = useState<ReindexProgress | null>(null);
  const status = useQuery({
    queryKey: ["search", "status"],
    queryFn: () => apiRequest("/api/search/status", { schema: searchStatusSchema }),
    refetchInterval: progress?.phase === "running" ? 2000 : false,
  });

  useEffect(
    () =>
      host.events.subscribe("search", "reindex", (data) => {
        const p = reindexProgressSchema.safeParse(data);
        if (!p.success) return;
        setProgress(p.data);
        if (p.data.phase !== "running")
          void qc.invalidateQueries({ queryKey: ["search", "status"] });
      }),
    [host, qc],
  );

  const reindex = useMutation({
    mutationFn: () =>
      apiRequest("/api/search/reindex", {
        method: "POST",
        body: { force: true },
        schema: z.object({ jobId: z.string() }),
      }),
    onSuccess: (r) => {
      setProgress({
        jobId: r.jobId,
        source: null,
        phase: "running",
        processed: 0,
        indexed: 0,
        removed: 0,
      });
      host.toast({ title: "재인덱싱을 시작했습니다", severity: "info" });
    },
    onError: (err) =>
      host.toast({
        title: "재인덱싱을 시작하지 못했습니다",
        body: errorMessage(err),
        severity: "error",
      }),
  });

  const s = status.data;
  const engine = s?.engine;
  return (
    <>
      <SectionHeader
        title="검색"
        description="통합 검색 인덱스(Meilisearch)입니다. 원본은 각 앱의 데이터이고, 인덱스가 어긋나면 다시 만들면 됩니다."
        actions={
          <Button
            variant="outline"
            size="sm"
            disabled={
              engine?.configured !== true || reindex.isPending || progress?.phase === "running"
            }
            onClick={() => reindex.mutate()}
          >
            <RefreshCwIcon className={progress?.phase === "running" ? "animate-spin" : ""} />
            전체 재인덱싱
          </Button>
        }
      />
      <div className="grid gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              검색 엔진
              {engine !== undefined && (
                <Badge
                  variant={engine.status === "ok" ? "secondary" : "destructive"}
                  data-testid="search-engine-status"
                >
                  {STATUS_LABEL[engine.status]}
                </Badge>
              )}
            </CardTitle>
            <CardDescription>
              {engine?.configured === false
                ? "MEILI_URL이 설정되지 않아 인덱스 없이 메일/연락처만 직접 검색합니다."
                : (engine?.message ??
                  `문서 ${engine?.docs ?? "-"}개 · 청크 ${engine?.chunks ?? "-"}개 (긴 문서 RAG용)`)}
            </CardDescription>
          </CardHeader>
          {progress !== null && (
            <CardContent className="text-sm" data-testid="reindex-progress">
              {progress.phase === "running" &&
                `재인덱싱 중… 훑은 문서 ${progress.processed}개, 넣은 문서 ${progress.indexed}개`}
              {progress.phase === "done" &&
                `재인덱싱을 마쳤습니다: 문서 ${progress.processed}개 (새로 넣음 ${progress.indexed}, 지움 ${progress.removed})`}
              {progress.phase === "failed" && `재인덱싱 실패: ${progress.error ?? ""}`}
            </CardContent>
          )}
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>검색 소스</CardTitle>
            <CardDescription>
              마지막 재인덱싱: {formatDate(s?.reindex.finishedAt ?? null)}
              {s?.reindex.error != null && ` (실패: ${s.reindex.error})`}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>소스</TableHead>
                  <TableHead>방식</TableHead>
                  <TableHead className="text-right">문서</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(s?.sources ?? []).map((src) => (
                  <TableRow key={src.id}>
                    <TableCell>{src.name}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {src.indexed ? "검색 인덱스" : "앱이 직접 검색"}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {src.indexed ? src.docs : "-"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
