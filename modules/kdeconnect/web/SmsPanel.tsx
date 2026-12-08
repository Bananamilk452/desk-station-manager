import { apiRequest, ApiRequestError, useBackStep, useHost } from "@desk/module-sdk/web";
import {
  kdeSmsMessageSchema,
  smsAddressSchema,
  type KdeDevice,
  type KdeSmsMessage,
} from "@desk/shared";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@desk/ui/components/alert-dialog";
import { Button } from "@desk/ui/components/button";
import { Input } from "@desk/ui/components/input";
import { Textarea } from "@desk/ui/components/textarea";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeftIcon, MessageSquarePlusIcon, RefreshCwIcon, SendIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { useKdcNarrow } from "./layout.ts";

// 문자 (ADR 041): 대화 목록 → 대화 보기 → 답장. 새 대화(번호 직접 입력)는 확인 창을 거친다.
// 받는 사람 이름은 연락처 앱 조회(`/lookup`)로 보여 준다. 본문은 서버에 저장하지 않는다(폰이 원본).

const BASE = "/api/kdeconnect";
const listSchema = z.object({ items: z.array(kdeSmsMessageSchema) });
const lookupSchema = z.object({
  items: z.array(z.object({ name: z.string(), phone: z.string().nullable() })),
});

function errorMessage(err: unknown): string {
  if (err instanceof ApiRequestError || err instanceof Error) return err.message;
  return String(err);
}

const digits = (s: string) => s.replace(/\D/g, "");

/** 010-1234-5678 / +82 10-1234-5678 같은 번호가 같은가 (국가 번호 0/82 차이를 무시하고 뒤 9자리 비교) */
export function samePhone(a: string, b: string): boolean {
  const x = digits(a);
  const y = digits(b);
  if (x === "" || y === "") return false;
  if (x === y) return true;
  return x.length >= 9 && y.length >= 9 && x.slice(-9) === y.slice(-9);
}

function useContactName(address: string): string | null {
  const q = useQuery({
    queryKey: ["kdeconnect", "contact", digits(address)],
    queryFn: () =>
      apiRequest(`/api/modules/contacts/lookup?q=${encodeURIComponent(address)}&limit=5`, {
        schema: lookupSchema,
      }).catch(() => ({ items: [] })),
    staleTime: 5 * 60_000,
  });
  return q.data?.items.find((c) => c.phone !== null && samePhone(c.phone, address))?.name ?? null;
}

function Who({ addresses }: { addresses: string[] }) {
  const first = addresses[0] ?? "";
  const name = useContactName(first);
  const rest = addresses.length > 1 ? ` 외 ${addresses.length - 1}명` : "";
  return (
    <span className="truncate">
      {name ?? first}
      {rest}
      {name !== null && <span className="ml-1 text-xs text-muted-foreground">{first}</span>}
    </span>
  );
}

function when(ms: number): string {
  const d = new Date(ms);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" })
    : d.toLocaleDateString("ko-KR", { month: "short", day: "numeric" });
}

