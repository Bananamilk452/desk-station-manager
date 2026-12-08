import { useHost, useNarrow } from "@desk/module-sdk/web";
import type { AccountInfo } from "@desk/shared";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@desk/ui/components/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@desk/ui/components/tabs";
import { useMutation, useQuery } from "@tanstack/react-query";
import { FileUpIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { z } from "zod";
import type { importPreviewSchema } from "../shared/types.ts";
import { contactsApi, errorMessage, nameOf } from "./api.ts";

// 가져오기 (T3.28~T3.32, T8.11): .vcf / CSV(구글) / Google People / CardDAV 계정 / 폰(KDE Connect) → 중복 감지 → 병합 미리보기 → 반영

type Preview = z.infer<typeof importPreviewSchema>;
type PreviewItem = Preview["items"][number];
type Action = "create" | "merge" | "skip";

const REASON: Record<string, string> = { phone: "전화", email: "이메일", name: "이름" };
const ACTION: Record<Action, string> = { create: "새로 추가", merge: "합치기", skip: "건너뛰기" };

function PreviewContact({ item: i }: { item: PreviewItem }) {
  return (
    <div>
      <div className="font-medium">{nameOf(i.contact)}</div>
      <div className="text-xs text-muted-foreground">
        {[...i.contact.phones.map((p) => p.value), ...i.contact.emails.map((e) => e.value)].join(
          " · ",
        )}
      </div>
    </div>
  );
}

function PreviewMatch({ item: i, action }: { item: PreviewItem; action: Action }) {
  const best = i.matches[0];
  if (best === undefined)
    return <span className="text-xs text-muted-foreground">겹치는 연락처 없음</span>;
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-1">
        <span>{best.name}</span>
        {best.reasons.map((r) => (
          <Badge key={r} variant="outline" className="text-[10px]">
            {REASON[r]} 같음
          </Badge>
        ))}
      </div>
      {action === "merge" && i.merged !== null && (
        <div className="rounded bg-muted/60 p-1.5 text-xs" data-testid="merge-preview">
          합친 결과: <b>{nameOf(i.merged)}</b>
          {i.merged.org !== "" && ` · ${i.merged.org}`}
          <br />
          {[...i.merged.phones.map((p) => p.value), ...i.merged.emails.map((e) => e.value)].join(
            " · ",
          )}
        </div>
      )}
    </div>
  );
}

function ActionSelect({
  item: i,
  action,
  narrow,
  onChange,
}: {
  item: PreviewItem;
  action: Action;
  narrow: boolean;
  onChange: (a: Action) => void;
}) {
  return (
    <Select
      value={action}
      onValueChange={(v) => onChange(v === "merge" ? "merge" : v === "skip" ? "skip" : "create")}
    >
      <SelectTrigger
        size={narrow ? "default" : "sm"}
        className={narrow ? "w-full data-[size=default]:h-10" : "w-full"}
        aria-label={`${nameOf(i.contact)} 동작`}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="create">{ACTION.create}</SelectItem>
        <SelectItem value="merge" disabled={i.matches[0] === undefined}>
          {ACTION.merge}
        </SelectItem>
        <SelectItem value="skip">{ACTION.skip}</SelectItem>
      </SelectContent>
    </Select>
  );
}

