import { apiRequest, useHost } from "@desk/module-sdk/web";
import { sessionListSchema } from "@desk/shared";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@desk/ui/components/table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOutIcon } from "lucide-react";
import { z } from "zod";
import { errorMessage, formatDate, SectionHeader, shortUserAgent } from "./common.tsx";

// 기기(세션) 목록과 원격 로그아웃 (T1.19)

const METHOD_LABEL: Record<string, string> = {
  password: "패스워드",
  passkey: "패스키",
  recovery: "복구 코드",
  setup: "설치 마법사",
};

export function SessionsSection() {
  const host = useHost();
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: ["sessions"],
    queryFn: () => apiRequest("/api/auth/sessions", { schema: sessionListSchema }),
  });
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["sessions"] });
  const onError = (err: unknown) =>
    host.toast({ title: "로그아웃하지 못했습니다", body: errorMessage(err), severity: "error" });
  const revoke = useMutation({
    mutationFn: (id: string) => apiRequest(`/api/auth/sessions/${id}`, { method: "DELETE" }),
    onSuccess: refresh,
    onError,
  });
  const revokeOthers = useMutation({
    mutationFn: () =>
      apiRequest("/api/auth/sessions/revoke-others", {
        method: "POST",
        schema: z.object({ revoked: z.number() }),
      }),
    onSuccess: (r) => {
      refresh();
      host.toast({ title: `다른 기기 ${r.revoked}곳에서 로그아웃했습니다`, severity: "success" });
    },
    onError,
  });
  const others = (list.data?.items ?? []).filter((s) => !s.current).length;

  return (
    <>
      <SectionHeader
        title="기기"
        description="로그인된 브라우저 목록입니다. 모르는 기기가 있으면 로그아웃시키고 패스워드를 바꾸세요."
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => revokeOthers.mutate()}
            disabled={others === 0}
          >
            <LogOutIcon /> 다른 기기 모두 로그아웃
          </Button>
        }
      />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>기기</TableHead>
            <TableHead>IP</TableHead>
            <TableHead>로그인 방식</TableHead>
            <TableHead>마지막 활동</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {(list.data?.items ?? []).map((s) => (
            <TableRow key={s.id}>
              <TableCell className="font-medium">
                {shortUserAgent(s.userAgent)} {s.current && <Badge>현재 기기</Badge>}
              </TableCell>
              <TableCell className="font-mono text-xs">{s.ip ?? "-"}</TableCell>
              <TableCell>{METHOD_LABEL[s.method] ?? s.method}</TableCell>
              <TableCell className="text-xs text-muted-foreground">
                {formatDate(s.lastSeenAt)}
              </TableCell>
              <TableCell className="text-right">
                {!s.current && (
                  <Button variant="ghost" size="sm" onClick={() => revoke.mutate(s.id)}>
                    로그아웃
                  </Button>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}
