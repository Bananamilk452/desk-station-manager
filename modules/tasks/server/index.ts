import { defineServerModule, defineTrigger, type ModuleContext } from "@desk/module-sdk/server";
import { z } from "zod";
import { manifest } from "../manifest.ts";
import { tasksAgentTools } from "./agent-tools.ts";
import { createTasksApp } from "./routes.ts";
import { tasksConnector } from "./search.ts";
import { tasksShareHandler } from "./share.ts";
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
  // 모듈 SDK v9: 자동화 트리거/동작 (ADR 049)
  automation: () => ({
    triggers: [
      defineTrigger({
        id: "tasks.due",
        name: "할 일 마감",
        description: "할 일의 마감(미리 알림) 시각이 되었을 때. 마감 알림을 켠 할 일만",
        config: z.object({
          tag: z.string().max(50).default("").meta({ title: "태그 (비우면 모두)" }),
          minPriority: z.number().int().min(0).max(4).default(0).meta({
            title: "최소 우선순위 (0 없음 ~ 4 긴급)",
          }),
        }),
        variables: [
          { path: "task.id", label: "할 일 ID" },
          { path: "task.title", label: "제목" },
          { path: "task.due", label: "마감 날짜" },
          { path: "task.dueTime", label: "마감 시각" },
          { path: "task.priority", label: "우선순위" },
          { path: "task.link", label: "링크" },
        ],
        untrusted: false,
        matches: (config, event) => {
          const t = z
            .object({ priority: z.number().default(0), tags: z.array(z.string()).default([]) })
            .safeParse(event.data["task"]);
          if (!t.success) return false;
          if (t.data.priority < config.minPriority) return false;
          return config.tag === "" || t.data.tags.includes(config.tag.replace(/^#/, ""));
        },
      }),
    ],
    actions: [
      { id: "tasks.list", name: "할 일 목록", tool: "list_tasks" },
      { id: "tasks.create", name: "할 일 만들기", tool: "create_task" },
      { id: "tasks.complete", name: "할 일 완료", tool: "complete_task" },
    ],
  }),
  // 모듈 SDK v10: 공유 타깃 "할 일" (ADR 052, 053)
  shareHandlers: (ctx) => [tasksShareHandler(serviceOf(ctx))],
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
