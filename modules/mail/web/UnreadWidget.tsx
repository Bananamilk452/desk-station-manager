import type { WidgetProps } from "@desk/module-sdk/web";
import { useQuery } from "@tanstack/react-query";
import { mailApi, senderName } from "./api.ts";

// 대시보드 위젯 "안 읽은 메일" (T12.19). "내용 가리기"면 개수만 보여 준다

export default function UnreadWidget({ visible, refreshMs, hidden, openLink }: WidgetProps) {
  const accounts = useQuery({
    queryKey: ["mail", "widget", "accounts"],
    queryFn: () => mailApi.accounts(),
    refetchInterval: visible ? refreshMs : false,
  });
  const list = useQuery({
    queryKey: ["mail", "widget", "unread"],
    queryFn: () => mailApi.messages({ unread: true }, null),
    refetchInterval: visible ? refreshMs : false,
  });
  const inboxUnread = (accounts.data?.accounts ?? [])
    .flatMap((a) => a.folders)
    .filter((f) => f.specialUse === "inbox")
    .reduce((n, f) => n + f.unread, 0);
  const items = list.data?.items ?? [];
  if (accounts.isError)
    return <p className="text-sm text-destructive">메일을 불러오지 못했습니다</p>;
  return (
    <div className="flex h-full flex-col gap-1 text-sm">
      <p className="flex items-baseline gap-1.5">
        <span className="text-2xl font-semibold tabular-nums" data-testid="mail-unread-count">
          {inboxUnread}
        </span>
        <span className="text-xs text-muted-foreground">받은편지함 안 읽음</span>
      </p>
      {!hidden && (
        <ul className="flex flex-col gap-0.5 overflow-hidden">
          {items.slice(0, 8).map((m) => (
            <li key={m.id}>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-accent"
                onClick={() => openLink(`/app/mail?message=${m.id}`)}
              >
                <span className="w-24 shrink-0 truncate text-xs font-medium">
                  {senderName(
                    m.from.map((a) => ({ name: a.name ?? "", address: a.address ?? "" })),
                  )}
                </span>
                <span className="truncate text-xs">{m.subject || "(제목 없음)"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