export function ImportDialog({
  initialFile,
  initialPhone,
  onShown,
  onClose,
  onDone,
}: {
  initialFile: { name: string; text: string } | null;
  /** 폰 탭으로 연다 (null이면 기기는 직접 고른다) */
  initialPhone?: string | null | undefined;
  /** 창이 실제로 뜬 뒤 한 번 (요청 사용 표시) */
  onShown?: () => void;
  onClose: () => void;
  onDone: () => void;
}) {
  const host = useHost();
  const [previewRef, narrow] = useNarrow();
  const fileRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [actions, setActions] = useState<Record<number, Action>>({});
  const [accountId, setAccountId] = useState("");
  const accounts = useQuery({ queryKey: ["contact-accounts"], queryFn: contactsApi.accounts });
  const phones = useQuery({ queryKey: ["contact-phones"], queryFn: contactsApi.phoneDevices });
  const [phoneId, setPhoneId] = useState(initialPhone ?? "");
  const phoneId2 =
    phoneId !== "" ? phoneId : phones.data?.length === 1 ? (phones.data[0]?.id ?? "") : "";
  const fromPhone = useMutation({
    mutationFn: contactsApi.phoneContacts,
    onSuccess: (r) => {
      if (r.stale)
        host.toast({
          title: "폰이 제때 답하지 않아 마지막으로 받은 연락처를 씁니다",
          severity: "warning",
        });
      if (r.count === 0) {
        host.toast({ title: "폰에서 받은 연락처가 없습니다", severity: "warning" });
        return;
      }
      load.mutate({ format: "vcf", text: r.vcf });
    },
    onError: (err) =>
      host.toast({
        title: "폰 연락처를 받지 못했습니다",
        body: errorMessage(err),
        severity: "error",
      }),
  });

  const load = useMutation({
    mutationFn: contactsApi.preview,
    onSuccess: (p) => {
      setPreview(p);
      setActions(Object.fromEntries(p.items.map((i) => [i.index, i.suggested])));
    },
    onError: (err) =>
      host.toast({ title: "읽지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const commit = useMutation({
    mutationFn: () =>
      contactsApi.commit(
        (preview?.items ?? []).map((i) => {
          const action = actions[i.index] ?? i.suggested;
          return {
            action,
            contact: i.contact,
            mergeUid: action === "merge" ? (i.matches[0]?.uid ?? null) : null,
          };
        }),
      ),
    onSuccess: (r) => {
      host.toast({
        title: "가져왔습니다",
        body: `추가 ${r.created} · 합침 ${r.merged} · 건너뜀 ${r.skipped}${r.failed > 0 ? ` · 실패 ${r.failed}` : ""}`,
        severity: r.failed > 0 ? "warning" : "success",
      });
      onDone();
      onClose();
    },
    onError: (err) =>
      host.toast({ title: "가져오지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const fromFile = (name: string, text: string) =>
    load.mutate(
      /\.csv$/i.test(name) || (!text.includes("BEGIN:VCARD") && text.includes(","))
        ? { format: "csv", text }
        : { format: "vcf", text },
    );

  const shown = useRef(onShown);
  useEffect(() => {
    shown.current?.();
  }, []);
  const started = useRef(false);
  useEffect(() => {
    if (initialFile !== null && !started.current) {
      started.current = true;
      fromFile(initialFile.name, initialFile.text);
    }
  });

  const counts = { create: 0, merge: 0, skip: 0 };
  for (const i of preview?.items ?? []) counts[actions[i.index] ?? i.suggested]++;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="flex max-h-[90vh] flex-col sm:max-w-3xl"
        data-testid="import-dialog"
      >
        <DialogHeader>
          <DialogTitle>연락처 가져오기</DialogTitle>
          <DialogDescription>
            가져오기 전에 기존 연락처와 전화번호/이메일/이름을 비교해 중복을 찾습니다. 항목마다
            동작을 바꿀 수 있습니다.
          </DialogDescription>
        </DialogHeader>
        {preview === null ? (
          <Tabs defaultValue={initialPhone === undefined ? "file" : "phone"}>
            <TabsList>
              <TabsTrigger value="file">파일 (.vcf, .csv)</TabsTrigger>
              <TabsTrigger value="account">연결된 계정</TabsTrigger>
              <TabsTrigger value="phone">폰 (KDE Connect)</TabsTrigger>
            </TabsList>
            <TabsContent value="phone" className="space-y-3 py-4" data-testid="import-phone">
              <Select value={phoneId2} onValueChange={setPhoneId}>
                <SelectTrigger className="w-full" aria-label="폰">
                  <SelectValue placeholder="페어링한 폰" />
                </SelectTrigger>
                <SelectContent>
                  {(phones.data ?? []).map((d) => (
                    <SelectItem key={d.id} value={d.id}>
                      {d.name}
                      {d.reachable ? "" : " (연결 안 됨)"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {phones.data?.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  페어링한 폰이 없습니다. 폰 연결 앱에서 폰을 페어링하고, 폰 KDE Connect 앱에서
                  연락처 공유를 켜세요.
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                폰 연락처 전체를 받아 옵니다. 다시 가져오면 폰의 최신 내용으로 다시 비교합니다.
              </p>
              <Button
                disabled={phoneId2 === "" || fromPhone.isPending || load.isPending}
                onClick={() => fromPhone.mutate(phoneId2)}
              >
                {fromPhone.isPending || load.isPending ? "폰에서 받는 중…" : "폰에서 불러오기"}
              </Button>
            </TabsContent>
            <TabsContent value="file" className="py-4">
              <input
                ref={fileRef}
                type="file"
                accept=".vcf,.vcard,.csv,text/vcard,text/csv"
                className="hidden"
                data-testid="import-file"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f !== undefined) void f.text().then((t) => fromFile(f.name, t));
                }}
              />
              <button
                type="button"
                className="flex w-full flex-col items-center gap-2 rounded-lg border-2 border-dashed p-8 text-muted-foreground hover:bg-muted/50"
                onClick={() => fileRef.current?.click()}
              >
                <FileUpIcon className="size-8" />
                폰/구글 연락처에서 내보낸 .vcf 또는 Google CSV 파일을 고르세요
              </button>
            </TabsContent>
            <TabsContent value="account" className="space-y-3 py-4">
              <Select value={accountId} onValueChange={setAccountId}>
                <SelectTrigger className="w-full" aria-label="계정">
                  <SelectValue placeholder="연락처 권한이 있는 계정" />
                </SelectTrigger>
                <SelectContent>
                  {(accounts.data ?? []).map((a: AccountInfo) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.kind === "google" ? "Google People" : "CardDAV"} · {a.identity ?? a.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {accounts.data?.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  연락처 권한이 있는 계정이 없습니다. 연결된 계정 앱에서 Google(연락처 선택) 또는
                  CardDAV 계정을 추가하세요.
                </p>
              )}
              <Button
                disabled={accountId === "" || load.isPending}
                onClick={() => {
                  const a = accounts.data?.find((x) => x.id === accountId);
                  if (a !== undefined)
                    load.mutate({ format: a.kind === "google" ? "google" : "carddav", accountId });
                }}
              >
                {load.isPending ? "불러오는 중…" : "불러오기"}
              </Button>
            </TabsContent>
          </Tabs>
        ) : (
          <div ref={previewRef} className="min-h-0 flex-1 overflow-auto">
            <p className="mb-2 text-sm text-muted-foreground" data-testid="import-summary">
              {preview.items.length}명 · 새로 추가 {counts.create} · 합치기 {counts.merge} ·
              건너뛰기 {counts.skip}
              {preview.collapsed > 0 && ` · 파일 안 중복 ${preview.collapsed}건은 미리 합쳤습니다`}
            </p>
            {preview.warnings.map((w) => (
              <p key={w} className="text-xs text-destructive">
                {w}
              </p>
            ))}
            {narrow ? (
              // 좁은 화면 (모바일): 표 대신 항목마다 카드로 쌓는다
              <ul className="text-sm wrap-anywhere" data-testid="import-preview">
                {preview.items.map((i) => {
                  const action = actions[i.index] ?? i.suggested;
                  return (
                    <li key={i.index} className="space-y-2 border-b py-3 last:border-0">
                      <PreviewContact item={i} />
                      <PreviewMatch item={i} action={action} />
                      <ActionSelect
                        item={i}
                        action={action}
                        narrow
                        onChange={(v) => setActions((a) => ({ ...a, [i.index]: v }))}
                      />
                    </li>
                  );
                })}
              </ul>
            ) : (
              <table className="w-full text-sm" data-testid="import-preview">
                <thead className="sticky top-0 bg-background text-left text-muted-foreground">
                  <tr className="border-b">
                    <th className="py-1.5 font-normal">가져올 연락처</th>
                    <th className="py-1.5 font-normal">기존 연락처와 비교</th>
                    <th className="w-36 py-1.5 font-normal">동작</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.items.map((i) => {
                    const action = actions[i.index] ?? i.suggested;
                    return (
                      <tr key={i.index} className="border-b align-top last:border-0">
                        <td className="py-2 pr-2">
                          <PreviewContact item={i} />
                        </td>
                        <td className="py-2 pr-2">
                          <PreviewMatch item={i} action={action} />
                        </td>
                        <td className="py-2">
                          <ActionSelect
                            item={i}
                            action={action}
                            narrow={false}
                            onChange={(v) => setActions((a) => ({ ...a, [i.index]: v }))}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}
        <DialogFooter>
          {preview !== null && (
            <Button variant="ghost" onClick={() => setPreview(null)}>
              다시 고르기
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            취소
          </Button>
          <Button
            disabled={preview === null || commit.isPending || preview.items.length === 0}
            onClick={() => commit.mutate()}
          >
            가져오기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
