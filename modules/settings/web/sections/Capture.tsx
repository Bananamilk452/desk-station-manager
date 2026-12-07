import { apiRequest, useHost } from "@desk/module-sdk/web";
import {
  apiTokenCreatedSchema,
  apiTokenListSchema,
  captureConfigSchema,
  type CaptureConfig,
} from "@desk/shared";
import { Alert, AlertDescription, AlertTitle } from "@desk/ui/components/alert";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import { Textarea } from "@desk/ui/components/textarea";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CopyIcon, KeyRoundIcon, Share2Icon, SmartphoneIcon } from "lucide-react";
import { useState } from "react";
import { errorMessage, formatDate, SectionHeader } from "./common.tsx";

// 빠른 메모·공유 받기 (T13.12, T13.14): 범위가 capture인 API 토큰(발급 재인증, 1회 표시, 폐기), iOS 단축어 안내와
// 예시 요청, 안드로이드 공유 안내, 받는 위치 설정.

const TOKENS = "/api/tokens";

/** 단축어/터미널에서 그대로 쓸 수 있는 예시 요청 */
export function curlExample(endpoint: string, token = "<API 토큰>"): string {
  return [
    `curl -X POST '${endpoint}' \\`,
    `  -H 'Authorization: Bearer ${token}' \\`,
    `  -H 'Content-Type: application/json' \\`,
    `  -d '{"kind":"note","text":"우유 사기","url":"https://example.com"}'`,
  ].join("\n");
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const host = useHost();
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label={`${label} 복사`}
      onClick={() =>
        void navigator.clipboard.writeText(value).then(() => host.toast({ title: "복사했습니다" }))
      }
    >
      <CopyIcon />
    </Button>
  );
}

