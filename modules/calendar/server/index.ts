import { defineServerModule, defineTrigger, type ModuleContext } from "@desk/module-sdk/server";
import { z } from "zod";
import { manifest } from "../manifest.ts";
import { calendarAgentTools } from "./agent-tools.ts";
import { createCalendarApp } from "./routes.ts";
import { calendarConnector } from "./search.ts";
import { CalendarService, errorText } from "./service.ts";

// calendar 서버 (SPEC 7.4, T3.14~T3.24)

const services = new WeakMap<ModuleContext, CalendarService>();
function serviceOf(ctx: ModuleContext): CalendarService {
  let s = services.get(ctx);
  if (s === undefined) {
    s = new CalendarService(ctx);
    services.set(ctx, s);
  }
  return s;
}

export const serverModule = defineServerModule({
  manifest,
  routes: (ctx) => createCalendarApp(ctx, serviceOf(ctx)).fetch,
  init: async (ctx) => {
    const svc = serviceOf(ctx);
    await svc
      .ensureLocalDefault()
      .catch((err: unknown) =>
        ctx.logger.warn({ err: errorText(err) }, "local calendar unavailable"),
      );
    // T3.21: 5분마다 동기화, T3.24: 1분마다 리마인더 확인
    await ctx.jobs.register("sync", async () => {
      await svc.syncAll();
    });
    await ctx.jobs.register("reminders", async () => {
      await svc.reminderTick();
    });
    await ctx.jobs.schedule("sync", "*/5 * * * *");
    await ctx.jobs.schedule("reminders", "* * * * *");
    void svc
      .syncAll()
      .catch((err: unknown) =>
        ctx.logger.warn({ err: errorText(err) }, "initial calendar sync failed"),
      );
  },
  searchSources: (ctx) => [
    { id: "calendar", name: "일정", connector: calendarConnector(serviceOf(ctx)) },
  ],
  agentTools: (ctx) => calendarAgentTools(ctx, serviceOf(ctx)),
  // 모듈 SDK v9: 자동화 트리거/동작 (ADR 049)
  automation: () => ({
    triggers: [
      defineTrigger({
        id: "calendar.before_start",
        name: "일정 시작 전",
        description: "일정이 시작하기 N분 전 (1분마다 확인)",
        config: z.object({
          minutesBefore: z.number().int().min(0).max(1440).default(10).meta({ title: "몇 분 전" }),
          calendarId: z.string().max(64).default("").meta({ title: "캘린더 ID (비우면 모두)" }),
          titleContains: z.string().max(200).default("").meta({ title: "제목에 포함" }),
          includeAllDay: z.boolean().default(false).meta({ title: "종일 일정 포함" }),
        }),
        variables: [
          { path: "event.title", label: "제목" },
          { path: "event.start", label: "시작" },
          { path: "event.end", label: "끝" },
          { path: "event.location", label: "장소" },
          { path: "event.calendar", label: "캘린더" },
          { path: "event.link", label: "링크" },
        ],
        untrusted: false,
        matches: (config, ev) => {
          const p = z
            .object({
              event: z.object({
                title: z.string(),
                startMs: z.number(),
                allDay: z.boolean(),
                calendarId: z.string(),
              }),
              window: z.object({ from: z.number(), to: z.number() }),
            })
            .safeParse(ev.data);
          if (!p.success) return false;
          const { event: e, window: w } = p.data;
          if (e.allDay && !config.includeAllDay) return false;
          if (config.calendarId !== "" && e.calendarId !== config.calendarId) return false;
          if (
            config.titleContains !== "" &&
            !e.title.toLowerCase().includes(config.titleContains.toLowerCase())
          )
            return false;
          const fireAt = e.startMs - config.minutesBefore * 60_000;
          return fireAt > w.from && fireAt <= w.to;
        },
      }),
    ],
    actions: [
      { id: "calendar.list_events", name: "일정 목록", tool: "list_events" },
      { id: "calendar.create_event", name: "일정 만들기", tool: "create_event" },
    ],
  }),
  // 모듈 SDK v7: 일정 항목 (할 일 링크 검증). ID는 검색과 같은 `<calendarId>|<uid>`
  resources: (ctx) => [
    {
      kind: "event",
      describe: async (id) => {
        const i = id.indexOf("|");
        if (i <= 0 || id.length > 2000) return null;
        const calId = id.slice(0, i);
        const uid = id.slice(i + 1);
        const svc = serviceOf(ctx);
        if (!(await svc.calendars()).some((c) => c.id === calId)) return null;
        const e = (await svc.events(calId)).find((x) => x.uid === uid && x.status !== "cancelled");
        if (e === undefined) return null;
        const recurring = e.rrule !== null || e.seriesId != null;
        const q = new URLSearchParams({ date: e.start.slice(0, 10) });
        if (!recurring) q.set("event", `${calId}|${e.uid}|`);
        return {
          ref: { kind: "event", id },
          title: e.summary === "" ? "(제목 없음)" : e.summary,
          uri: `/app/calendar?${q.toString()}`,
        };
      },
    },
  ],
  health: async (ctx) => {
    const cals = await serviceOf(ctx).calendars();
    const failing = cals.filter((c) => c.lastError !== null);
    if (failing.length === 0) return { status: "ok" };
    return { status: "degraded", message: `${failing.length}개 캘린더 동기화 오류` };
  },
});
