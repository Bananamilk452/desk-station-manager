import { defineModule } from "@desk/module-sdk";
import { z } from "zod";

// 자동화 (SPEC 7.20, ADR 050): 트리거와 동작을 묶은 규칙. 실행기는 gateway 코어(`/api/automation`)이고
// 이 모듈은 앱 화면, 설정, 알림 카테고리, 위젯을 선언한다.
export const automationSettingsSchema = z.object({
  paused: z.boolean().default(false).meta({
    title: "전체 일시정지",
    description: "켜면 어떤 규칙도 새로 실행하지 않는다 (승인 대기 중인 실행은 그대로)",
  }),
  approvalExpiryHours: z.number().int().min(1).max(168).default(24).meta({
    title: "승인 대기 기한 (시간)",
  }),
  maxConsecutiveFailures: z.number().int().min(1).max(20).default(3).meta({
    title: "연속 실패 시 자동 끄기",
    description: "이 횟수만큼 연이어 실패하면 규칙을 끄고 알린다",
  }),
  maxChainDepth: z.number().int().min(0).max(5).default(2).meta({
    title: "연쇄 깊이 제한",
    description: "자동화가 만든 변경이 다른 규칙을 일으키는 깊이",
  }),
});
export type AutomationSettings = z.infer<typeof automationSettingsSchema>;

export const manifest = defineModule({
  id: "automation",
  name: "자동화",
  version: "0.1.0",
  icon: "⚡",
  description: "트리거(스케줄, 새 메일, 파일 변경, 웹훅 등)와 동작을 묶어 자동으로 실행한다",
  app: {
    defaultSize: { w: 1180, h: 760 },
    minSize: { w: 760, h: 480 },
    singleton: true,
    mobile: "full",
  },
  settings: { scope: "system", schema: automationSettingsSchema },
  actions: [
    {
      id: "automation.open",
      title: "자동화 열기",
      keywords: ["automation", "rule", "자동화", "규칙", "브리핑"],
      run: { type: "open-app", appId: "automation" },
    },
  ],
  notifications: [
    {
      id: "automation.approval",
      name: "자동화 승인 요청",
      description: "허용 목록 밖의 쓰기나 위험한 동작을 실행하기 전에 묻는다",
      defaultChannel: "both",
      defaultEnabled: true,
      rateLimitPerMinute: 20,
    },
    {
      id: "automation.failed",
      name: "자동화 실패",
      description: "규칙 실행이 실패하거나 연속 실패로 꺼졌을 때",
      defaultChannel: "both",
      defaultEnabled: true,
      rateLimitPerMinute: 10,
    },
    {
      id: "automation.notice",
      name: "자동화 알림",
      description: "규칙의 '알림 보내기' 동작",
      defaultChannel: "auto",
      defaultEnabled: true,
      rateLimitPerMinute: 30,
    },
  ],
  widgets: [
    {
      id: "automation.recent",
      name: "자동화 최근 실행",
      description: "최근 실행 결과와 승인 대기",
      size: { w: 4, h: 3, minW: 3, minH: 2 },
      refreshSec: 60,
      link: "/app/automation?tab=runs",
    },
  ],
});