export function SmsPanel({ d }: { d: KdeDevice }) {
  const host = useHost();
  const qc = useQueryClient();
  const dev = `${BASE}/devices/${encodeURIComponent(d.id)}`;
  const key = ["kdeconnect", "sms", d.id];
  const list = useQuery({
    queryKey: key,
    queryFn: () => apiRequest(`${dev}/sms`, { schema: listSchema }),
    enabled: d.reachable,
  });
  const [thread, setThread] = useState<KdeSmsMessage | null>(null);
  const [composing, setComposing] = useState(false);
  const deviceId = d.id;
  useEffect(
    () =>
      host.events.subscribe("kdeconnect", "sms", () => {
        void qc.invalidateQueries({ queryKey: ["kdeconnect", "sms", deviceId] });
      }),
    [host, qc, deviceId],
  );

  const narrow = useKdcNarrow();
  const close = () => {
    setThread(null);
    setComposing(false);
  };
  const detail = composing || thread !== null;
  useBackStep(narrow && detail, close);

  if (!d.reachable)
    return <p className="text-sm text-muted-foreground">폰이 연결되어 있지 않습니다.</p>;
  return (
    <div
      className={cn("flex h-[440px] min-h-0 rounded-lg border", narrow && "h-auto")}
      data-testid="sms-panel"
    >
      <div className={cn("flex w-64 shrink-0 flex-col border-r", narrow && "w-full border-r-0")}>
        <div className="flex items-center gap-1 border-b p-2">
          <span className="flex-1 text-sm font-medium">대화</span>
          <Button
            size={narrow ? "icon" : "icon-sm"}
            variant="ghost"
            className={cn(narrow && "touch-target")}
            aria-label="문자 새로 고침"
            onClick={() => void list.refetch()}
          >
            <RefreshCwIcon className={list.isFetching ? "animate-spin" : ""} />
          </Button>
          <Button
            size={narrow ? "icon" : "icon-sm"}
            variant="ghost"
            className={cn(narrow && "touch-target")}
            aria-label="새 문자"
            onClick={() => {
              setComposing(true);
              setThread(null);
            }}
          >
            <MessageSquarePlusIcon />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          {list.isError && (
            <p className="p-2 text-xs text-destructive">{errorMessage(list.error)}</p>
          )}
          {list.data?.items.length === 0 && (
            <p className="p-2 text-xs text-muted-foreground">문자 대화가 없습니다.</p>
          )}
          {list.data?.items.map((m) => (
            <button
              key={m.threadId}
              type="button"
              data-testid="sms-conversation"
              data-thread={m.threadId}
              onClick={() => {
                setThread(m);
                setComposing(false);
              }}
              className={cn(
                "flex w-full flex-col gap-0.5 border-b px-2 py-1.5 text-left text-sm hover:bg-muted/60",
                narrow && "px-3 py-2.5 last:border-b-0",
                thread?.threadId === m.threadId && "bg-muted/60",
              )}
            >
              <div className="flex items-center gap-2">
                {!m.read && !m.outgoing && (
                  <span
                    className="size-2 shrink-0 rounded-full bg-primary"
                    aria-label="읽지 않음"
                  />
                )}
                <Who addresses={m.addresses} />
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                  {when(m.date)}
                </span>
              </div>
              <span className="truncate text-xs text-muted-foreground">
                {m.outgoing ? "나: " : ""}
                {m.body}
              </span>
            </button>
          ))}
        </div>
      </div>
      {/* 좁은 화면 (모바일): 대화/새 문자는 앱 전체를 덮는다. 앱 바깥 요소(relative)가 기준이고 그 사이에는 positioned 요소가 없다 */}
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col",
          narrow && "absolute inset-0 z-20 bg-background",
          narrow && !detail && "hidden",
        )}
      >
        {composing ? (
          <NewMessage
            dev={dev}
            onSent={() => setComposing(false)}
            onBack={narrow ? close : undefined}
          />
        ) : thread === null ? (
          <p className="m-auto text-sm text-muted-foreground">대화를 고르거나 새 문자를 쓰세요.</p>
        ) : (
          <Thread
            key={thread.threadId}
            dev={dev}
            deviceId={d.id}
            head={thread}
            onBack={narrow ? close : undefined}
          />
        )}
      </div>
    </div>
  );
}

function BackButton({ onBack }: { onBack: () => void }) {
  return (
    <Button
      size="icon"
      variant="ghost"
      className="touch-target shrink-0"
      aria-label="대화 목록"
      data-testid="sms-back"
      onClick={onBack}
    >
      <ChevronLeftIcon />
    </Button>
  );
}

