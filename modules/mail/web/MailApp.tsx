import {
  AiBlockedIcon,
  mailFolderPolicy,
  toggleAiPolicy,
  useAiPolicies,
  type AiPolicyItem,
} from "@desk/module-ai-actions/web/AiPolicies";
import type { AppProps } from "@desk/module-sdk/web";
import { useBackStep, useHost, useNarrow, useRefreshHandler } from "@desk/module-sdk/web";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@desk/ui/components/context-menu";
import { Spinner } from "@desk/ui/components/spinner";
import { cn } from "@desk/ui/lib/utils";
import {
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AlertTriangleIcon,
  ArchiveIcon,
  FileTextIcon,
  FolderIcon,
  InboxIcon,
  MailPlusIcon,
  PaperclipIcon,
  RefreshCwIcon,
  SearchIcon,
  SendIcon,
  ShieldAlertIcon,
  StarIcon,
  Trash2Icon,
  UserCogIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ComposeMode, Draft, Folder, MailAccount, MessageSummary } from "../shared/types.ts";
import {
  errorMessage,
  folderLabel,
  mailApi,
  senderName,
  shortDate,
  type ListQuery,
} from "./api.ts";
import { Composer } from "./Composer.tsx";
import { IdentitiesDialog } from "./IdentitiesDialog.tsx";
import { MessageView } from "./MessageView.tsx";
import "./mail.css";

// 메일 앱 (T4.6, T4.12): 통합 받은편지함 + 계정별 폴더, 가상화 목록, 읽기/작성 창.

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

export default function MailApp(props: AppProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <Mail {...props} />
    </QueryClientProvider>
  );
}

type View =
  | { type: "unified" }
  | { type: "account"; accountId: string }
  | { type: "folder"; folderId: string };

const FOLDER_ICON: Record<string, ReactNode> = {
  inbox: <InboxIcon className="size-4" />,
  sent: <SendIcon className="size-4" />,
  drafts: <FileTextIcon className="size-4" />,
  trash: <Trash2Icon className="size-4" />,
  junk: <ShieldAlertIcon className="size-4" />,
  archive: <ArchiveIcon className="size-4" />,
};

