import { useHost } from "@desk/module-sdk/web";
import {
  DESTINATION_KIND_LABEL,
  DESTINATION_KINDS,
  HEADER_NAME_RE,
  type AutomationDestination,
  type DestinationInput,
  type DestinationKind,
} from "@desk/shared";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@desk/ui/components/card";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@desk/ui/components/select";
import { Switch } from "@desk/ui/components/switch";
import { Textarea } from "@desk/ui/components/textarea";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PencilIcon, PlusIcon, SendIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { automationApi } from "./api.ts";
import { errorMessage, formatDate } from "./common.tsx";

// 웹훅 보낼 곳 (ADR 056): Discord/Slack/Telegram/일반 JSON 대상 등록. 만들기/고치기는 재인증.
// URL/토큰은 서버에서 다시 받아 오지 않는다 (고칠 때 비우면 그대로 둔다).

interface Form {
  kind: DestinationKind;
  name: string;
  url: string;
  botToken: string;
  chatId: string;
  headers: string;
  allowPrivate: boolean;
}

const emptyForm = (): Form => ({
  kind: "discord",
  name: "",
  url: "",
  botToken: "",
  chatId: "",
  headers: "",
  allowPrivate: false,
});

const URL_HINT: Record<DestinationKind, string> = {
  discord: "https://discord.com/api/webhooks/… (채널 설정 → 연동 → 웹후크)",
  slack: "https://hooks.slack.com/services/… (Incoming Webhooks)",
  telegram: "",
  json: "https://… 또는 사설망 허용 시 http://192.168.x.x/…",
};

/** "Name: value" 줄 → 헤더 객체. 형식이 틀린 줄이 있으면 null */
function parseHeaders(text: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const i = line.indexOf(":");
    if (i <= 0) return null;
    const name = line.slice(0, i).trim();
    if (!HEADER_NAME_RE.test(name)) return null;
    out[name] = line.slice(i + 1).trim();
  }
  return out;
}

const secret = (v: string) => (v.trim() === "" ? undefined : v.trim());

function toInput(f: Form, editing: boolean): DestinationInput {
  switch (f.kind) {
    case "telegram": {
      const botToken = secret(f.botToken);
      return {
        kind: "telegram",
        name: f.name,
        chatId: f.chatId.trim(),
        ...(botToken === undefined ? {} : { botToken }),
      };
    }
    case "json": {
      const url = secret(f.url);
      const headers = parseHeaders(f.headers);
      if (headers === null)
        throw new Error("헤더는 한 줄에 하나씩 '이름: 값' 형식으로 적어 주세요");
      // 고칠 때 헤더 칸을 비워 두면 이전 헤더를 그대로 쓴다
      const keepHeaders = editing && f.headers.trim() === "";
      return {
        kind: "json",
        name: f.name,
        allowPrivate: f.allowPrivate,
        ...(url === undefined ? {} : { url }),
        ...(keepHeaders ? {} : { headers }),
      };
    }
    default: {
      const url = secret(f.url);
      return {
        kind: f.kind,
        name: f.name,
        allowPrivate: f.allowPrivate,
        ...(url === undefined ? {} : { url }),
      };
    }
  }
}