function Thread({
  dev,
  deviceId,
  head,
  onBack,
}: {
  dev: string;
  deviceId: string;
  head: KdeSmsMessage;
  onBack?: (() => void) | undefined;
}) {
  const host = useHost();
  const qc = useQueryClient();
  const key = ["kdeconnect", "sms", deviceId, head.threadId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => apiRequest(`${dev}/sms/${head.threadId}?limit=50`, { schema: listSchema }),
  });
  const threadId = head.threadId;
  useEffect(
    () =>
      host.events.subscribe("kdeconnect", "sms", (data) => {
        const t = z.object({ threadId: z.number() }).safeParse(data);
        if (t.success && t.data.threadId === threadId)
          void qc.invalidateQueries({ queryKey: ["kdeconnect", "sms", deviceId, threadId] });
      }),
    [host, qc, deviceId, threadId],
  );
  const end = useRef<HTMLDivElement>(null);
  const count = q.data?.items.length ?? 0;
  useEffect(() => {
    if (count > 0) end.current?.scrollIntoView({ block: "end" });
  }, [count]);
  const [text, setText] = useState("");
  const send = useMutation({
    mutationFn: () =>
      apiRequest(`${dev}/sms`, { method: "POST", body: { addresses: head.addresses, text } }),
    onSuccess: () => {
      setText("");
      host.toast({ title: "문자를 보냈습니다", severity: "success" });
      void qc.invalidateQueries({ queryKey: key });
    },
    onError: (err) =>
      host.toast({ title: "보내지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  return (
    <>
      <div
        className={cn(
          "flex items-center gap-2 border-b p-2 text-sm font-medium",
          onBack !== undefined && "gap-1 py-1 pl-1",
        )}
        data-testid="sms-thread-head"
      >
        {onBack !== undefined && <BackButton onBack={onBack} />}
        <Who addresses={head.addresses} />
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-auto p-3" data-testid="sms-thread">
        {q.isError && <p className="text-xs text-destructive">{errorMessage(q.error)}</p>}
        {q.data?.items.map((m) => (
          <div key={m.id} className={`flex ${m.outgoing ? "justify-end" : "justify-start"}`}>
            <div
              data-testid="sms-message"
              data-outgoing={m.outgoing ? "1" : "0"}
              className={`max-w-[75%] rounded-2xl break-words px-3 py-1.5 text-sm whitespace-pre-wrap ${m.outgoing ? "bg-primary text-primary-foreground" : "bg-muted"}`}
            >
              {m.body}
              <div
                className={`mt-0.5 text-[10px] ${m.outgoing ? "text-primary-foreground/70" : "text-muted-foreground"}`}
              >
                {when(m.date)}
              </div>
            </div>
          </div>
        ))}
        <div ref={end} />
      </div>
      <div className="flex gap-2 border-t p-2">
        <Textarea
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label="답장"
          placeholder="문자 입력"
          className="min-h-0 resize-none"
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && text.trim() !== "") send.mutate();
          }}
        />
        <Button
          size={onBack !== undefined ? "icon-lg" : "default"}
          className={cn(onBack !== undefined && "touch-target self-end")}
          disabled={text.trim() === "" || send.isPending}
          onClick={() => send.mutate()}
          aria-label="문자 보내기"
        >
          <SendIcon />
        </Button>
      </div>
    </>
  );
}

function NewMessage({
  dev,
  onSent,
  onBack,
}: {
  dev: string;
  onSent: () => void;
  onBack?: (() => void) | undefined;
}) {
  const host = useHost();
  const qc = useQueryClient();
  const [to, setTo] = useState("");
  const [text, setText] = useState("");
  const [confirm, setConfirm] = useState(false);
  const valid = smsAddressSchema.safeParse(to).success;
  const send = useMutation({
    mutationFn: () =>
      apiRequest(`${dev}/sms`, { method: "POST", body: { addresses: [to.trim()], text } }),
    onSuccess: () => {
      host.toast({ title: "문자를 보냈습니다", severity: "success" });
      void qc.invalidateQueries({ queryKey: ["kdeconnect", "sms"] });
      onSent();
    },
    onError: (err) =>
      host.toast({ title: "보내지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  return (
    <div
      className={cn("flex flex-col gap-2 p-3", onBack !== undefined && "min-h-0 overflow-y-auto")}
      data-testid="sms-new"
    >
      {onBack !== undefined && (
        <div className="-mx-3 -mt-3 flex items-center gap-1 border-b py-1 pl-1 text-sm font-medium">
          <BackButton onBack={onBack} />새 문자
        </div>
      )}
      <Input
        placeholder="받는 사람 번호 (010-1234-5678)"
        aria-label="받는 사람 번호"
        value={to}
        onChange={(e) => setTo(e.target.value)}
      />
      {to !== "" && !valid && <p className="text-xs text-destructive">전화번호 형식이 아닙니다</p>}
      <Textarea
        rows={5}
        aria-label="새 문자 내용"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <Button
        className="self-start"
        disabled={!valid || text.trim() === "" || send.isPending}
        onClick={() => setConfirm(true)}
      >
        <SendIcon /> 보내기
      </Button>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>문자를 보낼까요?</AlertDialogTitle>
            <AlertDialogDescription>
              {to.trim()}에게 폰으로 문자를 보냅니다. 보낸 문자는 되돌릴 수 없고 통신사 요금이 들 수
              있습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction onClick={() => send.mutate()}>보내기</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
