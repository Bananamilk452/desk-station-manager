import type { AppProps } from "@desk/module-sdk/web";
import { useBackStep, useHost, useNarrow } from "@desk/module-sdk/web";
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
import { cn } from "@desk/ui/lib/utils";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ChevronLeftIcon,
  CopyIcon,
  DownloadIcon,
  MailIcon,
  PencilIcon,
  PhoneIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Contact, ContactInput } from "../shared/types.ts";
import { contactsApi, emptyInput, errorMessage, initialOf, nameOf } from "./api.ts";
import { ContactForm } from "./ContactForm.tsx";
import { ImportDialog } from "./ImportDialog.tsx";

// 연락처 앱 (T3.27): 목록/검색/상세/편집, 가져오기(T3.28~T3.31), 중복 병합(T3.32)

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

const TYPE_LABEL: Record<string, string> = {
  cell: "휴대폰",
  home: "집",
  work: "직장",
  fax: "팩스",
  other: "기타",
};

export default function ContactsApp(props: AppProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <Contacts {...props} />
    </QueryClientProvider>
  );
}

type Mode = { type: "view" } | { type: "edit" } | { type: "new" };

type ListRow = { kind: "header"; initial: string } | { kind: "contact"; contact: Contact };

const HEADER_ROW = 20;
const CONTACT_ROW = 44;

const USED_IMPORTS_KEY = "desk.contacts.usedImports";