function Mail({ params, windowId }: AppProps) {
  const host = useHost();
  const qc = useQueryClient();
  // 좁은 화면 (T13.6): 메일함 → 목록 → 읽기/작성을 한 화면씩. 뒤로 가기는 히스토리와 맞춘다
  const [rootRef, narrow] = useNarrow();
  const [showFolders, setShowFolders] = useState(false);
  const accounts = useQuery({ queryKey: ["mail", "accounts"], queryFn: mailApi.accounts });
  const identities = useQuery({ queryKey: ["mail", "identities"], queryFn: mailApi.identities });
  const [view, setView] = useState<View>({ type: "unified" });
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [selected, setSelected] = useState<string | null>(params["message"] ?? null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [manageIds, setManageIds] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const aiPolicies = useAiPolicies();

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 250);
    return () => clearTimeout(t);
  }, [search]);

  const refresh = () => void qc.invalidateQueries({ queryKey: ["mail"] });
  useEffect(() => host.events.subscribe("mail", "changed", refresh));
  useEffect(() => host.events.subscribe("accounts", "changed", refresh));

  // 딥링크: 알림의 `/app/mail?message=…`, 액션 `compose=new`, 발송 실패 `draft=…`
  const [lastParams, setLastParams] = useState("");
  const paramKey = JSON.stringify(params);
  if (paramKey !== lastParams) {
    setLastParams(paramKey);
    if (params["message"] !== undefined) setSelected(params["message"]);
  }
  const compose = params["compose"];
  const draftParam = params["draft"];
  useEffect(() => {
    const open =
      compose === "new"
        ? mailApi.createDraft("new")
        : draftParam !== undefined
          ? mailApi.draft(draftParam)
          : null;
    void open?.then(setDraft).catch(() => undefined);
  }, [compose, draftParam]);

  const allFolders = useMemo(
    () => accounts.data?.accounts.flatMap((a) => a.folders) ?? [],
    [accounts.data],
  );
  const query: ListQuery = useMemo(() => {
    const base: ListQuery = { q: debounced, unread: unreadOnly };
    if (view.type === "folder") return { ...base, folderId: view.folderId };
    if (view.type === "account") return { ...base, accountId: view.accountId };
    return { ...base, view: "unified" };
  }, [view, debounced, unreadOnly]);

  const list = useInfiniteQuery({
    queryKey: ["mail", "list", query],
    queryFn: ({ pageParam }) => mailApi.messages(query, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
  });
  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const current = items.find((m) => m.id === selected) ?? null;
  const currentFolder = allFolders.find((f) => f.id === current?.folderId) ?? null;
  const accountFolders = allFolders.filter((f) => f.accountId === (current?.accountId ?? ""));

  useEffect(() => {
    const title =
      view.type === "folder"
        ? (() => {
            const f = allFolders.find((x) => x.id === view.folderId);
            return f === undefined ? "메일" : folderLabel(f);
          })()
        : view.type === "account"
          ? (accounts.data?.accounts.find((a) => a.id === view.accountId)?.label ?? "메일")
          : "통합 받은편지함";
    host.setWindowTitle(windowId, `메일 — ${title}`);
  }, [view, allFolders, accounts.data, host, windowId]);

  async function openCompose(mode: ComposeMode, sourceId?: string) {
    try {
      setDraft(await mailApi.createDraft(mode, sourceId));
    } catch (err) {
      host.toast({
        title: "작성 화면을 열지 못했습니다",
        body: errorMessage(err),
        severity: "error",
      });
    }
  }

  const select = (m: MessageSummary) => {
    setDraft(null);
    setSelected(m.id);
    if (!m.seen)
      void mailApi
        .act({ ids: [m.id], action: "seen" })
        .then(refresh)
        .catch((err: unknown) =>
          host.toast({
            title: "읽음 표시를 서버에 반영하지 못했습니다",
            body: errorMessage(err),
            severity: "warning",
          }),
        );
  };

  const doAction = async (
    action: "unseen" | "flag" | "unflag" | "trash" | "delete" | "move",
    folderId?: string,
  ) => {
    if (current === null) return;
    const idx = items.findIndex((m) => m.id === current.id);
    await mailApi.act({
      ids: [current.id],
      action,
      ...(folderId === undefined ? {} : { folderId }),
      ...(action === "delete" ? { confirm: true as const } : {}),
    });
    if (action === "trash" || action === "delete" || action === "move" || action === "unseen") {
      const next = items[idx + 1] ?? items[idx - 1] ?? null;
      // 좁은 화면에서는 다음 메일을 열지 않고 목록으로 돌아간다
      setSelected(action === "unseen" || narrow ? null : (next?.id ?? null));
    }
    refresh();
  };

  const sync = async () => {
    setSyncing(true);
    try {
      const res = await mailApi.sync();
      if (res.errors.length > 0)
        host.toast({
          title: "일부 계정을 동기화하지 못했습니다",
          body: res.errors.join("\n"),
          severity: "warning",
        });
      refresh();
    } catch (err) {
      host.toast({ title: "동기화 실패", body: errorMessage(err), severity: "error" });
    } finally {
      setSyncing(false);
    }
  };

  useBackStep(narrow && showFolders, () => setShowFolders(false));
  useBackStep(narrow && selected !== null, () => setSelected(null));
  useBackStep(narrow && draft !== null, () => setDraft(null));
  useRefreshHandler(windowId, sync);
  const pane = !narrow
    ? "all"
    : draft !== null || selected !== null
      ? "detail"
      : showFolders
        ? "folders"
        : "list";
  const chooseView = (v: View) => {
    setView(v);
    setShowFolders(false);
  };

  const data = accounts.data;
  const unifiedUnread =
    data?.accounts.reduce(
      (s, a) => s + (a.folders.find((f) => f.specialUse === "inbox")?.unread ?? 0),
      0,
    ) ?? 0;

  return (
    <div
      ref={rootRef}
      className="flex h-full min-h-0 bg-background text-foreground"
      data-testid="mail-app"
      data-narrow={narrow}
      data-pane={pane}
    >
      {/* 사이드바 */}
      <aside
        className={cn(
          "flex w-56 shrink-0 flex-col border-r bg-muted/30",
          narrow && "w-full border-r-0",
          narrow && pane !== "folders" && "hidden",
        )}
        aria-label="메일함"
      >
        <div className="flex gap-1 p-2">
          <Button className="flex-1" onClick={() => void openCompose("new")}>
            <MailPlusIcon /> 새 메일
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label="동기화"
            disabled={syncing}
            onClick={() => void sync()}
          >
            <RefreshCwIcon className={syncing ? "animate-spin" : ""} />
          </Button>
        </div>
        <nav className="min-h-0 flex-1 overflow-auto px-1 pb-2 text-sm">
          <SideItem
            active={view.type === "unified"}
            icon={<InboxIcon className="size-4" />}
            label="통합 받은편지함"
            count={unifiedUnread}
            onClick={() => chooseView({ type: "unified" })}
          />
          {data?.accounts.map((a) => (
            <AccountTree
              key={a.id}
              account={a}
              view={view}
              policies={aiPolicies.items}
              onSelectAccount={() => chooseView({ type: "account", accountId: a.id })}
              onSelectFolder={(f) => chooseView({ type: "folder", folderId: f.id })}
            />
          ))}
          {data !== undefined && data.accounts.length === 0 && (
            <p className="px-3 py-4 text-xs text-muted-foreground">
              메일 계정이 없습니다. 연결된 계정 앱에서 Gmail/Outlook(메일 기능) 또는 IMAP 계정을
              추가하세요.
              <Button
                size="xs"
                variant="link"
                className="px-0"
                onClick={() => host.openApp("accounts")}
              >
                연결된 계정 열기
              </Button>
            </p>
          )}
        </nav>
        <div className="border-t p-2">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start"
            onClick={() => setManageIds(true)}
          >
            <UserCogIcon /> 보내는 주소 관리
          </Button>
        </div>
      </aside>

      {/* 목록 */}
      <section
        className={cn(
          "flex w-[22rem] shrink-0 flex-col border-r",
          narrow && "w-full border-r-0",
          narrow && pane !== "list" && "hidden",
        )}
        aria-label="메일 목록"
      >
        <div className="flex items-center gap-2 border-b p-2">
          {narrow && (
            <Button
              size="icon"
              variant="ghost"
              aria-label="메일함"
              data-testid="mail-folders-button"
              onClick={() => setShowFolders(true)}
            >
              <FolderIcon />
            </Button>
          )}
          <div className="relative flex-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
              aria-label="메일 검색"
              placeholder="제목, 보낸 사람, 내용"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-8 w-full rounded-md border bg-transparent pr-2 pl-8 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            />
          </div>
          <Button
            size="sm"
            variant={unreadOnly ? "secondary" : "ghost"}
            aria-pressed={unreadOnly}
            onClick={() => setUnreadOnly((v) => !v)}
          >
            안 읽음
          </Button>
          {narrow && (
            <Button size="icon" aria-label="새 메일" onClick={() => void openCompose("new")}>
              <MailPlusIcon />
            </Button>
          )}
        </div>
        <MessageList
          items={items}
          selected={selected}
          showAccount={view.type === "unified"}
          accounts={data?.accounts ?? []}
          loading={list.isPending}
          hasMore={list.hasNextPage}
          loadMore={() => {
            if (!list.isFetchingNextPage) void list.fetchNextPage();
          }}
          onSelect={select}
        />
      </section>

      {/* 읽기/작성 */}
      <main className={cn("min-w-0 flex-1", narrow && pane !== "detail" && "hidden")}>
        {draft !== null ? (
          <Composer
            key={draft.id}
            draft={draft}
            identities={identities.data?.items ?? []}
            onClose={() => setDraft(null)}
            onSent={() => {
              setDraft(null);
              refresh();
            }}
          />
        ) : selected !== null ? (
          <MessageView
            id={selected}
            folders={accountFolders}
            inTrash={currentFolder?.specialUse === "trash"}
            onCompose={(mode, id) => void openCompose(mode, id)}
            onOpenDraft={setDraft}
            onAction={doAction}
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
            <InboxIcon className="size-10 opacity-40" />
            메일을 고르세요
          </div>
        )}
      </main>
      <IdentitiesDialog open={manageIds} onOpenChange={setManageIds} />
    </div>
  );
}

