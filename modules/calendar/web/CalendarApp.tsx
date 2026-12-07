import type { AppProps } from "@desk/module-sdk/web";
import { useBackStep, useHost, useNarrow, useRefreshHandler } from "@desk/module-sdk/web";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@desk/ui/components/alert-dialog";
import { Button } from "@desk/ui/components/button";
import { Checkbox } from "@desk/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@desk/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@desk/ui/components/dropdown-menu";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import { cn } from "@desk/ui/lib/utils";
import FullCalendar, {
  type CalendarRef,
  type DateSelectInfo,
  type DatesSetInfo,
  type EventClickInfo,
  type EventDropInfo,
  type EventInput,
  type EventResizeDoneInfo,
} from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import interactionPlugin from "@fullcalendar/react/interaction";
import listPlugin from "@fullcalendar/react/list";
import koLocale from "@fullcalendar/react/locales/ko";
import "@fullcalendar/react/skeleton.css";
import pulseTheme from "@fullcalendar/react/themes/pulse";
import "@fullcalendar/react/themes/pulse/theme.css";
import timeGridPlugin from "@fullcalendar/react/timegrid";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  CircleAlertIcon,
  ListTodoIcon,
  ListIcon,
  LockIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RefreshCwIcon,
  RssIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CalendarInfo, Occurrence } from "../shared/types.ts";
import {
  addDaysStr,
  browserTz,
  calendarApi,
  localDate,
  localTime,
  patchTaskDue,
  TASK_EVENT_PREFIX,
  TASK_LAYER_KEY,
  tasksDue,
  wallIn,
} from "./api.ts";
import "./calendar.css";
import { EventDialog, type Draft } from "./EventDialog.tsx";
import { errorMessage, relativeTime } from "./util.ts";

// 캘린더 앱 (T3.22, T3.23): 여러 소스를 한 화면에, 캘린더별 표시/색상, 기본 저장 캘린더, ICS 구독

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

const COLORS = [
  "#e05a8a",
  "#c06ad8",
  "#7c5cd6",
  "#2f8fd8",
  "#1fa37a",
  "#e0a030",
  "#d9534f",
  "#5b6b7f",
];
const PROVIDER_LABEL: Record<CalendarInfo["provider"], string> = {
  local: "이 서버",
  google: "Google",
  caldav: "CalDAV",
  ics: "구독",
  microsoft: "Microsoft",
};

export default function CalendarApp(props: AppProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <Calendar {...props} />
    </QueryClientProvider>
  );
}

interface PendingMove {
  occ: Occurrence;
  patch: { start: string; end: string; allDay: boolean };
  revert: () => void;
}

