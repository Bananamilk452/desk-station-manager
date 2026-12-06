import { notifyAiPolicyChanged } from "@desk/module-ai-actions/web/AiActions";
import { aiPolicyApi, useAiPolicies } from "@desk/module-ai-actions/web/AiPolicies";
import { apiRequest, useHost } from "@desk/module-sdk/web";
import { accountInfoSchema } from "@desk/shared";
import { Button } from "@desk/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@desk/ui/components/card";
import { Input } from "@desk/ui/components/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@desk/ui/components/table";
import { useMutation, useQuery } from "@tanstack/react-query";
import { FolderIcon, MailIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { errorMessage, formatDate, SectionHeader } from "./common.tsx";

// AI (T10.17, T10.22): AI 금지 폴더 목록(추가/해제), AI 액션 결과 캐시 비우기.
// 메일 폴더는 메일 앱의 폴더 메뉴, 파일/메모 폴더는 각 앱의 폴더 메뉴에서도 켜고 끈다.

export function AiSection() {
  const host = useHost();
  const policies = useAiPolicies();
  const [path, setPath] = useState("");
  const accounts = useQuery({
    queryKey: ["accounts"],
    queryFn: () =>
      apiRequest("/api/accounts", { schema: z.object({ items: z.array(accountInfoSchema) }) }),
  });
  const accountLabel = (id: string | null) =>
    accounts.data?.items.find((a) => a.id === id)?.label ?? "(지운 계정)";

  const add = useMutation({
    mutationFn: (target: string) => aiPolicyApi.add({ kind: "path", target }),
    onSuccess: () => {
      setPath("");
      notifyAiPolicyChanged();
    },
    onError: (err) =>
      host.toast({ title: "추가하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => aiPolicyApi.remove(host, id),
    onSuccess: () => notifyAiPolicyChanged(),
    onError: (err) =>
      host.toast({ title: "풀지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const clearCache = useMutation({
    mutationFn: () =>
      apiRequest("/api/ai-actions/cache", {
        method: "DELETE",
        schema: z.object({ deleted: z.number() }),
      }),
    onSuccess: (r) =>
      host.toast({
        title: "AI 결과 캐시를 비웠습니다",
        body: `${r.deleted}개`,
        severity: "success",
      }),
    onError: (err) =>
      host.toast({ title: "비우지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  return (
    <div className="max-w-3xl space-y-4">
      <SectionHeader
        title="AI"
        description="AI 금지 폴더 안의 메일/메모/파일은 AI 액션, 에이전트 읽기 도구, 검색 RAG, 메모리 자동 저장에 쓰이지 않습니다."
      />
      <Card>
        <CardHeader>
          <CardTitle>AI 금지 폴더</CardTitle>
          <CardDescription>
            하위 폴더에도 적용됩니다. 금지를 풀 때는 본인 확인을 합니다.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (path.trim() !== "") add.mutate(path.trim());
            }}
          >
            <Input
              value={path}
              onChange={(e) => setPath(e.target.value)}
              placeholder="/Docs/비밀 (파일 볼륨 경로, 메모는 /Notes/…)"
              aria-label="금지할 폴더 경로"
            />
            <Button type="submit" variant="outline" disabled={add.isPending || path.trim() === ""}>
              <PlusIcon /> 추가
            </Button>
          </form>
          {policies.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">없음</p>
          ) : (
            <Table data-testid="ai-policy-table">
              <TableHeader>
                <TableRow>
                  <TableHead>종류</TableHead>
                  <TableHead>대상</TableHead>
                  <TableHead>추가한 때</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {policies.items.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="whitespace-nowrap">
                      {p.kind === "mail_folder" ? (
                        <span className="inline-flex items-center gap-1">
                          <MailIcon className="size-4" /> 메일 폴더
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1">
                          <FolderIcon className="size-4" /> 파일/메모
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs break-all">
                      {p.kind === "mail_folder"
                        ? `${accountLabel(p.accountId)} · ${p.target}`
                        : p.target}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {formatDate(p.createdAt)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`${p.target} 금지 풀기`}
                        onClick={() => remove.mutate(p.id)}
                      >
                        <Trash2Icon />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>AI 액션 결과 캐시</CardTitle>
          <CardDescription>
            같은 입력이면 LLM을 다시 부르지 않고 저장한 결과를 씁니다. 보관 기간과 분류 라벨은 "앱
            설정 &gt; AI 액션"에서 바꿉니다. 원본이 지워지면 결과도 함께 지웁니다.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button
            variant="outline"
            onClick={() => clearCache.mutate()}
            disabled={clearCache.isPending}
          >
            <Trash2Icon /> 캐시 모두 비우기
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