function SideItem({
  active,
  icon,
  label,
  count,
  onClick,
  indent = false,
  testId,
}: {
  active: boolean;
  icon: ReactNode;
  label: string;
  count?: number | undefined;
  onClick: () => void;
  indent?: boolean;
  testId?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent",
        indent && "pl-6",
        active && "bg-accent font-medium text-accent-foreground",
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined && count > 0 && (
        <span className="text-xs font-semibold text-primary">{count}</span>
      )}
    </button>
  );
}

function AccountTree({
  account,
  view,
  policies,
  onSelectAccount,
  onSelectFolder,
}: {
  account: MailAccount;
  view: View;
  policies: AiPolicyItem[];
  onSelectAccount: () => void;
  onSelectFolder: (f: Folder) => void;
}) {
  const host = useHost();
  const error = account.status !== "ok" || account.folders.some((f) => f.lastError !== null);
  return (
    <div
      className="mt-3"
      data-testid="mail-account"
      data-account={account.identity ?? account.label}
    >
      <button
        type="button"
        onClick={onSelectAccount}
        className={cn(
          "flex w-full items-center gap-1 px-2 py-1 text-left text-xs font-semibold tracking-wide text-muted-foreground uppercase hover:text-foreground",
          view.type === "account" && view.accountId === account.id && "text-foreground",
        )}
        title={account.lastError ?? undefined}
      >
        <span className="min-w-0 flex-1 truncate normal-case">
          {account.identity ?? account.label}
        </span>
        {error && (
          <AlertTriangleIcon className="size-3.5 text-destructive" aria-label="동기화 오류" />
        )}
        {account.status === "reauth" && <Badge variant="destructive">재연결</Badge>}
      </button>
      {account.folders.map((f) => {
        const policy = mailFolderPolicy(policies, f.accountId, f.path, f.delimiter);
        return (
          <ContextMenu key={f.id}>
            <ContextMenuTrigger asChild>
              <div className="relative">
                <SideItem
                  testId="mail-folder"
                  indent
                  active={view.type === "folder" && view.folderId === f.id}
                  icon={FOLDER_ICON[f.specialUse ?? ""] ?? <FolderIcon className="size-4" />}
                  label={folderLabel(f)}
                  count={f.specialUse === "sent" || f.specialUse === "trash" ? undefined : f.unread}
                  onClick={() => onSelectFolder(f)}
                />
                {policy !== undefined && (
                  <AiBlockedIcon className="pointer-events-none absolute top-2 left-1.5 size-3 text-muted-foreground" />
                )}
              </div>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuCheckboxItem
                checked={policy !== undefined}
                onSelect={() =>
                  void toggleAiPolicy(
                    host,
                    { kind: "mail_folder", accountId: f.accountId, target: f.path },
                    policy,
                  )
                }
                data-testid="mail-folder-ai-toggle"
              >
                AI 처리 금지 (하위 폴더 포함)
              </ContextMenuCheckboxItem>
            </ContextMenuContent>
          </ContextMenu>
        );
      })}
    </div>
  );
}

