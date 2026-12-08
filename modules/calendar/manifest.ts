import { defineModule } from "@desk/module-sdk";
import { z } from "zod";

// calendar (SPEC 7.4): 로컬(Radicale), Google, CalDAV, ICS 구독을 한 화면에 합쳐 보여 준다.
export const manifest = defineModule({
  id: "calendar",
  name: "캘린더",
  version: "0.1.0",
  icon: "📅",
  description: "로컬/Google/CalDAV/ICS 구독 캘린더를 함께 보고 일정을 편집한다",
  app: {
    defaultSize: { w: 1120, h: 720 },
    minSize: { w: 640, h: 440 },
    singleton: true,
    mobile: "full",
  },
  widgets: [
    {
      id: "calendar.today",
      name: "오늘 일정",
      size: { w: 4, h: 3, minW: 3, minH: 2 },
      refreshSec: 120,
      link: "/app/calendar",
    },
  ],
  settings: {
    scope: "system",
    schema: z.object({
      defaultCalendarId: z
        .string()
        .max(64)
        .default("")
        .meta({ title: "새 일정 기본 캘린더", description: "캘린더 앱의 캘린더 메뉴에서 고른다" }),
      defaultReminderMinutes: z
        .number()
        .int()
        .min(0)
        .max(40_320)
        .default(10)
        .meta({ title: "기본 알림 (분 전)", description: "새 일정에 기본으로 넣을 알림 시간" }),
      icsPollMinutes: z
        .number()
        .int()
        .min(15)
        .max(1440)
        .default(60)
        .meta({ title: "ICS 구독 새로 고침 주기 (분)" }),
    }),
    uiSchema: { defaultCalendarId: { "ui:widget": "hidden" } },
  },
  actions: [
    {
      id: "calendar.open",
      title: "캘린더 열기",
      keywords: ["calendar", "schedule", "일정", "캘린더"],
      run: { type: "open-app", appId: "calendar" },
    },
  ],
  notifications: [
    {
      id: "calendar.reminder",
      name: "일정 알림",
      description: "일정 시작 전 리마인더",
      defaultChannel: "both",
      defaultEnabled: true,
      rateLimitPerMinute: 30,
    },
  ],
});
