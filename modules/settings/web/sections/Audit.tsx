import { apiRequest } from "@desk/module-sdk/web";
import { auditListSchema, type AuditItem } from "@desk/shared";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Input } from "@desk/ui/components/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@desk/ui/components/table";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { formatDate, SectionHeader } from "./common.tsx";

// 감사 로그 조회 (T1.31)

export function AuditSection() {
  const [action, setAction] = useState("");
  const [filter, setFilter] = useState("");
  const q = useInfiniteQuery({
    queryKey: ["audit", filter],
    initialPageParam: "",
    queryFn: ({ pageParam }) =>
      apiRequest(
        `/api/audit?limit=50${pageParam ? `&cursor=${pageParam}` : ""}${filter ? `&action=${encodeURIComponent(filter)}` : ""}`,
        { schema: auditListSchema },
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items: AuditItem[] = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <>
      <SectionHeader
        title="감사 로그"
        description="로그인 시도, 보안 설정 변경, 시크릿 조회 등이 기록됩니다. 값(시크릿)은 기록하지 않습니다."
        actions={
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setFilter(action.trim());
            }}
          >
            <Input
              className="w-48"
              placeholder="동작 (예: auth.login)"
              value={action}
              onChange={(e) => setAction(e.target.value)}
            />
            <Button type="submit" variant="outline">
              필터
            </Button>
          </form>
        }
      />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>시각</TableHead>
            <TableHead>동작</TableHead>
            <TableHead>결과</TableHead>
            <TableHead>IP</TableHead>
            <TableHead>상세</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((i) => (
            <TableRow key={i.id}>
              <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                {formatDate(i.at)}
              </TableCell>
              <TableCell className="font-mono text-xs">{i.action}</TableCell>
              <TableCell>
                {i.success ? (
                  <Badge variant="secondary">성공</Badge>
                ) : (
                  <Badge variant="destructive">실패</Badge>
                )}
              </TableCell>
              <TableCell className="font-mono text-xs">{i.ip ?? "-"}</TableCell>
              <TableCell className="max-w-64 truncate font-mono text-xs text-muted-foreground">
                {[i.target, i.meta === null ? null : JSON.stringify(i.meta)]
                  .filter(Boolean)
                  .join(" ")}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {q.hasNextPage && (
        <div className="mt-3 flex justify-center">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void q.fetchNextPage()}
            disabled={q.isFetchingNextPage}
          >
            더 보기
          </Button>
        </div>
      )}
    </>
  );
}