function usedImports(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(USED_IMPORTS_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function markImportUsed(rid: string) {
  const used = usedImports();
  if (!used.includes(rid))
    localStorage.setItem(USED_IMPORTS_KEY, JSON.stringify([...used, rid].slice(-50)));
}

function Contacts({ params }: AppProps) {
  const host = useHost();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["contacts"], queryFn: contactsApi.list });
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<string | null>(params["uid"] ?? null);
  const [mode, setMode] = useState<Mode>({ type: "view" });
  const [importing, setImporting] = useState<{
    file: { name: string; text: string } | null;
    phone?: string | null;
    rid?: string;
  } | null>(null);
  const [dupes, setDupes] = useState(false);
  const [removing, setRemoving] = useState<Contact | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["contacts"] });

  useEffect(() => host.events.subscribe("contacts", "changed", refresh));

  // 파일 관리자에서 .vcf를 열면 가져오기 미리보기로 (app.opens)
  const [lastPath, setLastPath] = useState<string | null>(null);
  const path = params["path"] ?? null;
  if (path !== lastPath) {
    setLastPath(path);
    if (path !== null)
      void contactsApi
        .readFile(path)
        .then((text) => setImporting({ file: { name: path, text } }))
        .catch((err: unknown) =>
          host.toast({
            title: "파일을 열지 못했습니다",
            body: errorMessage(err),
            severity: "error",
          }),
        );
  }
  // 폰 연결 앱에서 "연락처 가져오기" (T8.11): KDE Connect 탭을 고른 채로 연다.
  // 같은 요청(rid)은 한 번만 연다 (창 배치 복원 시 다시 뜨지 않게)
  // 사용 표시는 가져오기 창이 실제로 뜬 뒤에 한다 (렌더가 버려져도 요청이 사라지지 않게)
  const rid = params["import"] === "kdeconnect" ? (params["rid"] ?? null) : null;
  const [lastRid, setLastRid] = useState<string | null>(null);
  if (rid !== lastRid) {
    setLastRid(rid);
    if (rid !== null && !usedImports().includes(rid)) {
      const device = params["device"] ?? "";
      setImporting({ file: null, phone: device === "" ? null : device, rid });
    }
  }
  const [lastUid, setLastUid] = useState(params["uid"]);
  if (params["uid"] !== lastUid) {
    setLastUid(params["uid"]);
    if (params["uid"] !== undefined) setSelected(params["uid"]);
  }

  const items = useMemo(() => list.data?.items ?? [], [list.data]);
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const digits = q.replaceAll(/\D/g, "");
    if (needle === "") return items;
    return items.filter(
      (c) =>
        nameOf(c).toLowerCase().includes(needle) ||
        c.org.toLowerCase().includes(needle) ||
        c.emails.some((e) => e.value.toLowerCase().includes(needle)) ||
        (digits.length >= 3 &&
          c.phones.some((p) => p.value.replaceAll(/\D/g, "").includes(digits))) ||
        initialOf(nameOf(c)) === needle,
    );
  }, [items, q]);
  const current = items.find((c) => c.uid === selected) ?? null;

  const save = useMutation({
    mutationFn: (c: ContactInput) =>
      mode.type === "new" || current === null
        ? contactsApi.create(c)
        : contactsApi.update(current.uid, c),
    onSuccess: (c) => {
      refresh();
      setSelected(c.uid);
      setMode({ type: "view" });
      host.toast({ title: "저장했습니다", severity: "success" });
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const remove = useMutation({
    mutationFn: (c: Contact) => contactsApi.remove(c.uid),
    onSuccess: () => {
      setRemoving(null);
      setSelected(null);
      refresh();
      host.toast({ title: "지웠습니다" });
    },
    onError: (err) =>
      host.toast({ title: "지우지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const sync = useMutation({
    mutationFn: contactsApi.sync,
    onSuccess: (r) => {
      qc.setQueryData(["contacts"], r);
      host.toast({ title: "새로 고쳤습니다", body: `${r.items.length}명`, severity: "success" });
    },
    onError: (err) =>
      host.toast({ title: "새로 고치지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  // 이니셜로 묶기
  const grouped = useMemo(() => {
    const m = new Map<string, Contact[]>();
    for (const c of filtered) {
      const k = initialOf(nameOf(c));
      m.set(k, [...(m.get(k) ?? []), c]);
    }
    return [...m.entries()];
  }, [filtered]);
  // 목록 가상화 (T9.2): 이니셜 머리글과 연락처를 한 줄씩 펴서 보이는 행만 그린다
  const rows = useMemo(
    () =>
      grouped.flatMap(([initial, cs]): ListRow[] => [
        { kind: "header", initial },
        ...cs.map((contact): ListRow => ({ kind: "contact", contact })),
      ]),
    [grouped],
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  // React Compiler를 쓰지 않으므로 useVirtualizer의 메모이제이션 경고는 해당 없다
  // oxlint-disable-next-line react/incompatible-library
  const virt = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (rows[i]?.kind === "header" ? HEADER_ROW : CONTACT_ROW),
    getItemKey: (i) => {
      const row = rows[i];
      if (row === undefined) return i;
      return row.kind === "header" ? `h:${row.initial}` : row.contact.uid;
    },
    overscan: 12,
  });

  const [rootRef, narrow] = useNarrow();
  const toList = () => {
    setSelected(null);
    setMode({ type: "view" });
  };
  // 좁은 화면 (모바일): 목록 → 상세(→ 고치기) 한 칸씩. 뒤로 가기는 한 단계씩 돌아간다
  useBackStep(narrow && (current !== null || mode.type === "new"), toList);
  useBackStep(narrow && current !== null && mode.type === "edit", () => setMode({ type: "view" }));
  const pane = !narrow ? "all" : current !== null || mode.type === "new" ? "detail" : "list";

  return (
    <div
      ref={rootRef}
      className="flex h-full min-h-0"
      data-narrow={narrow}
      data-pane={pane}
      data-testid="contacts-app"
    >
      <aside
        className={cn(
          "flex w-72 shrink-0 flex-col border-r",
          narrow && "w-full border-r-0",
          narrow && pane !== "list" && "hidden",
        )}
        aria-label="연락처 목록"
      >
        <div className="flex items-center gap-1 border-b p-2">
          <div className="relative flex-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="연락처 검색"
              placeholder="이름, 전화, 이메일"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className={cn("h-8 pl-7", narrow && "h-10")}
            />
          </div>
          <Button
            size={narrow ? "icon-lg" : "icon-sm"}
            className={cn(narrow && "size-10")}
            aria-label="새 연락처"
            onClick={() => setMode({ type: "new" })}
          >
            <PlusIcon />
          </Button>
        </div>
        <div className="flex items-center gap-1 border-b px-2 py-1.5">
          <Button
            size={narrow ? "lg" : "xs"}
            variant="ghost"
            onClick={() => setImporting({ file: null })}
          >
            <DownloadIcon />
            가져오기
          </Button>
          <Button size={narrow ? "lg" : "xs"} variant="ghost" onClick={() => setDupes(true)}>
            <UsersIcon />
            중복 찾기
          </Button>
          <Button
            size={narrow ? "icon-lg" : "icon-xs"}
            variant="ghost"
            className="ml-auto"
            aria-label="새로 고침"
            onClick={() => sync.mutate()}
            disabled={sync.isPending}
          >
            <RefreshCwIcon className={cn(sync.isPending && "animate-spin")} />
          </Button>
        </div>
        <div
          ref={scrollRef}
          className="relative min-h-0 flex-1 overflow-y-auto"
          data-testid="contact-list"
        >
          {list.isError && (
            <p className="p-3 text-sm text-destructive">{errorMessage(list.error)}</p>
          )}
          <div className="relative" style={{ height: virt.getTotalSize() }}>
            {virt.getVirtualItems().map((v) => {
              const row = rows[v.index];
              if (row === undefined) return null;
              if (row.kind === "header") {
                return (
                  <h4
                    key={`h:${row.initial}`}
                    ref={virt.measureElement}
                    data-index={v.index}
                    className="absolute right-0 left-0 bg-background/95 px-3 py-0.5 text-xs font-medium text-muted-foreground"
                    style={{ top: v.start }}
                  >
                    {row.initial}
                  </h4>
                );
              }
              const c = row.contact;
              return (
                <button
                  key={c.uid}
                  ref={virt.measureElement}
                  data-index={v.index}
                  type="button"
                  onClick={() => {
                    setSelected(c.uid);
                    setMode({ type: "view" });
                  }}
                  className={cn(
                    "absolute right-0 left-0 flex w-full items-center gap-2.5 px-3 py-1.5 text-left hover:bg-muted/60",
                    narrow && "min-h-13 py-2",
                    selected === c.uid && "bg-accent text-accent-foreground",
                  )}
                  style={{ top: v.start }}
                  data-testid="contact-row"
                >
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-medium text-primary">
                    {nameOf(c).charAt(0)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{nameOf(c)}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {c.phones[0]?.value ?? c.emails[0]?.value ?? c.org}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
          {list.isSuccess && items.length === 0 && (
            <p className="p-4 text-center text-sm text-muted-foreground">
              연락처가 없습니다. 새로 만들거나 가져오세요.
            </p>
          )}
        </div>
        <p className="border-t px-3 py-1 text-xs text-muted-foreground">{items.length}명</p>
      </aside>

      <main
        className={cn(
          "min-w-0 flex-1 overflow-y-auto p-6",
          narrow && "p-3",
          narrow && pane !== "detail" && "hidden",
        )}
      >
        {narrow && pane === "detail" && (
          <Button
            variant="ghost"
            size="lg"
            className="-ml-2 mb-2"
            data-testid="contact-back"
            onClick={() => (mode.type === "edit" ? setMode({ type: "view" }) : toList())}
          >
            <ChevronLeftIcon />
            {mode.type === "edit" ? "연락처" : "목록"}
          </Button>
        )}
        {mode.type === "new" ? (
          <>
            <h2 className="mb-4 text-lg font-semibold">새 연락처</h2>
            <ContactForm
              key="new"
              initial={emptyInput()}
              saving={save.isPending}
              onSave={(c) => save.mutate(c)}
              onCancel={() => setMode({ type: "view" })}
            />
          </>
        ) : current === null ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-muted-foreground">
            <UsersIcon className="size-10 opacity-40" />
            <p>연락처를 고르세요</p>
          </div>
        ) : mode.type === "edit" ? (
          <>
            <h2 className="mb-4 text-lg font-semibold">{nameOf(current)} 고치기</h2>
            <ContactForm
              key={current.uid}
              initial={current}
              saving={save.isPending}
              onSave={(c) => save.mutate(c)}
              onCancel={() => setMode({ type: "view" })}
            />
          </>
        ) : (
          <ContactDetail
            contact={current}
            narrow={narrow}
            onEdit={() => setMode({ type: "edit" })}
            onRemove={() => setRemoving(current)}
          />
        )}
      </main>

      {importing !== null && (
        <ImportDialog
          initialFile={importing.file}
          initialPhone={importing.phone}
          onShown={() => {
            if (importing.rid !== undefined) markImportUsed(importing.rid);
          }}
          onClose={() => setImporting(null)}
          onDone={refresh}
        />
      )}
      {dupes && <DuplicatesDialog onClose={() => setDupes(false)} onDone={refresh} />}
      <AlertDialog open={removing !== null} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {removing === null ? "" : nameOf(removing)} 연락처를 지울까요?
            </AlertDialogTitle>
            <AlertDialogDescription>동기화된 폰에서도 지워집니다.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => removing !== null && remove.mutate(removing)}
            >
              지우기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function ContactDetail({
  contact: c,
  narrow,
  onEdit,
  onRemove,
}: {
  contact: Contact;
  narrow: boolean;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const host = useHost();
  const copy = (v: string) =>
    void navigator.clipboard
      .writeText(v)
      .then(() => host.toast({ title: "복사했습니다", body: v }));
  const copySize = narrow ? "icon-lg" : "icon-xs";
  return (
    <article className="max-w-xl" data-testid="contact-detail">
      <header className={cn("mb-5 flex items-center gap-4", narrow && "gap-3")}>
        <span
          className={cn(
            "flex size-16 shrink-0 items-center justify-center rounded-full bg-primary/15 text-2xl font-medium text-primary",
            narrow && "size-12 text-xl",
          )}
        >
          {nameOf(c).charAt(0)}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-xl font-semibold">{nameOf(c)}</h2>
          {(c.org !== "" || c.title !== "") && (
            <p className="text-sm text-muted-foreground">
              {[c.org, c.title].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
        <Button size={narrow ? "lg" : "sm"} variant="outline" onClick={onEdit}>
          <PencilIcon />
          고치기
        </Button>
        <Button
          size={narrow ? "icon-lg" : "icon-sm"}
          variant="ghost"
          className="text-destructive"
          aria-label="지우기"
          onClick={onRemove}
        >
          <Trash2Icon />
        </Button>
      </header>
      <dl className="space-y-3 text-sm">
        {c.phones.map((p, i) => (
          <div key={`p${i}`} className="flex items-center gap-3">
            <PhoneIcon className="size-4 shrink-0 text-muted-foreground" />
            <dt className="w-14 shrink-0 text-muted-foreground">
              {TYPE_LABEL[p.type] ?? (p.type || "전화")}
            </dt>
            <dd className="min-w-0 flex-1 wrap-anywhere">
              <a href={`tel:${c.phonesE164[i] ?? p.value}`} className="hover:underline">
                {p.value}
              </a>
              {c.phonesE164[i] !== null && c.phonesE164[i] !== undefined && (
                <span className="ml-2 font-mono text-xs text-muted-foreground">
                  {c.phonesE164[i]}
                </span>
              )}
            </dd>
            <Button
              size={copySize}
              variant="ghost"
              aria-label="번호 복사"
              onClick={() => copy(p.value)}
            >
              <CopyIcon />
            </Button>
          </div>
        ))}
        {c.emails.map((e, i) => (
          <div key={`e${i}`} className="flex items-center gap-3">
            <MailIcon className="size-4 shrink-0 text-muted-foreground" />
            <dt className="w-14 shrink-0 text-muted-foreground">
              {TYPE_LABEL[e.type] ?? (e.type || "이메일")}
            </dt>
            <dd className="min-w-0 flex-1 wrap-anywhere">{e.value}</dd>
            <Button
              size={copySize}
              variant="ghost"
              aria-label="이메일 복사"
              onClick={() => copy(e.value)}
            >
              <CopyIcon />
            </Button>
          </div>
        ))}
        {c.addresses.map((a, i) => (
          <div key={`a${i}`} className="flex gap-3">
            <dt className="w-[4.75rem] shrink-0 text-muted-foreground">주소</dt>
            <dd className="min-w-0 wrap-anywhere">
              {[a.street, a.locality, a.region, a.postalCode, a.country].filter(Boolean).join(" ")}
            </dd>
          </div>
        ))}
        {c.birthday !== null && (
          <div className="flex gap-3">
            <dt className="w-[4.75rem] shrink-0 text-muted-foreground">생일</dt>
            <dd>{c.birthday.startsWith("--") ? c.birthday.slice(2) : c.birthday}</dd>
          </div>
        )}
        {c.note !== "" && (
          <div className="flex gap-3">
            <dt className="w-[4.75rem] shrink-0 text-muted-foreground">메모</dt>
            <dd className="min-w-0 whitespace-pre-wrap wrap-anywhere">{c.note}</dd>
          </div>
        )}
      </dl>
    </article>
  );
}

function DuplicatesDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const host = useHost();
  const qc = useQueryClient();
  const groups = useQuery({ queryKey: ["duplicates"], queryFn: contactsApi.duplicates });
  const merge = useMutation({
    mutationFn: contactsApi.merge,
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: ["duplicates"] });
      onDone();
      host.toast({ title: `${nameOf(c)}(으)로 합쳤습니다`, severity: "success" });
    },
    onError: (err) =>
      host.toast({ title: "합치지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const REASON: Record<string, string> = { phone: "전화", email: "이메일", name: "이름" };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="flex max-h-[85vh] flex-col sm:max-w-2xl"
        data-testid="duplicates-dialog"
      >
        <DialogHeader>
          <DialogTitle>중복 연락처</DialogTitle>
          <DialogDescription>
            전화번호나 이메일이 같은 연락처 묶음입니다. 합치면 첫 번째 연락처에 정보를 모으고
            나머지는 지웁니다.
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
          {groups.data?.groups.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">중복이 없습니다</p>
          )}
          {groups.data?.groups.map((g) => (
            <section key={g.uids.join(",")} className="rounded-lg border p-3">
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                {g.names.map((n, i) => (
                  <Badge key={`${n}${i}`} variant="secondary">
                    {n}
                  </Badge>
                ))}
                <span className="text-xs text-muted-foreground">
                  · {g.reasons.map((r) => REASON[r]).join(", ")} 같음
                </span>
                <Button
                  size="sm"
                  className="ml-auto"
                  onClick={() => merge.mutate(g.uids)}
                  disabled={merge.isPending}
                >
                  합치기
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                합친 결과: <b className="text-foreground">{nameOf(g.merged)}</b> ·{" "}
                {[
                  ...g.merged.phones.map((p) => p.value),
                  ...g.merged.emails.map((e) => e.value),
                ].join(" · ")}
              </p>
            </section>
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            닫기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
