import { useHost } from "@desk/module-sdk/web";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@desk/ui/components/dialog";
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
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DownloadIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import type { Identity, IdentityInput, SendKind, SentCopy } from "../shared/types.ts";
import { viaLabel } from "./Composer.tsx";
import { errorMessage, mailApi } from "./api.ts";

// 발신 신원 관리 (T4.15): 주소, 표시 이름, 서명, 수신 계정, sendVia. Gmail 별칭 가져오기 (T4.16, 방식 A).

const KIND_LABEL: Record<SendKind, string> = {
  "gmail-alias": "Gmail 경유 (방식 A: Gmail 별칭)",
  smtp: "SMTP (방식 B)",
  "mailgun-api": "Mailgun API (방식 C)",
};
const COPY_LABEL: Record<SentCopy, string> = {
  none: "저장하지 않음 (서버가 저장)",
  append: "보낸편지함에 사본 저장 (IMAP APPEND)",
  bcc: "나에게 숨은 참조",
};

export function IdentitiesDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const host = useHost();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["mail", "identities"],
    queryFn: mailApi.identities,
    enabled: open,
  });
  const [editing, setEditing] = useState<Identity | "new" | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["mail", "identities"] });

  const importGmail = useMutation({
    mutationFn: mailApi.importGmail,
    onSuccess: (res) => {
      refresh();
      const viaSmtp = res.imported.filter((i) => i.smtpHost !== null);
      host.toast({
        title: `Gmail 별칭 ${res.imported.length}개를 가져왔습니다`,
        ...(viaSmtp.length > 0
          ? {
              body: `${viaSmtp.map((i) => `${i.address} → ${i.smtpHost ?? ""}`).join(", ")} 경유로 Gmail이 보냅니다`,
            }
          : {}),
        severity: "success",
      });
    },
    onError: (err) =>
      host.toast({
        title: "별칭을 가져오지 못했습니다",
        body: errorMessage(err),
        severity: "error",
      }),
  });
  const remove = useMutation({
    mutationFn: mailApi.deleteIdentity,
    onSuccess: refresh,
    onError: (err) =>
      host.toast({ title: "지우지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const data = q.data;
  const googles = data?.sendAccounts.filter((a) => a.kind === "google") ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl" data-testid="identities-dialog">
        <DialogHeader>
          <DialogTitle>보내는 주소 (Identity)</DialogTitle>
          <DialogDescription>
            작성 화면의 보내는 사람 목록입니다. Gmail에 “다른 주소로 보내기”로 등록한 별칭(Mailgun
            등)은 Gmail 경유로 보내면 Gmail이 별칭의 SMTP로 내보내고 보낸편지함에 남깁니다.
          </DialogDescription>
        </DialogHeader>
        {editing === null ? (
          <div className="space-y-3">
            <ul className="max-h-80 space-y-1 overflow-auto" aria-label="보내는 주소 목록">
              {(data?.items ?? []).map((i) => (
                <li
                  key={i.id}
                  data-testid="identity-row"
                  className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium">
                        {i.displayName === "" ? i.address : `${i.displayName} <${i.address}>`}
                      </span>
                      {i.isDefault && <Badge variant="secondary">기본</Badge>}
                      {i.verification === "pending" && (
                        <Badge variant="destructive">Gmail 확인 대기</Badge>
                      )}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">{viaLabel(i)}</div>
                  </div>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`${i.address} 편집`}
                    onClick={() => setEditing(i)}
                  >
                    <PencilIcon />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`${i.address} 지우기`}
                    onClick={() => remove.mutate(i.id)}
                  >
                    <Trash2Icon />
                  </Button>
                </li>
              ))}
              {data !== undefined && data.items.length === 0 && (
                <li className="py-6 text-center text-sm text-muted-foreground">
                  보내기 기능이 있는 계정을 연결하면 기본 주소가 자동으로 생깁니다.
                </li>
              )}
            </ul>
            <DialogFooter className="gap-2 sm:justify-between">
              <div className="flex flex-wrap gap-2">
                {googles.map((g) => (
                  <Button
                    key={g.id}
                    variant="outline"
                    disabled={importGmail.isPending}
                    onClick={() => importGmail.mutate(g.id)}
                  >
                    <DownloadIcon /> Gmail 별칭 가져오기 ({g.identity ?? g.label})
                  </Button>
                ))}
              </div>
              <Button onClick={() => setEditing("new")}>
                <PlusIcon /> 주소 추가
              </Button>
            </DialogFooter>
          </div>
        ) : data !== undefined ? (
          <IdentityForm
            identity={editing === "new" ? null : editing}
            data={data}
            onCancel={() => setEditing(null)}
            onSaved={() => {
              setEditing(null);
              refresh();
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function IdentityForm({
  identity,
  data,
  onCancel,
  onSaved,
}: {
  identity: Identity | null;
  data: NonNullable<Awaited<ReturnType<typeof mailApi.identities>>>;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const host = useHost();
  const first = data.sendAccounts[0];
  const [form, setForm] = useState<IdentityInput>({
    address: identity?.address ?? "",
    displayName: identity?.displayName ?? "",
    signature: identity?.signature ?? "",
    receiveAccountId: identity?.receiveAccountId ?? data.receiveAccounts[0]?.id ?? null,
    sendVia: identity?.sendVia ?? { kind: first?.kinds[0] ?? "smtp", accountId: first?.id ?? "" },
    sentCopy: identity?.sentCopy ?? "none",
    isDefault: identity?.isDefault ?? false,
  });
  const account = data.sendAccounts.find((a) => a.id === form.sendVia.accountId);
  const save = useMutation({
    mutationFn: () =>
      identity === null ? mailApi.createIdentity(form) : mailApi.updateIdentity(identity.id, form),
    onSuccess: onSaved,
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="id-address">주소</Label>
          <Input
            id="id-address"
            type="email"
            required
            value={form.address}
            onChange={(e) => setForm({ ...form, address: e.target.value })}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="id-name">표시 이름</Label>
          <Input
            id="id-name"
            value={form.displayName}
            onChange={(e) => setForm({ ...form, displayName: e.target.value })}
          />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="grid gap-1.5">
          <Label>보내는 계정</Label>
          <Select
            value={form.sendVia.accountId}
            onValueChange={(v) => {
              const a = data.sendAccounts.find((x) => x.id === v);
              const kind = a?.kinds.includes(form.sendVia.kind)
                ? form.sendVia.kind
                : (a?.kinds[0] ?? "smtp");
              setForm({
                ...form,
                sendVia: { kind, accountId: v },
                sentCopy: kind === "gmail-alias" ? "none" : form.sentCopy,
              });
            }}
          >
            <SelectTrigger aria-label="보내는 계정" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {data.sendAccounts.map((a) => (
                <SelectItem key={a.id} value={a.id}>
                  {a.label} {a.identity === null ? "" : `· ${a.identity}`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label>보내는 방식</Label>
          <Select
            value={form.sendVia.kind}
            onValueChange={(v) => {
              const kind = account?.kinds.find((k) => k === v) ?? "smtp";
              setForm({
                ...form,
                sendVia: { ...form.sendVia, kind },
                sentCopy: kind === "gmail-alias" ? "none" : form.sentCopy,
              });
            }}
          >
            <SelectTrigger aria-label="보내는 방식" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(account?.kinds ?? []).map((k) => (
                <SelectItem key={k} value={k}>
                  {KIND_LABEL[k]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="grid gap-1.5">
          <Label>답장 받는 계정</Label>
          <Select
            value={form.receiveAccountId ?? ""}
            onValueChange={(v) => setForm({ ...form, receiveAccountId: v })}
          >
            <SelectTrigger aria-label="답장 받는 계정" className="w-full">
              <SelectValue placeholder="없음" />
            </SelectTrigger>
            <SelectContent>
              {data.receiveAccounts.map((a) => (
                <SelectItem key={a.id} value={a.id}>
                  {a.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label>보낸편지함 사본</Label>
          <Select
            value={form.sentCopy}
            disabled={form.sendVia.kind === "gmail-alias"}
            onValueChange={(v) =>
              setForm({ ...form, sentCopy: v === "append" || v === "bcc" ? v : "none" })
            }
          >
            <SelectTrigger aria-label="보낸편지함 사본" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(["none", "append", "bcc"] as const).map((c) => (
                <SelectItem key={c} value={c}>
                  {COPY_LABEL[c]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="id-signature">서명 (HTML)</Label>
        <Textarea
          id="id-signature"
          rows={3}
          value={form.signature}
          onChange={(e) => setForm({ ...form, signature: e.target.value })}
        />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <Switch
          checked={form.isDefault}
          onCheckedChange={(v) => setForm({ ...form, isDefault: v })}
        />{" "}
        새 메일의 기본 주소
      </label>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          취소
        </Button>
        <Button type="submit" disabled={save.isPending}>
          저장
        </Button>
      </DialogFooter>
    </form>
  );
}
