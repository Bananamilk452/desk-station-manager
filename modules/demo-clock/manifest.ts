import { defineModule } from "@desk/module-sdk";
import { z } from "zod";

// 창 동작 검증용 더미 모듈 1 (T1.36): singleton 창, 서버 라우트, 알림 카테고리, 설정, 액션을 모두 쓴다.
export const manifest = defineModule({
  id: "demo-clock",
  name: "시계 (데모)",
  version: "0.1.0",
  icon: "🕒",
  description: "서버 시간을 보여주고 알림을 보내는 데모 앱",
  app: {
    defaultSize: { w: 360, h: 280 },
    minSize: { w: 260, h: 200 },
    singleton: true,
    mobile: "full",
  },
  settings: {
    scope: "system",
    schema: z.object({
      use24h: z.boolean().default(true).meta({ title: "24시간제로 표시" }),
      alarmMessage: z.string().max(80).default("데모 알람입니다").meta({
        title: "알람 알림 문구",
        description: "알람 알림 보내기 버튼을 누르면 이 문구로 알림이 갑니다",
      }),
    }),
  },
  actions: [
    {
      id: "demo-clock.open",
      title: "시계 열기",
      keywords: ["clock", "time"],
      run: { type: "open-app", appId: "demo-clock" },
    },
  ],
  notifications: [
    {
      id: "demo-clock.alarm",
      name: "데모 알람",
      description: "시계 앱에서 보낸 알람",
      defaultChannel: "auto",
      defaultEnabled: true,
      rateLimitPerMinute: 10,
    },
  ],
});
