import { apiRequest, useHost } from "@desk/module-sdk/web";
import { davOverviewSchema, davPasswordSchema } from "@desk/shared";
import { Alert, AlertDescription, AlertTitle } from "@desk/ui/components/alert";
import { Button } from "@desk/ui/components/button";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CopyIcon, KeyRoundIcon, SmartphoneIcon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { errorMessage, formatDate, SectionHeader } from "./common.tsx";

// 캘린더/연락처 동기화 (T3.12, T3.13): 폰(DAVx⁵ 등)용 DAV 전용 앱 비밀번호. 발급/폐기는 재인증이 필요하고 원문은 한 번만 보인다.

const DAV = "/api/dav";

export function DavSection() {
  const host = useHost();
  const qc = useQueryClient();
  const overview = useQuery({
    queryKey: ["dav"],
    queryFn: () => apiRequest(DAV, { schema: davOverviewSchema }),
  });
  const [name, setName] = useState("");
  const [issued, setIssued] = useState<{ name: string; password: string } | null>(null);

  const create = useMutation({
    mutationFn: () =>
      host.withReauth(() =>
        apiRequest(`${DAV}/passwords`, {
          method: "POST",
          body: { name: name.trim() },
          schema: z.object({ item: davPasswordSchema, password: z.string() }),
        }),
      ),
    onSuccess: (res) => {
      setIssued({ name: res.item.name, password: res.password });
      setName("");
      void qc.invalidateQueries({ queryKey: ["dav"] });
    },
    onError: (err) =>
      host.toast({ title: "만들지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const revoke = useMutation({
    mutationFn: (id: string) =>
      host.withReauth(() => apiRequest(`${DAV}/passwords/${id}`, { method: "DELETE" })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["dav"] });
      host.toast({
        title: "앱 비밀번호를 폐기했습니다",
        body: "그 기기는 더 이상 동기화할 수 없습니다",
      });
    },
    onError: (err) =>
      host.toast({ title: "폐기하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const copy = (v: string) =>
    void navigator.clipboard.writeText(v).then(() => host.toast({ title: "복사했습니다" }));
  const d = overview.data;

  return (
    <>
      <SectionHeader
        title="캘린더·연락처 동기화"
        description="폰의 DAVx⁵ 같은 CalDAV/CardDAV 앱이 이 서버의 캘린더와 연락처를 양방향으로 동기화합니다. 웹 로그인 패스워드 대신 기기별 앱 비밀번호를 씁니다."
      />
      {d?.available === false && (
        <Alert variant="destructive" className="mb-4">
          <AlertTitle>Radicale이 설정되지 않았습니다</AlertTitle>
          <AlertDescription>
            compose의 radicale 서비스와 RADICALE_URL을 확인하세요.
          </AlertDescription>
        </Alert>
      )}
      <section className="mb-6 rounded-lg border p-4" data-testid="dav-info">
        <h3 className="mb-3 flex items-center gap-2 font-medium">
          <SmartphoneIcon className="size-4" />
          폰에 넣을 정보
        </h3>
        <dl className="grid grid-cols-[7rem_1fr_auto] items-center gap-x-2 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">서버 주소</dt>
          <dd>
            <code className="rounded bg-muted px-2 py-0.5 text-xs" data-testid="dav-url">
              {d?.url ?? "공개 주소를 먼저 정하세요"}
            </code>
          </dd>
          <dd>
            {d?.url != null && (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="서버 주소 복사"
                onClick={() => copy(d.url ?? "")}
              >
                <CopyIcon />
              </Button>
            )}
          </dd>
          <dt className="text-muted-foreground">사용자 이름</dt>
          <dd>
            <code className="rounded bg-muted px-2 py-0.5 text-xs">{d?.username ?? "desk"}</code>
          </dd>
          <dd />
          <dt className="text-muted-foreground">비밀번호</dt>
          <dd className="text-muted-foreground">아래에서 기기마다 앱 비밀번호를 만드세요</dd>
          <dd />
        </dl>
        <ol className="mt-4 list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          <li>DAVx⁵ → 계정 추가 → “URL과 사용자 이름으로 로그인”</li>
          <li>위의 서버 주소, 사용자 이름, 앱 비밀번호를 넣습니다 (HTTPS 주소여야 합니다).</li>
          <li>
            캘린더와 주소록을 고르고 동기화합니다. 폰에서 바꾼 내용은 웹 캘린더/연락처에 바로
            반영됩니다.
          </li>
        </ol>
      </section>

      {issued !== null && (
        <Alert className="mb-4" data-testid="dav-issued">
          <KeyRoundIcon />
          <AlertTitle>“{issued.name}” 앱 비밀번호 — 지금 한 번만 보입니다</AlertTitle>
          <AlertDescription>
            <span className="mt-1 flex items-center gap-2">
              <code
                className="rounded bg-muted px-2 py-1 font-mono text-base tracking-wider"
                data-testid="dav-password"
              >
                {issued.password}
              </code>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="앱 비밀번호 복사"
                onClick={() => copy(issued.password)}
              >
                <CopyIcon />
              </Button>
              <Button size="sm" variant="outline" onClick={() => setIssued(null)}>
                확인했습니다
              </Button>
            </span>
          </AlertDescription>
        </Alert>
      )}

      <form
        className="mb-4 flex max-w-md items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() !== "") create.mutate();
        }}
      >
        <div className="flex-1 space-y-1.5">
          <Label htmlFor="dav-name">기기 이름</Label>
          <Input
            id="dav-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="예: 내 갤럭시"
          />
        </div>
        <Button type="submit" disabled={name.trim() === "" || create.isPending}>
          앱 비밀번호 만들기 (본인 확인)
        </Button>
      </form>

      <table className="w-full text-sm" data-testid="dav-passwords">
        <thead className="text-left text-muted-foreground">
          <tr className="border-b">
            <th className="py-2 font-normal">기기</th>
            <th className="py-2 font-normal">만든 날</th>
            <th className="py-2 font-normal">마지막 사용</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {d?.items.map((p) => (
            <tr key={p.id} className="border-b last:border-0">
              <td className="py-2">{p.name}</td>
              <td className="py-2">{formatDate(p.createdAt)}</td>
              <td className="py-2">{formatDate(p.lastUsedAt)}</td>
              <td className="py-2 text-right">
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive"
                  onClick={() => revoke.mutate(p.id)}
                >
                  폐기
                </Button>
              </td>
            </tr>
          ))}
          {d?.items.length === 0 && (
            <tr>
              <td colSpan={4} className="py-6 text-center text-muted-foreground">
                발급한 앱 비밀번호가 없습니다
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </>
  );
}