function SettingsForm({ config }: { config: CaptureConfig }) {
  const host = useHost();
  const qc = useQueryClient();
  const [noteInbox, setNoteInbox] = useState(config.noteInbox);
  const [taskProject, setTaskProject] = useState(config.taskProject);
  const [fileFolder, setFileFolder] = useState(config.fileFolder);
  const [maxFileMb, setMaxFileMb] = useState(String(config.maxFileMb));
  const [allow, setAllow] = useState(config.ipAllowlist.join("\n"));
  const save = useMutation({
    mutationFn: () =>
      apiRequest("/api/settings/capture", {
        method: "PUT",
        body: {
          values: {
            noteInbox: noteInbox.trim(),
            taskProject: taskProject.trim(),
            fileFolder: fileFolder.trim(),
            maxFileMb: Number(maxFileMb),
            ipAllowlist: allow
              .split(/[\s,]+/)
              .map((x) => x.trim())
              .filter((x) => x !== ""),
          },
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["capture-config"] });
      host.toast({ title: "저장했습니다", severity: "success" });
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  return (
    <form
      className="grid max-w-xl gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="cap-note">받은 메모 (덧붙일 .md 파일)</Label>
        <Input id="cap-note" value={noteInbox} onChange={(e) => setNoteInbox(e.target.value)} />
      </div>
      <div className="grid gap-1.5 sm:grid-cols-2 sm:gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="cap-task">받은 할 일 프로젝트</Label>
          <Input
            id="cap-task"
            value={taskProject}
            onChange={(e) => setTaskProject(e.target.value)}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="cap-folder">받은 파일 폴더</Label>
          <Input
            id="cap-folder"
            value={fileFolder}
            onChange={(e) => setFileFolder(e.target.value)}
          />
        </div>
      </div>
      <div className="grid gap-1.5 sm:grid-cols-2 sm:gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="cap-max">파일 크기 상한 (MB)</Label>
          <Input
            id="cap-max"
            type="number"
            min={1}
            max={200}
            value={maxFileMb}
            onChange={(e) => setMaxFileMb(e.target.value)}
          />
        </div>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="cap-allow">빠른 메모 허용 대역 (한 줄에 하나, CIDR)</Label>
        <Textarea
          id="cap-allow"
          rows={3}
          className="font-mono text-xs"
          value={allow}
          onChange={(e) => setAllow(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          기본은 사설망입니다. 휴대폰 데이터망에서 단축어를 쓰려면 대역을 넓히거나, 리버스
          프록시에서
          <code className="mx-1">/api/capture</code>만 공개하세요.
        </p>
      </div>
      <div>
        <Button type="submit" disabled={save.isPending}>
          저장
        </Button>
      </div>
    </form>
  );
}

export function CaptureSection() {
  const host = useHost();
  const qc = useQueryClient();
  const config = useQuery({
    queryKey: ["capture-config"],
    queryFn: () => apiRequest(`${TOKENS}/capture`, { schema: captureConfigSchema }),
  });
  const tokens = useQuery({
    queryKey: ["api-tokens"],
    queryFn: () => apiRequest(TOKENS, { schema: apiTokenListSchema }),
  });
  const [name, setName] = useState("");
  const [issued, setIssued] = useState<{ name: string; secret: string } | null>(null);

  const create = useMutation({
    mutationFn: () =>
      host.withReauth(() =>
        apiRequest(TOKENS, {
          method: "POST",
          body: { name: name.trim() },
          schema: apiTokenCreatedSchema,
        }),
      ),
    onSuccess: (res) => {
      setIssued({ name: res.token.name, secret: res.secret });
      setName("");
      void qc.invalidateQueries({ queryKey: ["api-tokens"] });
    },
    onError: (err) =>
      host.toast({ title: "만들지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => apiRequest(`${TOKENS}/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["api-tokens"] });
      host.toast({ title: "토큰을 폐기했습니다", body: "그 단축어는 더 이상 보낼 수 없습니다" });
    },
    onError: (err) =>
      host.toast({ title: "폐기하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const endpoint = config.data?.endpoint ?? "";
  return (
    <>
      <SectionHeader
        title="빠른 메모·공유 받기"
        description="폰에서 링크, 텍스트, 사진을 이 서버로 보냅니다. 안드로이드는 공유 메뉴, iOS는 단축어를 씁니다."
      />

      <section className="mb-6 rounded-lg border p-4" data-testid="share-guide">
        <h3 className="mb-2 flex items-center gap-2 font-medium">
          <Share2Icon className="size-4" />
          안드로이드: 공유 메뉴
        </h3>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          <li>Chrome으로 이 서버(HTTPS)에 접속해 “앱 설치(홈 화면에 추가)”를 합니다.</li>
          <li>
            다른 앱에서 공유 → <b>Desk</b>를 고르면 저장 위치(메모, 파일, 할 일, 에이전트)를 묻는
            화면이 열립니다.
          </li>
          <li>공유 내용은 저장을 누르기 전까지 폰 브라우저에만 잠시(1시간) 보관됩니다.</li>
        </ol>
      </section>

      <section className="mb-6 rounded-lg border p-4" data-testid="shortcut-guide">
        <h3 className="mb-2 flex items-center gap-2 font-medium">
          <SmartphoneIcon className="size-4" />
          iOS: 단축어로 빠른 메모
        </h3>
        <p className="mb-3 text-sm text-muted-foreground">
          iOS Safari는 웹 앱 공유 대상을 지원하지 않아 단축어 앱에서 아래 주소로 보냅니다. 토큰은
          빠른 메모만 보낼 수 있고 다른 기능은 쓸 수 없습니다. 에이전트는 이 경로로 시작하지
          않습니다.
        </p>
        <dl className="mb-3 grid grid-cols-[6rem_1fr_auto] items-center gap-x-2 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">주소</dt>
          <dd className="min-w-0">
            <code
              className="break-all rounded bg-muted px-2 py-0.5 text-xs"
              data-testid="capture-endpoint"
            >
              {endpoint}
            </code>
          </dd>
          <dd>{endpoint !== "" && <CopyButton value={endpoint} label="주소" />}</dd>
          <dt className="text-muted-foreground">방식</dt>
          <dd className="text-xs">POST · 헤더 Authorization: Bearer &lt;API 토큰&gt;</dd>
          <dd />
          <dt className="text-muted-foreground">본문</dt>
          <dd className="text-xs">
            JSON <code>kind</code>(note · task · file), <code>title</code>, <code>text</code>,{" "}
            <code>url</code> — 파일은 양식(form)으로 <code>kind=file</code> + <code>file</code>
          </dd>
          <dd />
        </dl>
        <ol className="mb-3 list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          <li>
            단축어 앱 → 새 단축어 → 설정에서 “공유 시트에서 보기”를 켜고 받는 형식을
            URL·텍스트·이미지로
          </li>
          <li>
            “URL의 콘텐츠 가져오기” 동작을 넣고 URL에 위 주소, 방법 POST, 헤더{" "}
            <code>Authorization</code> = <code>Bearer 토큰</code>
          </li>
          <li>
            요청 본문을 JSON으로 하고 <code>kind</code>=note, <code>text</code>=단축어 입력. 사진은
            양식(form)으로 <code>kind</code>=file, <code>file</code>=단축어 입력
          </li>
          <li>
            메모는 <b>{config.data?.noteInbox ?? "받은 메모"}</b>에 덧붙고, 할 일은{" "}
            <b>{config.data?.taskProject ?? "받은 할 일"}</b> 프로젝트, 파일은{" "}
            <b>{config.data?.fileFolder ?? "/Inbox"}</b>에 저장됩니다.
          </li>
        </ol>
        <div className="relative">
          <pre
            className="overflow-x-auto rounded-md bg-muted p-3 text-xs leading-relaxed"
            data-testid="capture-example"
          >
            {curlExample(endpoint === "" ? "https://desk.example.com/api/capture" : endpoint)}
          </pre>
          <div className="absolute top-1 right-1">
            <CopyButton value={curlExample(endpoint)} label="예시 요청" />
          </div>
        </div>
      </section>

      {issued !== null && (
        <Alert className="mb-4" data-testid="token-issued">
          <KeyRoundIcon />
          <AlertTitle>“{issued.name}” API 토큰 — 지금 한 번만 보입니다</AlertTitle>
          <AlertDescription>
            <span className="mt-1 flex flex-wrap items-center gap-2">
              <code
                className="break-all rounded bg-muted px-2 py-1 font-mono text-xs"
                data-testid="token-secret"
              >
                {issued.secret}
              </code>
              <CopyButton value={issued.secret} label="API 토큰" />
              <Button size="sm" variant="outline" onClick={() => setIssued(null)}>
                확인했습니다
              </Button>
            </span>
          </AlertDescription>
        </Alert>
      )}

      <h3 className="mb-2 font-medium">API 토큰</h3>
      <form
        className="mb-4 flex max-w-md flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() !== "") create.mutate();
        }}
      >
        <div className="min-w-40 flex-1 space-y-1.5">
          <Label htmlFor="token-name">이름</Label>
          <Input
            id="token-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="예: 아이폰 단축어"
          />
        </div>
        <Button type="submit" disabled={name.trim() === "" || create.isPending}>
          토큰 만들기 (본인 확인)
        </Button>
      </form>

      <div className="mb-8 overflow-x-auto">
        <table className="w-full text-sm" data-testid="api-tokens">
          <thead className="text-left text-muted-foreground">
            <tr className="border-b">
              <th className="py-2 font-normal">이름</th>
              <th className="py-2 font-normal">토큰</th>
              <th className="py-2 font-normal">마지막 사용</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {tokens.data?.items.map((t) => (
              <tr key={t.id} className="border-b last:border-0" data-testid="api-token-row">
                <td className="py-2">
                  {t.name}{" "}
                  <Badge variant="secondary" className="ml-1">
                    {t.scope}
                  </Badge>
                </td>
                <td className="py-2 font-mono text-xs">{t.prefix}…</td>
                <td className="py-2 text-xs">
                  {formatDate(t.lastUsedAt)}
                  {t.lastUsedIp !== null && (
                    <span className="ml-1 text-muted-foreground">({t.lastUsedIp})</span>
                  )}
                </td>
                <td className="py-2 text-right">
                  {t.revokedAt === null ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-destructive"
                      onClick={() => revoke.mutate(t.id)}
                    >
                      폐기
                    </Button>
                  ) : (
                    <span className="text-xs text-muted-foreground">폐기됨</span>
                  )}
                </td>
              </tr>
            ))}
            {tokens.data?.items.length === 0 && (
              <tr>
                <td colSpan={4} className="py-6 text-center text-muted-foreground">
                  발급한 토큰이 없습니다
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <h3 className="mb-2 font-medium">받는 위치</h3>
      {config.data !== undefined && (
        <SettingsForm key={config.dataUpdatedAt} config={config.data} />
      )}
    </>
  );
}
