import { calendarInfoSchema } from "@desk/module-calendar/shared/types";
import { describeRrule, parseQuickAdd } from "@desk/module-tasks/shared/quick-add";
import { projectSchema } from "@desk/module-tasks/shared/types";
import { quickAddInput } from "@desk/module-tasks/web/QuickAdd";
import { apiRequest, ApiRequestError } from "@desk/module-sdk/web";
import { searchSourceInfoSchema, splitMarks, type SearchItem } from "@desk/search";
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
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@desk/ui/components/dialog";
import { Spinner } from "@desk/ui/components/spinner";
import { cn } from "@desk/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { CornerDownLeftIcon, SearchIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { modulesQuery } from "../../api/queries.ts";
import { useThemeStore, resolveTheme } from "../../lib/theme.ts";
import { webModuleMap } from "../../modules/registry.ts";
import { openApp } from "../host.ts";
import { parseAppLink } from "../links.ts";
import { calculate, type CalcResult } from "./calc.ts";
import { boostMap, loadUsage, recordUsage, type UsageEntry } from "./frecency.ts";
import { buildInstantItems, matchInstant, type InstantItem } from "./instant.ts";
import { parseNaturalEvent, type ParsedEvent } from "@desk/shared/nl-date";
import { MODE_HINTS, parseInput } from "./prefix.ts";
import { useSpotlightStore } from "./store.ts";
import { useSearchStream, type SourceResult } from "./stream.ts";

// 스포트라이트 (SPEC 7.8, T5.13~T5.22). 즉시 층(앱/설정/액션)은 브라우저에서, 서버 층은 SSE로 소스별로 받는다.

type Preview =
  | { type: "search"; source: string; sourceName: string; item: SearchItem }
  | { type: "instant"; item: InstantItem }
  | { type: "event"; parsed: ParsedEvent }
  | { type: "calc"; expr: string; result: CalcResult | null }
  | { type: "info"; title: string; body: string };

interface Row {
  key: string;
  group: string;
  icon: string;
  title: string;
  subtitle?: string;
  preview: Preview;
  disabled?: boolean;
  activate: () => void | Promise<void>;
  usage?: Omit<UsageEntry, "count" | "last">;
}

interface Confirm {
  title: string;
  body: string;
  action: string;
  run: () => void | Promise<void>;
}

const SOURCE_ICONS: Record<string, string> = {
  files: "📁",
  notes: "📝",
  mail: "✉️",
  calendar: "📅",
  contacts: "👤",
  tasks: "✅",
};

const sourcesQuery = {
  queryKey: ["search", "sources"],
  queryFn: async () =>
    (
      await apiRequest("/api/search/sources", {
        schema: z.object({ items: z.array(searchSourceInfoSchema) }),
      })
    ).items,
  staleTime: 60_000,
};

