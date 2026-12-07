import { apiRequest } from "@desk/module-sdk/web";
import { notificationListSchema, type NotificationItem } from "@desk/shared";
import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@desk/ui/components/popover";
import { ScrollArea } from "@desk/ui/components/scroll-area";
import { Tabs, TabsList, TabsTrigger } from "@desk/ui/components/tabs";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellIcon, CheckCheckIcon, CheckIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

// 알림 센터 (T1.54): 읽음/삭제/필터. 모바일 셸은 같은 패널을 전체 화면으로 띄운다 (T13.6)

const severityDot = {
  info: "bg-chart-2",
  success: "bg-primary",
  warning: "bg-chart-4",
  error: "bg-destructive",
} as const;

function relativeTime(iso: string): string {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return "방금";
  if (diff < 3600) return `${Math.floor(diff / 60)}분 전`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}시간 전`;
  return new Date(iso).toLocaleDateString("ko-KR");
}

const listQuery = (filter: "all" | "unread", category: string) => ({
  queryKey: ["notifications", filter, category],
  queryFn: () =>
    apiRequest(
      `/api/notifications?filter=${filter}${category ? `&category=${encodeURIComponent(category)}` : ""}`,
      { schema: notificationListSchema },
    ),
});

/** 읽지 않은 알림 수 (배지) */
export function useUnreadCount(): number {
  return useQuery(listQuery("all", "")).data?.unreadCount ?? 0;
}

/** 알림 목록 패널 (팝오버와 모바일 전체 화면이 함께 쓴다) */
export function NotificationPanel({
  onOpenLink,
  touch = false,
}: {
  onOpenLink: (link: string) => void;
  /** 큰 터치 영역, 항상 보이는 버튼, 화면 높이에 맞춘 목록 */
  touch?: boolean;
}) {
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const [category, setCategory] = useState<string>("");
  const queryClient = useQueryClient();
  const list = useQuery(listQuery(filter, category));
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["notifications"] });
  const markRead = useMutation({
    mutationFn: (id: string) => apiRequest(`/api/notifications/${id}/read`, { method: "POST" }),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiRequest(`/api/notifications/${id}`, { method: "DELETE" }),
    onSuccess: invalidate,
  });
  const readAll = useMutation({
    mutationFn: () => apiRequest("/api/notifications/read-all", { method: "POST" }),
    onSuccess: invalidate,
  });
  const clearRead = useMutation({
    mutationFn: () => apiRequest("/api/notifications/read", { method: "DELETE" }),
    onSuccess: invalidate,
  });

  const unread = list.data?.unreadCount ?? 0;
  const categories = [...new Set((list.data?.items ?? []).map((n) => n.category))];

  const open = (n: NotificationItem) => {
    if (n.readAt === null) markRead.mutate(n.id);
    if (n.link !== null) onOpenLink(n.link);
  };

  const items = list.data?.items ?? [];
  const body =
    items.length === 0 ? (
      <p className="p-8 text-center text-sm text-muted-foreground">알림이 없습니다</p>
    ) : (
      <ul className="flex flex-col">
        {items.map((n) => (
          <li
            key={n.id}
            className={cn(
              "group flex gap-2 border-b px-3 last:border-0",
              touch ? "py-3.5" : "py-2.5",
              n.readAt === null && "bg-accent/40",
            )}
          >
            <span
              className={cn(
                "mt-1.5 size-2 shrink-0 rounded-full",
                n.readAt === null ? severityDot[n.severity] : "bg-muted",
              )}
            />
            <button
              type="button"
              className="flex min-w-0 flex-1 flex-col text-left"
              onClick={() => open(n)}
            >
              <span className="flex items-center gap-1.5 text-sm font-medium">
                <span className="truncate">{n.title}</span>
                {n.count > 1 && <Badge variant="secondary">{n.count}</Badge>}
              </span>
              {n.body !== null && (
                <span className="line-clamp-2 text-xs text-muted-foreground">{n.body}</span>
              )}
              <span className="mt-0.5 text-[11px] text-muted-foreground">
                {n.category} · {relativeTime(n.updatedAt)}
              </span>
            </button>
            <div
              className={cn(
                "flex gap-1",
                touch
                  ? "items-center"
                  : "flex-col opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100",
              )}
            >
              {n.readAt === null && (
                <Button
                  variant="ghost"
                  size={touch ? "icon" : "icon-xs"}
                  aria-label="읽음 표시"
                  onClick={() => markRead.mutate(n.id)}
                >
                  <CheckIcon />
                </Button>
              )}
              <Button
                variant="ghost"
                size={touch ? "icon" : "icon-xs"}
                aria-label="삭제"
                onClick={() => remove.mutate(n.id)}
              >
                <Trash2Icon />
              </Button>
            </div>
          </li>
        ))}
      </ul>
    );

  return (
    <div className={cn("flex flex-col", touch && "h-full min-h-0")}>
      <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
        <span className="text-sm font-semibold">알림</span>
        <div className="flex gap-1">
          <Button
            variant="ghost"
            size={touch ? "sm" : "xs"}
            onClick={() => readAll.mutate()}
            disabled={unread === 0}
          >
            <CheckCheckIcon /> 모두 읽음
          </Button>
          <Button variant="ghost" size={touch ? "sm" : "xs"} onClick={() => clearRead.mutate()}>
            <Trash2Icon /> 읽은 알림 삭제
          </Button>
        </div>
      </div>
      <div className="flex items-center gap-2 px-3 py-2">
        <Tabs value={filter} onValueChange={(v) => setFilter(v === "unread" ? "unread" : "all")}>
          <TabsList>
            <TabsTrigger value="all">전체</TabsTrigger>
            <TabsTrigger value="unread">읽지 않음</TabsTrigger>
          </TabsList>
        </Tabs>
        <select
          className="h-8 flex-1 rounded-md border bg-background px-2 text-xs"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          aria-label="카테고리 필터"
        >
          <option value="">모든 카테고리</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>
      {touch ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{body}</div>
      ) : (
        <ScrollArea className="h-80">{body}</ScrollArea>
      )}
    </div>
  );
}

export function NotificationCenter({ onOpenLink }: { onOpenLink: (link: string) => void }) {
  const unread = useUnreadCount();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative text-foreground"
          aria-label={`알림 센터 (읽지 않음 ${unread})`}
          data-testid="notification-bell"
        >
          <BellIcon />
          <UnreadBadge count={unread} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" side="top" className="w-96 p-0" aria-label="알림 센터">
        <NotificationPanel onOpenLink={onOpenLink} />
      </PopoverContent>
    </Popover>
  );
}

export function UnreadBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
      {count > 99 ? "99+" : count}
    </span>
  );
}
