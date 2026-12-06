import { defineServerModule, type ModuleContext } from "@desk/module-sdk/server";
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
