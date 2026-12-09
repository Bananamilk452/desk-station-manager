import { AI_ACTION_IDS, aiTargetSchema } from "@desk/module-ai-actions/shared/actions";
import { defineTrigger, type AutomationTriggerDef } from "@desk/module-sdk/server";
import {
  CORE_ACTIONS,
  CORE_TRIGGERS,
  scheduleConfigSchema,
  TOOL_NAME_RE,
  webhookConfigSchema,
} from "@desk/shared";
import { z } from "zod";

// gateway 코어가 직접 제공하는 자동화 트리거/동작 (SPEC 7.20, ADR 050).

const num = (v: unknown): number | null => (typeof v === "number" ? v : null);
const rec = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v))
    : {};

export const CORE_TRIGGER_DEFS: Array<AutomationTriggerDef & { moduleId: string }> = [
  {
    moduleId: "automation",
    ...defineTrigger({
      id: CORE_TRIGGERS.schedule,
      name: "스케줄",
      description: "매일/평일/매주 정한 시각 또는 cron 식 (시간대 지정)",
      config: scheduleConfigSchema,
      variables: [
        { path: "schedule.at", label: "실행 시각 (ISO)" },
        { path: "schedule.date", label: "실행 날짜" },
        { path: "schedule.time", label: "실행 시각 (HH:mm)" },
      ],
      untrusted: false,
    }),
  },
  {
    moduleId: "automation",
    ...defineTrigger({
      id: CORE_TRIGGERS.webhook,
      name: "웹훅",
      description:
        "규칙마다 주는 URL(/api/hooks/<규칙 ID>)로 외부에서 부른다. 본문은 외부 콘텐츠다",
      config: webhookConfigSchema,
      variables: [
        { path: "webhook.body", label: "본문 (JSON이면 객체)" },
        { path: "webhook.contentType", label: "Content-Type" },
        { path: "webhook.receivedAt", label: "받은 시각" },
      ],
      untrusted: true,
    }),
  },
  {
    moduleId: "automation",
    ...defineTrigger({
      id: CORE_TRIGGERS.manual,
      name: "직접 실행",
      description: "자동화 앱의 '지금 실행' 버튼으로만 실행한다",
      config: z.object({}),
      variables: [{ path: "manual.at", label: "실행 시각" }],
      untrusted: false,
    }),
  },
  {
    moduleId: "kdeconnect",
    ...defineTrigger({
      id: "kdeconnect.battery_low",
      name: "폰 배터리 부족",
      description: "충전 중이 아닌 폰의 배터리가 기준 아래로 내려갔을 때",
      config: z.object({
        threshold: z.number().int().min(1).max(99).default(20).meta({ title: "기준 (%)" }),
      }),
      variables: [
        { path: "phone.device", label: "기기 이름" },
        { path: "phone.charge", label: "배터리 (%)" },
      ],
      untrusted: false,
      matches: (config, event) => {
        const p = rec(event.data["phone"]);
        const charge = num(p["charge"]);
        const prev = num(p["previousCharge"]);
        if (charge === null || p["charging"] === true) return false;
        return charge <= config.threshold && (prev === null || prev > config.threshold);
      },
    }),
  },
  {
    moduleId: "kdeconnect",
    ...defineTrigger({
      id: "kdeconnect.notification",
      name: "폰 알림 수신",
      description: "폰에 새 알림이 왔을 때 (앱 이름/내용으로 거른다). 알림 내용은 외부 콘텐츠다",
      config: z.object({
        app: z.string().max(100).default("").meta({ title: "앱 이름 (포함)" }),
        contains: z.string().max(200).default("").meta({ title: "제목/내용에 포함" }),
      }),
      variables: [
        { path: "phone.device", label: "기기 이름" },
        { path: "phone.app", label: "앱" },
        { path: "phone.title", label: "제목" },
        { path: "phone.text", label: "내용" },
      ],
      untrusted: true,
      matches: (config, event) => {
        const p = rec(event.data["phone"]);
        const s = (k: string) => (typeof p[k] === "string" ? p[k] : "").toLowerCase();
        if (config.app !== "" && !s("app").includes(config.app.toLowerCase())) return false;
        const c = config.contains.toLowerCase();
        return c === "" || s("title").includes(c) || s("text").includes(c);
      },
    }),
  },
];

// ── 코어 동작 ──

export const notifyInputSchema = z.object({
  title: z.string().trim().min(1).max(200).describe("알림 제목"),
  body: z.string().max(2000).optional().describe("내용"),
  link: z.string().max(500).startsWith("/app/").optional().describe("누르면 열 앱 딥링크"),
});

export const aiInputSchema = z
  .object({
    action: z
      .enum(AI_ACTION_IDS)
      .describe("summarize/translate/reply_draft/classify/extract/proofread"),
    text: z.string().max(60_000).optional().describe("처리할 글 (앞 단계 결과를 변수로)"),
    target: aiTargetSchema.optional().describe("또는 메일/메모 항목 ({kind, id})"),
    title: z.string().max(200).optional().describe("글의 제목/출처 표시"),
    options: z.record(z.string(), z.unknown()).default({}),
  })
  .refine((v) => (v.text === undefined) !== (v.target === undefined), {
    message: "text와 target 중 하나만 주세요",
  });

export const agentInputSchema = z.object({
  prompt: z.string().trim().min(1).max(20_000).describe("에이전트에게 줄 지시"),
  tools: z
    .array(z.string().regex(TOOL_NAME_RE))
    .max(60)
    .default([])
    .describe("쓸 수 있는 도구. 비우면 읽기 도구만"),
});

export const webhookSendInputSchema = z.object({
  destination: z
    .uuid()
    .meta({ title: "보낼 곳", description: "자동화 앱 '보낼 곳' 탭에서 등록한 대상" }),
  title: z.string().max(500).optional().meta({ title: "제목", description: "선택" }),
  message: z
    .string()
    .max(20_000)
    .optional()
    .meta({ title: "메시지", description: "예: {{trigger.mail.from}}: {{trigger.mail.subject}}" }),
  link: z
    .string()
    .max(2048)
    .optional()
    .meta({ title: "링크", description: "선택. /app/…로 시작하면 이 서버 주소를 붙인다" }),
  payload: z.record(z.string(), z.unknown()).optional().meta({
    title: "JSON 본문",
    description: "일반 JSON 대상만. 비우면 {title, message, link, rule, runId}",
  }),
});

export interface CoreActionDef {
  id: string;
  name: string;
  description: string;
  input: z.ZodType;
}

export const CORE_ACTION_DEFS: CoreActionDef[] = [
  {
    id: CORE_ACTIONS.notify,
    name: "알림 보내기",
    description: "토스트/Push 알림 (자동화 알림 카테고리)",
    input: notifyInputSchema,
  },
  {
    id: CORE_ACTIONS.webhook,
    name: "웹훅 보내기",
    description: "등록한 Discord/Slack/Telegram/JSON 웹훅으로 메시지를 보낸다",
    input: webhookSendInputSchema,
  },
  {
    id: CORE_ACTIONS.ai,
    name: "AI 액션",
    description: "요약, 번역, 분류, 할 일/일정 추출 등. 도구 없이 결과만 만든다",
    input: aiInputSchema,
  },
  {
    id: CORE_ACTIONS.agent,
    name: "에이전트 실행",
    description:
      "지시와 도구 범위를 정해 에이전트를 돌린다. write 도구는 허용 목록에 있을 때만 승인 없이",
    input: agentInputSchema,
  },
];