function Calendar({ params, windowId }: AppProps) {
  const host = useHost();
  const qc = useQueryClient();
  const ref = useRef<CalendarRef>(null);
  const [rootRef, narrow] = useNarrow();
  const [showSide, setShowSide] = useState(false);
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pending, setPending] = useState<PendingMove | null>(null);
  const [subscribing, setSubscribing] = useState(false);
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));

  const events = useQuery({
    queryKey: ["events", range?.from, range?.to],
    queryFn: () => calendarApi.events(range?.from ?? "", range?.to ?? ""),
    enabled: range !== null,
    placeholderData: (prev) => prev,
  });
  const reminder = useQuery({
    queryKey: ["default-reminder"],
    queryFn: calendarApi.defaultReminder,
  });
  const calendars = useMemo(() => events.data?.calendars ?? [], [events.data]);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["events"] });

  // T10.9: 할 일 마감 레이어 (켜기/끄기, 클릭하면 할 일 열기, 드래그로 마감 변경)
  const [taskLayer, setTaskLayer] = useState(() => localStorage.getItem(TASK_LAYER_KEY) !== "0");
  const dueTasks = useQuery({
    queryKey: ["task-due", range?.from, range?.to],
    queryFn: () => tasksDue(range?.from ?? "", range?.to ?? ""),
    enabled: range !== null && taskLayer,
    placeholderData: (prev) => prev,
  });
  const refreshTasks = () => void qc.invalidateQueries({ queryKey: ["task-due"] });
  const moveTask = useMutation({
    mutationFn: (v: { id: string; dueDate: string; dueTime: string | null }) =>
      patchTaskDue(v.id, v.dueDate, v.dueTime),
    onSettled: refreshTasks,
    onError: (err) =>
      host.toast({ title: "마감을 바꾸지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  useEffect(() => host.events.subscribe("tasks", "changed", refreshTasks));

  useEffect(() => {
    const off = host.events.subscribe("calendar", "changed", refresh);
    const obs = new MutationObserver(() =>
      setDark(document.documentElement.classList.contains("dark")),
    );
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => {
      off();
      obs.disconnect();
    };
  });

  // 딥링크 (?date=YYYY-MM-DD&event=<id>) — 리마인더 알림에서 연다
  // 창을 열면 한 번 조용히 동기화한다 (방금 연결한 계정의 캘린더를 바로 보이게)
  const syncedOnOpen = useRef(false);
  useEffect(() => {
    if (syncedOnOpen.current) return;
    syncedOnOpen.current = true;
    void calendarApi
      .sync()
      .then(refresh)
      .catch(() => undefined);
  });

  const linkDate = params["date"];
  const linkEvent = params["event"];
  const [dismissedLink, setDismissedLink] = useState<string | null>(null);
  useEffect(() => {
    if (linkDate !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(linkDate))
      ref.current?.getApi().gotoDate(linkDate);
  }, [linkDate]);
  const linkedOcc =
    linkEvent === undefined || dismissedLink === linkEvent
      ? undefined
      : events.data?.items.find((o) => o.id === linkEvent);
  const shownDraft: Draft | null =
    draft ??
    (linkedOcc === undefined
      ? null
      : {
          occ: linkedOcc,
          calendarId: linkedOcc.calendarId,
          allDay: linkedOcc.allDay,
          start: linkedOcc.wallStart,
          end: linkedOcc.wallEnd,
        });
  const closeDraft = () => {
    setDraft(null);
    if (linkEvent !== undefined) setDismissedLink(linkEvent);
  };

  const sync = useMutation({
    mutationFn: calendarApi.sync,
    onSuccess: () => {
      refresh();
      host.toast({ title: "동기화했습니다", severity: "success" });
    },
    onError: (err) =>
      host.toast({ title: "동기화하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const patchCal = useMutation({
    mutationFn: (v: { id: string; color?: string; visible?: boolean }) =>
      calendarApi.patchCalendar(v.id, {
        ...(v.color === undefined ? {} : { color: v.color }),
        ...(v.visible === undefined ? {} : { visible: v.visible }),
      }),
    onSuccess: refresh,
    onError: (err) =>
      host.toast({ title: "바꾸지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const setDefault = useMutation({
    mutationFn: calendarApi.setDefault,
    onSuccess: () => {
      refresh();
      host.toast({ title: "새 일정 기본 캘린더를 바꿨습니다", severity: "success" });
    },
    onError: (err) =>
      host.toast({ title: "바꾸지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const unsubscribe = useMutation({
    mutationFn: calendarApi.unsubscribe,
    onSuccess: refresh,
    onError: (err) =>
      host.toast({ title: "지우지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  const move = useMutation({
    mutationFn: ({ m, scope }: { m: PendingMove; scope: "series" | "occurrence" }) =>
      calendarApi.update(m.occ.calendarId, m.occ.uid, {
        start: m.patch.start,
        end: m.patch.end,
        ...(scope === "series" ? { allDay: m.patch.allDay, tz: m.occ.tz } : {}),
        scope,
        recurrenceId: scope === "occurrence" ? m.occ.recurrenceId : null,
      }),
    onSuccess: () => {
      setPending(null);
      refresh();
    },
    onError: (err, { m }) => {
      m.revert();
      setPending(null);
      host.toast({ title: "옮기지 못했습니다", body: errorMessage(err), severity: "error" });
    },
  });

  const byId = useMemo(
    () => new Map((events.data?.items ?? []).map((o) => [o.id, o])),
    [events.data],
  );
  const calById = useMemo(() => new Map(calendars.map((c) => [c.id, c])), [calendars]);
  const fcEvents: EventInput[] = useMemo(
    () =>
      (events.data?.items ?? []).map((o) => {
        const cal = calById.get(o.calendarId);
        return {
          id: o.id,
          title: o.title,
          start: o.start,
          end: o.end,
          allDay: o.allDay,
          color: cal?.color ?? "#e05a8a",
          editable: cal?.readOnly !== true,
        };
      }),
    [events.data, calById],
  );
  const taskEvents: EventInput[] = useMemo(
    () =>
      taskLayer
        ? (dueTasks.data ?? []).map((t) => ({
            id: `${TASK_EVENT_PREFIX}${t.id}`,
            title: `${t.status === "done" ? "☑" : "☐"} ${t.title}`,
            start: t.dueTime === null ? t.dueDate : `${t.dueDate}T${t.dueTime}`,
            allDay: t.dueTime === null,
            color: "transparent",
            textColor: "var(--foreground)",
            className: t.status === "done" ? "desk-task-event is-done" : "desk-task-event",
            editable: t.status !== "done",
            durationEditable: false,
          }))
        : [],
    [dueTasks.data, taskLayer],
  );
  const defaultCal = calendars.find((c) => c.isDefault) ?? calendars.find((c) => !c.readOnly);

  const onMoved = (
    occ: Occurrence | undefined,
    allDay: boolean,
    start: Date | null,
    end: Date | null,
    startStr: string,
    endStr: string,
    revert: () => void,
  ) => {
    if (occ === undefined || start === null) return revert();
    const patch = allDay
      ? {
          allDay,
          start: startStr.slice(0, 10),
          end: endStr === "" ? addDaysStr(startStr.slice(0, 10), 1) : endStr.slice(0, 10),
        }
      : {
          allDay,
          start: wallIn(start, occ.tz === "" ? browserTz() : occ.tz),
          end: wallIn(
            end ?? new Date(start.getTime() + 3_600_000),
            occ.tz === "" ? browserTz() : occ.tz,
          ),
        };
    const m: PendingMove = { occ, patch, revert };
    if (occ.recurring) {
      if (allDay !== occ.allDay) {
        revert();
        host.toast({
          title: "반복 일정 회차는 종일/시간 일정으로 바꿀 수 없습니다",
          severity: "warning",
        });
        return;
      }
      setPending(m);
    } else move.mutate({ m, scope: "series" });
  };

  // 좁은 화면 (T13.6): 기본 보기는 목록(주간), 캘린더 목록은 따로 한 화면, 일정 창은 시트
  useEffect(() => {
    const api = ref.current?.getApi();
    if (api === undefined) return;
    if (narrow && (api.view.type === "dayGridMonth" || api.view.type === "timeGridWeek"))
      api.changeView("listWeek");
  }, [narrow]);
  useBackStep(narrow && showSide, () => setShowSide(false));
  useBackStep(narrow && shownDraft !== null, closeDraft);
  useRefreshHandler(windowId, () => calendarApi.sync().then(refresh));

  const groups = useMemo(() => {
    const map = new Map<string, CalendarInfo[]>();
    for (const c of calendars) map.set(c.sourceName, [...(map.get(c.sourceName) ?? []), c]);
    return [...map.entries()];
  }, [calendars]);

  const newEvent = () => {
    const now = new Date();
    now.setMinutes(0, 0, 0);
    now.setHours(now.getHours() + 1);
    const end = new Date(now.getTime() + 3_600_000);
    setDraft({
      occ: null,
      calendarId: defaultCal?.id ?? "",
      allDay: false,
      start: wallIn(now, browserTz()),
      end: wallIn(end, browserTz()),
    });
  };

  return (
    <div
      ref={rootRef}
      className="flex h-full min-h-0"
      data-testid="calendar-app"
      data-narrow={narrow}
      data-pane={narrow ? (showSide ? "calendars" : "view") : "all"}
    >
      <aside
        className={cn(
          "flex w-60 shrink-0 flex-col gap-3 overflow-y-auto border-r bg-sidebar p-3",
          narrow && "w-full border-r-0",
          narrow && !showSide && "hidden",
        )}
        aria-label="캘린더 목록"
      >
        <Button onClick={newEvent} disabled={defaultCal === undefined}>
          <PlusIcon />새 일정
        </Button>
        {groups.map(([source, cals]) => (
          <section key={source}>
            <h3 className="mb-1 truncate px-1 text-xs font-medium text-muted-foreground">
              {cals[0]?.provider === "ics" || cals[0]?.provider === "caldav"
                ? `${PROVIDER_LABEL[cals[0].provider]} · ${source}`
                : source}
            </h3>
            <ul className="space-y-0.5">
              {cals.map((c) => (
                <li
                  key={c.id}
                  className="group flex items-center gap-2 rounded-md px-1 py-1 hover:bg-sidebar-accent/60"
                  data-testid="calendar-item"
                >
                  <Checkbox
                    checked={c.visible}
                    onCheckedChange={(v) => patchCal.mutate({ id: c.id, visible: v === true })}
                    aria-label={`${c.name} 표시`}
                    style={{
                      backgroundColor: c.visible ? c.color : undefined,
                      borderColor: c.color,
                    }}
                    className="data-[state=checked]:text-white"
                  />
                  <span
                    className="min-w-0 flex-1 truncate text-sm"
                    title={c.lastError ?? undefined}
                  >
                    {c.name}
                    {c.isDefault && <span className="ml-1 text-[10px] text-primary">기본</span>}
                  </span>
                  {c.readOnly && (
                    <LockIcon className="size-3 text-muted-foreground" aria-label="읽기 전용" />
                  )}
                  {c.lastError !== null && (
                    <CircleAlertIcon
                      className="size-3.5 text-destructive"
                      aria-label={c.lastError}
                    />
                  )}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        className="opacity-0 group-hover:opacity-100"
                        aria-label={`${c.name} 메뉴`}
                      >
                        <MoreHorizontalIcon />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuLabel>색상</DropdownMenuLabel>
                      <div className="grid grid-cols-8 gap-1 px-2 pb-2">
                        {COLORS.map((col) => (
                          <button
                            key={col}
                            type="button"
                            className={cn(
                              "size-5 rounded-full border-2",
                              c.color === col ? "border-foreground" : "border-transparent",
                            )}
                            style={{ background: col }}
                            aria-label={`색 ${col}`}
                            onClick={() => patchCal.mutate({ id: c.id, color: col })}
                          />
                        ))}
                      </div>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        disabled={c.readOnly || c.isDefault}
                        onSelect={() => setDefault.mutate(c.id)}
                      >
                        새 일정 기본 캘린더로
                      </DropdownMenuItem>
                      {c.provider === "ics" && (
                        <DropdownMenuItem
                          className="text-destructive"
                          onSelect={() => unsubscribe.mutate(c.id)}
                        >
                          구독 지우기
                        </DropdownMenuItem>
                      )}
                      {c.lastError !== null && (
                        <DropdownMenuLabel className="max-w-56 text-xs font-normal text-destructive">
                          {c.lastError}
                        </DropdownMenuLabel>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {calendars.length === 0 && events.isSuccess && (
          <p className="px-1 text-sm text-muted-foreground">
            캘린더가 없습니다. 연결된 계정 앱에서 Google/CalDAV를 연결하거나 구독을 추가하세요.
          </p>
        )}
        <label
          className="flex items-center gap-2 rounded-md px-1 py-1 text-sm hover:bg-sidebar-accent/60"
          data-testid="task-layer-toggle"
        >
          <Checkbox
            checked={taskLayer}
            onCheckedChange={(v) => {
              const on = v === true;
              setTaskLayer(on);
              localStorage.setItem(TASK_LAYER_KEY, on ? "1" : "0");
            }}
            aria-label="할 일 마감 표시"
          />
          <ListTodoIcon className="size-3.5 text-muted-foreground" />
          할 일 마감
        </label>
        <div className="mt-auto space-y-1.5">
          <Button
            variant="outline"
            size="sm"
            className="w-full"
            onClick={() => setSubscribing(true)}
          >
            <RssIcon />
            ICS 구독 추가
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="w-full"
            onClick={() => sync.mutate()}
            disabled={sync.isPending}
          >
            <RefreshCwIcon className={cn(sync.isPending && "animate-spin")} />
            지금 동기화
          </Button>
          <p className="text-center text-[11px] text-muted-foreground">
            마지막 동기화{" "}
            {relativeTime(
              calendars.reduce<string | null>(
                (acc, c) =>
                  c.lastSyncAt !== null && (acc === null || c.lastSyncAt > acc)
                    ? c.lastSyncAt
                    : acc,
                null,
              ),
            )}
          </p>
        </div>
      </aside>
      <div
        className={cn(
          "desk-calendar flex min-w-0 flex-1 flex-col p-3",
          narrow && "p-1.5",
          narrow && showSide && "hidden",
        )}
        data-testid="calendar-view"
      >
        {narrow && (
          <div className="flex shrink-0 items-center gap-2 pb-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowSide(true)}
              data-testid="calendar-list-button"
            >
              <ListIcon /> 캘린더
            </Button>
            <span className="flex-1" />
            <Button size="sm" onClick={newEvent} disabled={defaultCal === undefined}>
              <PlusIcon />새 일정
            </Button>
          </div>
        )}
        <div className="min-h-0 flex-1">
          <FullCalendar
            ref={ref}
            plugins={[pulseTheme, dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin]}
            locale={koLocale}
            colorScheme={dark ? "dark" : "light"}
            initialView={narrow ? "listWeek" : "dayGridMonth"}
            {...(params["date"] !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(params["date"])
              ? { initialDate: params["date"] }
              : {})}
            headerToolbar={
              narrow
                ? { start: "prev,next", center: "title", end: "today" }
                : {
                    start: "prev,next today",
                    center: "title",
                    end: "dayGridMonth,timeGridWeek,timeGridDay,listWeek",
                  }
            }
            footerToolbar={narrow ? { center: "listWeek,timeGridDay,dayGridMonth" } : false}
            longPressDelay={narrow ? 400 : 1000}
            height="100%"
            timeZone="local"
            nowIndicator
            navLinks
            selectable
            selectMirror
            editable
            dayMaxEvents
            events={[...fcEvents, ...taskEvents]}
            datesSet={(info: DatesSetInfo) => {
              const from = info.start.toISOString();
              const to = info.end.toISOString();
              setRange((r) => (r?.from === from && r.to === to ? r : { from, to }));
            }}
            select={(info: DateSelectInfo) => {
              if (defaultCal === undefined) return;
              setDraft({
                occ: null,
                calendarId: defaultCal.id,
                allDay: info.allDay,
                start: info.allDay ? info.startStr.slice(0, 10) : wallIn(info.start, browserTz()),
                end: info.allDay ? info.endStr.slice(0, 10) : wallIn(info.end, browserTz()),
              });
              ref.current?.getApi().unselect();
            }}
            eventClick={(info: EventClickInfo) => {
              if (info.event.id.startsWith(TASK_EVENT_PREFIX)) {
                host.openApp("tasks", { task: info.event.id.slice(TASK_EVENT_PREFIX.length) });
                return;
              }
              const occ = byId.get(info.event.id);
              if (occ !== undefined)
                setDraft({
                  occ,
                  calendarId: occ.calendarId,
                  allDay: occ.allDay,
                  start: occ.wallStart,
                  end: occ.wallEnd,
                });
            }}
            eventDrop={(info: EventDropInfo) =>
              info.event.id.startsWith(TASK_EVENT_PREFIX)
                ? info.event.start === null
                  ? info.revert()
                  : moveTask.mutate({
                      id: info.event.id.slice(TASK_EVENT_PREFIX.length),
                      dueDate: localDate(info.event.start),
                      dueTime: info.event.allDay ? null : localTime(info.event.start),
                    })
                : onMoved(
                    byId.get(info.event.id),
                    info.event.allDay,
                    info.event.start,
                    info.event.end,
                    info.event.startStr,
                    info.event.endStr,
                    info.revert,
                  )
            }
            eventResize={(info: EventResizeDoneInfo) =>
              onMoved(
                byId.get(info.event.id),
                info.event.allDay,
                info.event.start,
                info.event.end,
                info.event.startStr,
                info.event.endStr,
                info.revert,
              )
            }
          />
        </div>
      </div>

      {shownDraft !== null && (
        <EventDialog
          key={shownDraft.occ?.id ?? "new"}
          draft={shownDraft}
          calendars={calendars}
          defaultReminder={reminder.data ?? 10}
          onClose={closeDraft}
          onDone={() => {
            closeDraft();
            refresh();
          }}
        />
      )}
      <AlertDialog
        open={pending !== null}
        onOpenChange={(o) => {
          if (!o && pending !== null) {
            pending.revert();
            setPending(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>반복 일정을 옮길까요?</AlertDialogTitle>
            <AlertDialogDescription>{pending?.occ.title}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <Button
              variant="outline"
              onClick={() => pending !== null && move.mutate({ m: pending, scope: "series" })}
            >
              모든 반복 일정
            </Button>
            <Button
              onClick={() => pending !== null && move.mutate({ m: pending, scope: "occurrence" })}
            >
              이 일정만
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {subscribing && <SubscribeDialog onClose={() => setSubscribing(false)} onDone={refresh} />}
    </div>
  );
}

function SubscribeDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const host = useHost();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const add = useMutation({
    mutationFn: () => calendarApi.subscribe({ name: name.trim(), url: url.trim() }),
    onSuccess: (res) => {
      host.toast(
        res.lastError === null
          ? { title: "구독을 추가했습니다", severity: "success" }
          : { title: "추가했지만 읽지 못했습니다", body: res.lastError, severity: "warning" },
      );
      onDone();
      onClose();
    },
    onError: (err) =>
      host.toast({ title: "추가하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>ICS 구독 추가</DialogTitle>
          <DialogDescription>
            공휴일, 스포츠 일정 같은 공개 iCalendar 주소를 읽기 전용으로 구독합니다.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="sub-name">이름</Label>
            <Input
              id="sub-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="대한민국 공휴일"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sub-url">주소 (https:// 또는 webcal://)</Label>
            <Input
              id="sub-url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/holidays.ics"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              취소
            </Button>
            <Button
              type="submit"
              disabled={name.trim() === "" || url.trim() === "" || add.isPending}
            >
              추가
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