const ROW_HEIGHT = 76;

function MessageList({
  items,
  selected,
  showAccount,
  accounts,
  loading,
  hasMore,
  loadMore,
  onSelect,
}: {
  items: MessageSummary[];
  selected: string | null;
  showAccount: boolean;
  accounts: MailAccount[];
  loading: boolean;
  hasMore: boolean;
  loadMore: () => void;
  onSelect: (m: MessageSummary) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  // React Compiler가 이 컴포넌트를 메모이제이션하지 않게 된다 (files 목록과 같은 처리)
  // oxlint-disable-next-line react/incompatible-library
  const v = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
  });
  const virtualItems = v.getVirtualItems();
  const lastIndex = virtualItems.at(-1)?.index ?? -1;
  useEffect(() => {
    if (hasMore && lastIndex >= items.length - 10) loadMore();
  }, [lastIndex, items.length, hasMore, loadMore]);
  const label = (id: string) => {
    const a = accounts.find((x) => x.id === id);
    return a?.identity ?? a?.label ?? "";
  };

  if (loading)
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  if (items.length === 0)
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
        메일이 없습니다
      </div>
    );
  return (
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto" role="listbox" aria-label="메일">
      <div style={{ height: v.getTotalSize(), position: "relative" }}>
        {virtualItems.map((row) => {
          const m = items[row.index];
          if (m === undefined) return null;
          return (
            <div
              key={m.id}
              role="option"
              aria-selected={m.id === selected}
              data-testid="mail-row"
              data-unread={!m.seen}
              tabIndex={0}
              onClick={() => onSelect(m)}
              onKeyDown={(e) => {
                if (e.key === "Enter") onSelect(m);
              }}
              className={cn(
                "absolute inset-x-0 cursor-pointer border-b px-3 py-2 text-sm hover:bg-accent/60",
                m.id === selected && "bg-accent",
              )}
              style={{ height: ROW_HEIGHT, transform: `translateY(${row.start}px)` }}
            >
              <div className="flex items-center gap-2">
                {!m.seen && (
                  <span className="size-2 shrink-0 rounded-full bg-primary" aria-label="안 읽음" />
                )}
                <span className={cn("min-w-0 flex-1 truncate", !m.seen && "font-semibold")}>
                  {senderName(m.from)}
                </span>
                {m.hasAttachments && (
                  <PaperclipIcon className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                {m.flagged && (
                  <StarIcon className="size-3.5 shrink-0 fill-amber-400 text-amber-500" />
                )}
                <span className="shrink-0 text-xs text-muted-foreground">{shortDate(m.date)}</span>
              </div>
              <div className={cn("truncate", !m.seen && "font-semibold")}>
                {m.subject || "(제목 없음)"}
              </div>
              <div className="flex gap-2 text-xs text-muted-foreground">
                {showAccount && (
                  <span className="shrink-0 rounded bg-secondary px-1">{label(m.accountId)}</span>
                )}
                <span className="truncate">{m.snippet ?? ""}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