export function Destinations({ narrow }: { narrow: boolean }) {
  const host = useHost();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ["automation", "destinations"],
    queryFn: automationApi.destinations,
  });
  const [editing, setEditing] = useState<AutomationDestination | "new" | null>(null);
  const [form, setForm] = useState<Form>(emptyForm);

  const open = (d: AutomationDestination | "new") => {
    setEditing(d);
    setForm(
      d === "new"
        ? emptyForm()
        : {
            ...emptyForm(),
            kind: d.kind,
            name: d.name,
            allowPrivate: d.allowPrivate,
            chatId: d.kind === "telegram" ? d.target.replace(/^chat /, "") : "",
          },
    );
  };
  const done = () => {
    setEditing(null);
    void qc.invalidateQueries({ queryKey: ["automation"] });
  };

  const save = useMutation({
    mutationFn: async () => {
      const input = toInput(form, editing !== "new");
      return host.withReauth(() =>
        editing === "new" || editing === null
          ? automationApi.createDestination(input)
          : automationApi.updateDestination(editing.id, input),
      );
    },
    onSuccess: () => {
      host.toast({ title: "저장했습니다", severity: "success" });
      done();
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => automationApi.removeDestination(id),
    onSuccess: done,
    onError: (err) =>
      host.toast({ title: "지우지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const test = useMutation({
    mutationFn: (id: string) => automationApi.testDestination(id),
    onSuccess: (r) =>
      host.toast({
        title: "테스트 메시지를 보냈습니다",
        body: `HTTP ${r.status}`,
        severity: "success",
      }),
    onError: (err) =>
      host.toast({ title: "보내지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const isEdit = editing !== null && editing !== "new";
  const keepHint = isEdit ? "비워 두면 이전 값을 그대로 씁니다" : undefined;
  const row = cn(
    "grid grid-cols-[9rem_1fr] items-start gap-2 text-sm",
    narrow && "grid-cols-1 gap-1",
  );

  return (
    <div
      className={cn("flex flex-col gap-3 overflow-auto p-4", narrow && "p-3")}
      data-testid="destinations"
    >
      <div className="flex items-center gap-2">
        <p className="text-sm text-muted-foreground">
          규칙의 &quot;웹훅 보내기&quot; 동작이 메시지를 보낼 곳입니다. 등록한 곳으로는 승인 없이
          보냅니다.
        </p>
        <Button size="sm" className="ml-auto shrink-0" onClick={() => open("new")}>
          <PlusIcon /> 추가
        </Button>
      </div>

      {editing !== null && (
        <Card size={narrow ? "sm" : "default"} data-testid="destination-form">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">{isEdit ? "보낼 곳 고치기" : "새 보낼 곳"}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2.5">
            <div className={row}>
              <Label className="pt-1.5 text-xs">종류</Label>
              <Select
                value={form.kind}
                onValueChange={(v) => {
                  const kind = DESTINATION_KINDS.find((k) => k === v);
                  if (kind !== undefined) setForm({ ...form, kind });
                }}
              >
                <SelectTrigger className="h-8 w-full" aria-label="종류">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DESTINATION_KINDS.map((k) => (
                    <SelectItem key={k} value={k}>
                      {DESTINATION_KIND_LABEL[k]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className={row}>
              <Label htmlFor="dest-name" className="pt-1.5 text-xs">
                이름
              </Label>
              <Input
                id="dest-name"
                className="h-8"
                placeholder="예: 내 디스코드 #알림"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </div>
            {form.kind === "telegram" ? (
              <>
                <div className={row}>
                  <Label htmlFor="dest-token" className="pt-1.5 text-xs">
                    봇 토큰
                  </Label>
                  <div>
                    <Input
                      id="dest-token"
                      type="password"
                      autoComplete="off"
                      className="h-8 font-mono text-xs"
                      placeholder={keepHint ?? "123456789:AA… (@BotFather)"}
                      value={form.botToken}
                      onChange={(e) => setForm({ ...form, botToken: e.target.value })}
                    />
                  </div>
                </div>
                <div className={row}>
                  <Label htmlFor="dest-chat" className="pt-1.5 text-xs">
                    chat ID
                  </Label>
                  <Input
                    id="dest-chat"
                    className="h-8 font-mono text-xs"
                    placeholder="-100… 또는 @채널이름"
                    value={form.chatId}
                    onChange={(e) => setForm({ ...form, chatId: e.target.value })}
                  />
                </div>
              </>
            ) : (
              <>
                <div className={row}>
                  <Label htmlFor="dest-url" className="pt-1.5 text-xs">
                    웹훅 URL
                  </Label>
                  <Input
                    id="dest-url"
                    type="password"
                    autoComplete="off"
                    className="h-8 font-mono text-xs"
                    placeholder={keepHint ?? URL_HINT[form.kind]}
                    value={form.url}
                    onChange={(e) => setForm({ ...form, url: e.target.value })}
                  />
                </div>
                {form.kind === "json" && (
                  <div className={row}>
                    <div className="pt-1.5">
                      <Label htmlFor="dest-headers" className="text-xs">
                        헤더 (선택)
                      </Label>
                      <p className="text-[11px] text-muted-foreground">한 줄에 하나, 이름: 값</p>
                    </div>
                    <Textarea
                      id="dest-headers"
                      rows={2}
                      className="font-mono text-xs"
                      placeholder={
                        isEdit && editing.headerNames.length > 0
                          ? `비워 두면 그대로: ${editing.headerNames.join(", ")}`
                          : "Authorization: Bearer …"
                      }
                      value={form.headers}
                      onChange={(e) => setForm({ ...form, headers: e.target.value })}
                    />
                  </div>
                )}
                <div className={row}>
                  <div className="pt-1">
                    <Label htmlFor="dest-private" className="text-xs">
                      사설망 허용
                    </Label>
                    <p className="text-[11px] text-muted-foreground">
                      집 안 서비스(Home Assistant, n8n 등) 주소. 루프백/내부 컨테이너는 계속
                      막습니다
                    </p>
                  </div>
                  <Switch
                    id="dest-private"
                    checked={form.allowPrivate}
                    onCheckedChange={(c) => setForm({ ...form, allowPrivate: c })}
                  />
                </div>
              </>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                취소
              </Button>
              <Button
                size="sm"
                disabled={save.isPending || form.name.trim() === ""}
                onClick={() => save.mutate()}
              >
                저장
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <ul className="flex flex-col divide-y rounded-md border" data-testid="destination-list">
        {(list.data?.items ?? []).map((d) => (
          <li key={d.id} className={cn("flex items-center gap-2 px-3 py-2", narrow && "flex-wrap")}>
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 text-sm font-medium">
                <span className="truncate">{d.name}</span>
                <Badge variant="secondary" className="text-[11px]">
                  {DESTINATION_KIND_LABEL[d.kind]}
                </Badge>
                {d.allowPrivate && (
                  <Badge variant="outline" className="text-[11px]">
                    사설망
                  </Badge>
                )}
              </p>
              <p className="truncate font-mono text-xs text-muted-foreground">
                {d.target} · {formatDate(d.updatedAt)}
              </p>
            </div>
            <div className="flex shrink-0">
              <Button
                size="icon"
                variant="ghost"
                aria-label="테스트 보내기"
                title="테스트 보내기"
                disabled={test.isPending}
                onClick={() => test.mutate(d.id)}
              >
                <SendIcon />
              </Button>
              <Button size="icon" variant="ghost" aria-label="고치기" onClick={() => open(d)}>
                <PencilIcon />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                aria-label="지우기"
                className="text-destructive"
                onClick={() => {
                  if (
                    window.confirm(
                      `'${d.name}'을 지울까요? 이 곳으로 보내는 규칙 단계는 실패하게 됩니다.`,
                    )
                  )
                    remove.mutate(d.id);
                }}
              >
                <Trash2Icon />
              </Button>
            </div>
          </li>
        ))}
        {list.data?.items.length === 0 && (
          <li className="p-4 text-sm text-muted-foreground">
            등록한 곳이 없습니다. &quot;추가&quot;로 Discord 웹후크 URL 등을 넣어 보세요.
          </li>
        )}
      </ul>
    </div>
  );
}
