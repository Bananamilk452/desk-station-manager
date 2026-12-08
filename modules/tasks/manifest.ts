import { defineModule } from "@desk/module-sdk";
import { z } from "zod";

// tasks (SPEC 7.16, ADR 043): Postgres 원본 할 일. 오늘/예정/전체/칸반, 반복, 마감 알림, 메일/메모/일정/파일 링크.
export const manifest = defineModule({
  id: "tasks",
  name: "할 일",
  version: "0.1.0",
  icon: "✅",
  description: "할 일과 하위 작업, 반복, 마감 알림, 칸반 보드. 메일/메모/일정/파일과 연결한다",
  app: {
    defaultSize: { w: 1100, h: 700 },
    minSize: { w: 640, h: 420 },
    singleton: true,
    mobile: "full",
  },
  // 모듈 SDK v10: PWA 공유 타깃 (ADR 052)
  shareTargets: [
    {
      id: "tasks.task",
      name: "할 일",
      description: "제목과 메모, 링크로 할 일을 만든다",
      accepts: { text: true, url: true },
    },
  ],
  widgets: [
    {
      id: "tasks.today",
      name: "오늘 할 일",
      size: { w: 4, h: 3, minW: 3, minH: 2 },
      refreshSec: 60,
      link: "/app/tasks?view=today",
    },
  ],
  settings: {
    scope: "system",
    schema: z.object({
      remindersEnabled: z.boolean().default(true).meta({
        title: "마감 알림",
        description: "마감이 되면 알림을 보낸다 (할 일마다 끌 수 있다)",
      }),
      defaultReminder: z
        .number()
        .int()
        .min(0)
        .max(7 * 24 * 60)
        .default(0)
        .meta({
          title: "기본 미리 알림 (분 전)",
          description: "시각이 있는 마감에서 몇 분 전에 알릴지. 0이면 마감 시각에",
        }),
      dateOnlyTime: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .default("09:00")
        .meta({ title: "날짜만 있는 마감의 알림 시각", description: "HH:mm (소유자 시간대)" }),
    }),
  },
  actions: [
    {
      id: "tasks.open",
      title: "할 일 열기",
      keywords: ["tasks", "todo", "할 일", "할일", "투두"],
      run: { type: "open-app", appId: "tasks" },
    },
    {
      id: "tasks.add",
      title: "할 일 추가",
      keywords: ["add task", "new task", "새 할 일", "할 일 추가", "할일 추가"],
      run: { type: "open-app", appId: "tasks", params: { quick: "1" } },
    },
    {
      id: "tasks.today",
      title: "오늘 할 일",
      keywords: ["today", "오늘"],
      run: { type: "open-app", appId: "tasks", params: { view: "today" } },
    },
    {
      id: "tasks.board",
      title: "할 일 칸반 보드",
      keywords: ["kanban", "board", "칸반", "보드"],
      run: { type: "open-app", appId: "tasks", params: { view: "board" } },
    },
  ],
  notifications: [
    {
      id: "tasks.due",
      name: "할 일 마감",
      description: "할 일 마감 시각(또는 미리 알림 시각)이 되었을 때",
      defaultChannel: "both",
      defaultEnabled: true,
      rateLimitPerMinute: 30,
    },
  ],
});

export type TasksSettings = z.infer<typeof manifest.settings.schema>;
