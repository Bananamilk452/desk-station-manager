import { defineServerModule, type ModuleContext } from "@desk/module-sdk/server";
import { z } from "zod";
import { manifest } from "../manifest.ts";
import { tasksAgentTools } from "./agent-tools.ts";
import { createTasksApp } from "./routes.ts";
import { tasksConnector } from "./search.ts";
import { DUE_JOB, REMINDER_SWEEP_JOB, TaskError, TaskService } from "./service.ts";

// tasks 서버 (SPEC 7.16, T10.1~T10.13, ADR 043)

const services = new WeakMap<ModuleContext, TaskService>();
function serviceOf(ctx: ModuleContext): TaskService {
  let s = services.get(ctx);
  if (s === undefined) {
    s = new TaskService(ctx);
    services.set(ctx, s);
  }
  return s;
}

const TAG_RE = /^tasks\.due:([0-9a-f-]{36})$/i;

export const serverModule = defineServerModule({
  manifest,
  routes: (ctx) => createTasksApp(ctx, serviceOf(ctx)).fetch,
  init: async (ctx) => {
    const svc = serviceOf(ctx);
    // T10.10: 할 일마다 알림 시각에 작업을 예약하고(startAfter), 5분마다 놓친 것을 확인한다
    await ctx.jobs.register(DUE_JOB, async (data) => {
      const d = z.object({ taskId: z.uuid(), at: z.iso.datetime({ offset: true }) }).parse(data);
      await svc.fire(d.taskId, d.at);
    });
    await ctx.jobs.register(REMINDER_SWEEP_JOB, async () => {
      await svc.sweepReminders();
    });
    await ctx.jobs.schedule(REMINDER_SWEEP_JOB, "*/5 * * * *");
    // 알림 버튼: 완료 / 내일로 미루기
    ctx.onNotificationAction("tasks.due", async ({ actionId, tag }) => {
      const id = TAG_RE.exec(tag ?? "")?.[1];
      if (id === undefined) return;
      try {
        if (actionId === "complete") await svc.complete(id);
        else if (actionId === "snooze") await svc.snooze(id);
      } catch (err) {
        // 이미 지운 할 일 등
        if (!(err instanceof TaskError)) throw err;
      }
    });
  },
  onSettingsChange: async (_value, ctx) => {
    await serviceOf(ctx).rescheduleAll();
  },
  searchSources: (ctx) => [
    { id: "tasks", name: "할 일", connector: tasksConnector(serviceOf(ctx)) },
  ],
  agentTools: (ctx) => tasksAgentTools(ctx, serviceOf(ctx)),
  resources: (ctx) => [
    {
      kind: "task",
      describe: async (id) => {
        const t = await serviceOf(ctx)
          .row(id)
          .catch(() => null);
        return t === null
          ? null
          : { ref: { kind: "task", id: t.id }, title: t.title, uri: `/app/tasks?task=${t.id}` };
      },
    },
  ],
});