function Marked({ text, className }: { text: string; className?: string }) {
  return (
    <span className={className}>
      {splitMarks(text).map((p, i) =>
        p.mark ? (
          <mark key={i} className="rounded-sm bg-primary/25 px-0.5 text-foreground">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </span>
  );
}

/** `> 할 일 …`, `> todo …` (T10.8) */
const QUICK_TASK = /^(?:할\s?일|todo|task)\s+(.+)$/i;

function quickTaskLabel(p: ReturnType<typeof parseQuickAdd>): string {
  const parts: string[] = [];
  if (p.dueDate !== null) parts.push(p.dueTime === null ? p.dueDate : `${p.dueDate} ${p.dueTime}`);
  if (p.rrule !== null) parts.push(describeRrule(p.rrule));
  if (p.priority !== null) parts.push(`!${p.priority}`);
  if (p.projectName !== null) parts.push(`+${p.projectName}`);
  parts.push(...p.tags.map((x) => `#${x}`));
  return parts.join(" · ");
}

function errorText(err: unknown): string {
  if (err instanceof ApiRequestError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

function fmt(s: string, withTime: boolean): string {
  const d = new Date(withTime ? s : `${s}T00:00`);
  return d.toLocaleString("ko-KR", {
    month: "long",
    day: "numeric",
    weekday: "short",
    ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
  });
}

function eventLabel(e: Pick<ParsedEvent, "allDay" | "start" | "end">): string {
  return e.allDay ? `${fmt(e.start, false)} 종일` : `${fmt(e.start, true)} ~ ${e.end.slice(11)}`;
}

async function createEvent(e: ParsedEvent): Promise<void> {
  const cals = await apiRequest("/api/modules/calendar/calendars", {
    schema: z.object({ items: z.array(calendarInfoSchema) }),
  });
  const cal = cals.items.find((c) => c.isDefault) ?? cals.items.find((c) => !c.readOnly);
  if (cal === undefined) throw new Error("일정을 저장할 캘린더가 없습니다");
  await apiRequest("/api/modules/calendar/events", {
    method: "POST",
    body: {
      calendarId: cal.id,
      title: e.title,
      allDay: e.allDay,
      start: e.start,
      end: e.end,
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
  });
  const date = e.start.slice(0, 10);
  toast.success("일정을 추가했습니다", {
    description: `${e.title} · ${eventLabel(e)} · ${cal.name}`,
    action: { label: "열기", onClick: () => openApp("calendar", { date }) },
  });
}

export function Spotlight({ onLogout }: { onLogout: () => void }) {
  const { open, initialQuery, hide } = useSpotlightStore();
  const [raw, setRaw] = useState("");
  const [selected, setSelected] = useState(0);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [calc, setCalc] = useState<{ expr: string; result: CalcResult | null }>({
    expr: "",
    result: null,
  });
  const [usage, setUsage] = useState<UsageEntry[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const modules = useQuery(modulesQuery);
  const sources = useQuery({ ...sourcesQuery, enabled: open });

  // 열 때마다 초기화
  const [lastOpen, setLastOpen] = useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setRaw(initialQuery);
      setSelected(0);
      setUsage(loadUsage());
    }
  }

  const input = parseInput(raw);
  const stream = useSearchStream(input.text, {
    enabled: open && (input.mode === "all" || input.mode === "contact"),
    ...(input.mode === "contact" ? { sources: ["contacts"], limit: 10 } : {}),
  });

  useEffect(() => {
    if (input.mode !== "calc") return undefined;
    let cancelled = false;
    const expr = input.text;
    void calculate(expr).then((result) => {
      if (!cancelled) setCalc({ expr, result });
    });
    return () => {
      cancelled = true;
    };
  }, [input.mode, input.text]);

  const instantItems = useMemo(
    () => buildInstantItems(modules.data ?? [], (id) => webModuleMap.get(id)?.entry !== undefined),
    [modules.data],
  );
  const boost = useMemo(() => boostMap(usage), [usage]);
  const sourceName = (id: string) => sources.data?.find((s) => s.id === id)?.name ?? id;

  const close = () => hide();

  const runInstant = async (item: InstantItem) => {
    const r = item.run;
    if (r.type === "open-app") openApp(r.appId, r.params ?? {});
    else if (r.type === "builtin") {
      if (r.id === "toggle-theme") {
        const dark = resolveTheme(useThemeStore.getState().preference) === "dark";
        useThemeStore.getState().setPreference(dark ? "light" : "dark");
      } else onLogout();
    } else {
      const send = async () => {
        await apiRequest(r.path, { method: "POST", body: {} });
        toast.success(`${item.title}: 완료`);
      };
      if (r.confirm !== undefined) {
        setConfirm({ title: item.title, body: r.confirm, action: "실행", run: send });
        return;
      }
      await send();
    }
  };

  const instantRow = (item: InstantItem, group: string): Row => ({
    key: item.key,
    group,
    icon: item.icon,
    title: item.title,
    ...(item.subtitle === undefined ? {} : { subtitle: item.subtitle }),
    preview: { type: "instant", item },
    activate: () => runInstant(item),
    usage: {
      key: item.key,
      title: item.title,
      icon: item.icon,
      ...(item.run.type === "open-app"
        ? {
            uri: `/app/${item.run.appId}${
              item.run.params === undefined
                ? ""
                : `?${new URLSearchParams(item.run.params).toString()}`
            }`,
          }
        : {}),
    },
  });

  const searchRows = (results: SourceResult[]): Row[] => {
    const order = sources.data?.map((s) => s.id) ?? [];
    return results
      .filter((r) => r.items.length > 0)
      .toSorted((a, b) => order.indexOf(a.source) - order.indexOf(b.source))
      .flatMap((r) =>
        r.items
          .map((item) => ({
            item,
            score: (item.score ?? 0.5) + (boost.get(`search:${item.id}`) ?? 0),
          }))
          .toSorted((a, b) => b.score - a.score)
          .map(({ item }): Row => {
            const plain = splitMarks(item.title)
              .map((p) => p.text)
              .join("");
            return {
              key: `search:${item.id}`,
              group: sourceName(r.source),
              icon: SOURCE_ICONS[r.source] ?? "🔎",
              title: item.title,
              ...(item.snippet === undefined || item.snippet === ""
                ? {}
                : { subtitle: item.snippet }),
              preview: { type: "search", source: r.source, sourceName: sourceName(r.source), item },
              activate: () => {
                const target = parseAppLink(item.uri);
                if (target !== null) openApp(target.appId, target.params);
              },
              usage: {
                key: `search:${item.id}`,
                title: plain,
                uri: item.uri,
                icon: SOURCE_ICONS[r.source] ?? "🔎",
              },
            };
          }),
      );
  };

  const rows: Row[] = (() => {
    const t = input.text;
    switch (input.mode) {
      case "action": {
        const actions = instantItems.filter((i) => i.kind === "action");
        const list = t === "" ? actions.map((item) => ({ item })) : matchInstant(actions, t, boost);
        const actionRows = list.map(({ item }) => instantRow(item, "액션"));
        // T10.8: `> 할 일 내일 3시 보고서 #업무` → 할 일 빠른 추가
        const qa = QUICK_TASK.exec(t);
        if (qa !== null && webModuleMap.has("tasks")) {
          const parsed = parseQuickAdd(qa[1] ?? "");
          actionRows.unshift({
            key: "quick-task",
            group: "할 일",
            icon: "✅",
            title: `할 일 추가: ${parsed.title || "(제목 없음)"}`,
            subtitle: quickTaskLabel(parsed),
            disabled: parsed.title === "",
            preview: {
              type: "info",
              title: "할 일 빠른 추가",
              body: `${parsed.title}\n${quickTaskLabel(parsed) || "마감 없음"}\n\n"내일 오후 3시", "#태그", "+프로젝트", "!높음", "매주"를 쓸 수 있습니다.`,
            },
            activate: async () => {
              const projects = await apiRequest("/api/modules/tasks/projects", {
                schema: z.object({ items: z.array(projectSchema) }),
              });
              const body = await quickAddInput(parsed, projects.items);
              const created = await apiRequest("/api/modules/tasks/tasks", {
                method: "POST",
                body,
                schema: z.object({ id: z.string(), title: z.string() }),
              });
              toast.success("할 일을 추가했습니다", {
                description: `${created.title}${quickTaskLabel(parsed) === "" ? "" : ` · ${quickTaskLabel(parsed)}`}`,
                action: { label: "열기", onClick: () => openApp("tasks", { task: created.id }) },
              });
            },
          });
        }
        return actionRows;
      }
      case "calc":
        return [
          {
            key: "calc",
            group: "계산",
            icon: "🧮",
            title:
              t === ""
                ? "식을 입력하세요 (예: =1200*1.1, =sqrt(2), =3 km to mi)"
                : calc.expr === t && calc.result?.ok === true
                  ? `= ${calc.result.value}`
                  : calc.expr === t && calc.result?.ok === false
                    ? calc.result.error
                    : "계산 중…",
            ...(t === "" ? {} : { subtitle: t }),
            disabled: !(calc.expr === t && calc.result?.ok === true),
            preview: { type: "calc", expr: t, result: calc.expr === t ? calc.result : null },
            activate: async () => {
              if (calc.result?.ok !== true) return;
              await navigator.clipboard.writeText(calc.result.value).catch(() => undefined);
              toast.success("결과를 복사했습니다", { description: calc.result.value });
            },
          },
        ];
      case "contact":
        if (t === "")
          return [
            {
              key: "contact-hint",
              group: "연락처",
              icon: "👤",
              title: "이름, 이메일, 전화번호로 찾습니다",
              disabled: true,
              preview: { type: "info", title: "@ 연락처", body: "예: @김민준, @010-1234" },
              activate: () => undefined,
            },
          ];
        return searchRows(stream.results);
      case "agent": {
        const has = webModuleMap.has("agent");
        return [
          {
            key: "agent",
            group: "에이전트",
            icon: "🤖",
            title: t === "" ? "질문을 입력하세요" : `에이전트에게 묻기: ${t}`,
            disabled: !has || t === "",
            preview: {
              type: "info",
              title: "? 에이전트 질문",
              body: has
                ? "에이전트 앱에서 이 질문으로 대화를 바로 시작합니다. /스킬이름 으로 스킬을 지정할 수 있습니다."
                : "에이전트 모듈이 설치되어 있지 않습니다.",
            },
            // qid: 같은 질문을 다시 보내도 새 대화로, 창 배치 복원 때는 다시 시작하지 않게
            activate: () => openApp("agent", { q: t, qid: String(Date.now()) }),
          },
        ];
      }
      case "terminal": {
        const has = webModuleMap.has("terminal");
        return [
          {
            key: "terminal",
            group: "터미널",
            icon: "⌨️",
            title: t === "" ? "실행할 명령을 입력하세요" : `터미널에서 실행: ${t}`,
            disabled: t === "",
            preview: {
              type: "info",
              title: "! 터미널 한 줄",
              body: has
                ? "실행 전에 한 번 더 확인합니다. 터미널 창이 열리고 본인 확인 뒤 실행됩니다."
                : "터미널 모듈이 설치되어 있지 않습니다.",
            },
            activate: () =>
              setConfirm({
                title: "터미널 명령 실행",
                body: `다음 명령을 터미널에서 실행합니다:\n\n${t}`,
                action: "실행",
                run: () => {
                  // rid: 같은 요청은 한 번만 실행 (창 배치 복원 때 다시 실행하지 않게)
                  if (has) openApp("terminal", { run: t, rid: String(Date.now()) });
                  else toast.warning("터미널 모듈이 설치되어 있지 않습니다");
                },
              }),
          },
        ];
      }
      case "all": {
        if (t === "") {
          const recent = usage.slice(0, 6).flatMap((u): Row[] => {
            const item = instantItems.find((i) => i.key === u.key);
            if (item !== undefined) return [instantRow(item, "최근")];
            if (u.uri === undefined) return [];
            const uri = u.uri;
            return [
              {
                key: u.key,
                group: "최근",
                icon: u.icon ?? "🔎",
                title: u.title,
                preview: { type: "info", title: u.title, body: `최근에 ${u.count}번 열었습니다.` },
                activate: () => {
                  const target = parseAppLink(uri);
                  if (target !== null) openApp(target.appId, target.params);
                },
                usage: {
                  key: u.key,
                  title: u.title,
                  uri,
                  ...(u.icon === undefined ? {} : { icon: u.icon }),
                },
              },
            ];
          });
          const apps = instantItems.filter((i) => i.kind === "app").map((i) => instantRow(i, "앱"));
          return [...recent, ...apps];
        }
        const out: Row[] = [];
        const ev = webModuleMap.has("calendar") ? parseNaturalEvent(t) : null;
        if (ev !== null)
          out.push({
            key: "nl-event",
            group: "일정 추가",
            icon: "🗓️",
            title: `일정 추가: ${ev.title}`,
            subtitle: eventLabel(ev),
            preview: { type: "event", parsed: ev },
            activate: () => createEvent(ev),
          });
        out.push(
          ...matchInstant(instantItems, t, boost)
            .slice(0, 6)
            .map(({ item }) => instantRow(item, "앱·설정·액션")),
        );
        out.push(...searchRows(stream.results));
        return out;
      }
      default:
        return [];
    }
  })();
  // 그룹이 바뀌는 행에 머리글을 단다
  const headers = rows.map((row, i) =>
    i === 0 || rows[i - 1]?.group !== row.group ? row.group : null,
  );

  const current = rows[Math.min(selected, rows.length - 1)];
  const searching =
    (input.mode === "all" || input.mode === "contact") && input.text !== "" && !stream.finished;

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${Math.min(selected, rows.length - 1)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selected, rows.length]);

  const activate = async (row: Row | undefined) => {
    if (row === undefined || row.disabled === true) return;
    if (row.usage !== undefined) recordUsage(row.usage);
    const keepOpen = row.key === "terminal" || row.key === "calc";
    try {
      await row.activate();
      if (!keepOpen) close();
    } catch (err) {
      toast.error("실행하지 못했습니다", { description: errorText(err) });
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelected((s) => Math.min(rows.length - 1, s + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelected((s) => Math.max(0, s - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      void activate(current);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(o) => !o && close()}>
        <DialogContent
          showCloseButton={false}
          aria-describedby="spotlight-desc"
          data-testid="spotlight"
          // 뒤의 앱(메일 작성기 등)이 코드로 포커스를 가져가도 닫지 않는다. 바깥 클릭/Esc로만 닫는다
          onFocusOutside={(e) => e.preventDefault()}
          // 폰에서는 화면 위쪽을 다 쓰는 패널 (키보드 위 보이는 높이까지, T13.5)
          className="top-[12%] flex h-[min(560px,76vh)] max-w-[calc(100%-2rem)] translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl max-sm:top-0 max-sm:bottom-auto max-sm:h-(--vvh,100dvh) max-sm:max-h-none max-sm:rounded-none max-sm:pt-[env(safe-area-inset-top)] max-sm:pb-0"
        >
          <DialogTitle className="sr-only">스포트라이트</DialogTitle>
          <DialogDescription id="spotlight-desc" className="sr-only">
            앱, 설정, 파일, 메모, 메일, 일정, 연락처를 찾습니다
          </DialogDescription>
          <div className="flex items-center gap-2 border-b px-4">
            <SearchIcon className="size-5 shrink-0 text-muted-foreground" />
            <input
              autoFocus
              value={raw}
              onChange={(e) => {
                setRaw(e.target.value);
                setSelected(0);
              }}
              onKeyDown={onKeyDown}
              placeholder="검색하거나 > 액션, = 계산, @ 연락처, ? 질문, ! 명령"
              aria-label="스포트라이트 검색"
              className="h-14 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
            />
            {searching && <Spinner className="size-4 text-muted-foreground" />}
            {input.mode !== "all" && (
              <Badge variant="secondary" data-testid="spotlight-mode">
                {MODE_HINTS.find((h) => h.mode === input.mode)?.label}
              </Badge>
            )}
          </div>
          <div className="flex min-h-0 flex-1">
            <div
              ref={listRef}
              role="listbox"
              aria-label="결과"
              className="min-w-0 flex-1 overflow-y-auto p-2"
              data-testid="spotlight-results"
            >
              {rows.length === 0 && !searching && (
                <p className="px-3 py-8 text-center text-sm text-muted-foreground">
                  결과가 없습니다
                </p>
              )}
              {rows.map((row, i) => {
                const header = headers[i] ?? null;
                return (
                  <div key={`${row.group}:${row.key}`}>
                    {header !== null && (
                      <div className="px-3 pt-2 pb-1 text-xs font-medium text-muted-foreground">
                        {header}
                      </div>
                    )}
                    <button
                      type="button"
                      role="option"
                      aria-selected={i === selected}
                      aria-disabled={row.disabled === true}
                      data-index={i}
                      data-testid="spotlight-item"
                      data-source={
                        row.preview.type === "search" ? row.preview.source : row.preview.type
                      }
                      onMouseMove={() => i !== selected && setSelected(i)}
                      onClick={() => void activate(row)}
                      className={cn(
                        "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left",
                        i === selected ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
                        row.disabled === true && "opacity-60",
                      )}
                    >
                      <span className="w-6 shrink-0 text-center text-lg leading-none">
                        {row.icon}
                      </span>
                      <span className="min-w-0 flex-1">
                        <Marked text={row.title} className="block truncate text-sm" />
                        {row.subtitle !== undefined && (
                          <Marked
                            text={row.subtitle}
                            className="block truncate text-xs text-muted-foreground"
                          />
                        )}
                      </span>
                      {i === selected && row.disabled !== true && (
                        <CornerDownLeftIcon className="size-4 shrink-0 text-muted-foreground" />
                      )}
                    </button>
                  </div>
                );
              })}
              {input.mode === "all" && input.text === "" && (
                <div className="mt-2 flex flex-wrap gap-1.5 border-t px-3 pt-3">
                  {MODE_HINTS.map((h) => (
                    <button
                      key={h.prefix}
                      type="button"
                      onClick={() => setRaw(h.prefix)}
                      className="rounded-md border px-2 py-1 text-xs text-muted-foreground hover:bg-accent"
                    >
                      <kbd className="font-mono font-semibold text-foreground">{h.prefix}</kbd>{" "}
                      {h.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <aside
              className="hidden w-72 shrink-0 overflow-y-auto border-l bg-muted/30 p-4 text-sm md:block"
              data-testid="spotlight-preview"
              aria-label="미리보기"
            >
              {current === undefined ? (
                <p className="text-muted-foreground">미리보기</p>
              ) : (
                <PreviewPanel preview={current.preview} />
              )}
            </aside>
          </div>
          <div className="flex items-center justify-between border-t px-4 py-2 text-xs text-muted-foreground">
            <span>↑↓ 이동 · Enter 열기 · Esc 닫기</span>
            <span>
              {stream.results
                .filter((r) => r.done)
                .map((r) => `${sourceName(r.source)} ${r.tookMs ?? 0}ms`)
                .join(" · ")}
            </span>
          </div>
        </DialogContent>
      </Dialog>
      <AlertDialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.title}</AlertDialogTitle>
            <AlertDialogDescription className="whitespace-pre-wrap">
              {confirm?.body}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const c = confirm;
                setConfirm(null);
                if (c === null) return;
                void Promise.resolve(c.run())
                  .then(() => close())
                  .catch((err: unknown) =>
                    toast.error("실행하지 못했습니다", { description: errorText(err) }),
                  );
              }}
            >
              {confirm?.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4.5rem_1fr] gap-2 py-0.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

function fmtDate(v: unknown): string | null {
  const s = str(v);
  if (s === null) return null;
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00` : s);
  return Number.isNaN(d.getTime())
    ? s
    : d.toLocaleString("ko-KR", {
        dateStyle: "medium",
        ...(s.length > 10 ? { timeStyle: "short" } : {}),
      });
}

function SearchMeta({ source, meta }: { source: string; meta: Record<string, unknown> }) {
  const from = meta["from"];
  const fromText =
    typeof from === "object" && from !== null && "address" in from
      ? `${"name" in from && typeof from.name === "string" && from.name !== "" ? `${from.name} ` : ""}<${String(from.address)}>`
      : null;
  const fields: Array<[string, string | null]> =
    source === "mail"
      ? [
          ["보낸 사람", fromText],
          ["날짜", fmtDate(meta["date"])],
          ["폴더", str(meta["folder"])],
        ]
      : source === "calendar"
        ? [
            ["시작", fmtDate(meta["start"])],
            ["끝", fmtDate(meta["end"])],
            ["장소", str(meta["location"])],
            ["캘린더", str(meta["calendar"])],
          ]
        : source === "contacts"
          ? [
              ["이메일", str(meta["email"])],
              ["전화", str(meta["phone"])],
              ["회사", str(meta["org"])],
            ]
          : source === "notes"
            ? [
                ["경로", str(meta["path"])],
                [
                  "태그",
                  Array.isArray(meta["tags"]) ? meta["tags"].map(String).join(", ") || null : null,
                ],
              ]
            : [
                ["경로", str(meta["path"])],
                [
                  "크기",
                  typeof meta["size"] === "number" ? `${Math.ceil(meta["size"] / 1024)} KB` : null,
                ],
              ];
  return (
    <dl className="mt-3 text-xs">
      {fields
        .filter((f): f is [string, string] => f[1] !== null)
        .map(([k, v]) => (
          <Field key={k} label={k}>
            {v}
          </Field>
        ))}
    </dl>
  );
}

function PreviewPanel({ preview }: { preview: Preview }) {
  switch (preview.type) {
    case "search":
      return (
        <div>
          <Badge variant="outline">{preview.sourceName}</Badge>
          <Marked text={preview.item.title} className="mt-2 block font-medium" />
          {preview.item.snippet !== undefined && preview.item.snippet !== "" && (
            <Marked
              text={preview.item.snippet}
              className="mt-2 block text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground"
            />
          )}
          <SearchMeta source={preview.source} meta={preview.item.meta ?? {}} />
          <p className="mt-4 text-xs text-muted-foreground">Enter로 앱에서 엽니다</p>
        </div>
      );
    case "instant":
      return (
        <div>
          <Badge variant="outline">
            {preview.item.kind === "app" ? "앱" : preview.item.kind === "setting" ? "설정" : "액션"}
          </Badge>
          <p className="mt-2 font-medium">
            {preview.item.icon} {preview.item.title}
          </p>
          {preview.item.subtitle !== undefined && (
            <p className="mt-1 text-xs text-muted-foreground">{preview.item.subtitle}</p>
          )}
          {preview.item.run.type === "http" && preview.item.run.confirm !== undefined && (
            <p className="mt-3 text-xs text-amber-600">실행 전에 확인합니다</p>
          )}
        </div>
      );
    case "event":
      return (
        <div data-testid="spotlight-event-preview">
          <Badge variant="outline">일정 추가</Badge>
          <p className="mt-2 font-medium">{preview.parsed.title}</p>
          <dl className="mt-3 text-xs">
            <Field label="언제">{eventLabel(preview.parsed)}</Field>
            <Field label="알아본 말">{preview.parsed.matched.join(", ")}</Field>
          </dl>
          <p className="mt-4 text-xs text-muted-foreground">Enter로 기본 캘린더에 추가합니다</p>
        </div>
      );
    case "calc":
      return (
        <div>
          <Badge variant="outline">계산</Badge>
          <p className="mt-2 font-mono text-xs text-muted-foreground">{preview.expr || "…"}</p>
          {preview.result?.ok === true && (
            <p
              className="mt-2 font-mono text-2xl font-semibold break-all"
              data-testid="calc-result"
            >
              {preview.result.value}
            </p>
          )}
          {preview.result?.ok === false && preview.expr !== "" && (
            <p className="mt-2 text-xs text-destructive">{preview.result.error}</p>
          )}
          <p className="mt-4 text-xs text-muted-foreground">Enter로 결과를 복사합니다</p>
        </div>
      );
    case "info":
      return (
        <div>
          <p className="font-medium">{preview.title}</p>
          <p className="mt-2 text-xs whitespace-pre-wrap text-muted-foreground">{preview.body}</p>
        </div>
      );
    default:
      return null;
  }
}
