import { z } from "zod";

// AI 액션 정의 (SPEC 7.17, T10.14, ADR 045). 서버(gateway 실행기)와 웹(메뉴/결과 화면)이 같이 쓴다.
// 액션은 도구를 쓰지 않고 결과 텍스트(또는 구조화 결과)만 만든다. 적용(저장/발송)은 결과 화면의 버튼만 한다.

export const AI_ACTION_IDS = [
  "summarize",
  "translate",
  "reply_draft",
  "classify",
  "extract",
  "proofread",
] as const;
export type AiActionId = (typeof AI_ACTION_IDS)[number];
export const aiActionIdSchema = z.enum(AI_ACTION_IDS);

export const AI_TARGET_KINDS = ["mail", "note"] as const;
export type AiTargetKind = (typeof AI_TARGET_KINDS)[number];
export const aiTargetSchema = z.object({
  kind: z.enum(AI_TARGET_KINDS),
  id: z.string().min(1).max(4096),
});
export type AiTarget = z.infer<typeof aiTargetSchema>;

export const LANGUAGE_CODES = ["ko", "en", "ja", "zh", "es", "fr", "de"] as const;
export type LanguageCode = (typeof LANGUAGE_CODES)[number];
export const LANGUAGES: Record<LanguageCode, string> = {
  ko: "한국어",
  en: "영어",
  ja: "일본어",
  zh: "중국어(간체)",
  es: "스페인어",
  fr: "프랑스어",
  de: "독일어",
};
export const languageSchema = z.enum(LANGUAGE_CODES);

export const TONES = ["formal", "friendly", "brief"] as const;
export const LENGTHS = ["short", "medium", "long"] as const;

const labelSchema = z.string().trim().min(1).max(40);

/** 구조화 액션의 출력 토큰 상한 (추론 모델은 추론 토큰도 여기에 포함된다) */
export const MAX_OUTPUT_TOKENS_LIMIT = 32_768;
const maxOutputTokensSchema = z.number().int().min(1).max(MAX_OUTPUT_TOKENS_LIMIT).optional();

export const optionSchemas = {
  summarize: z.object({ length: z.enum(["short", "medium", "long"]).default("short") }),
  translate: z.object({ target: languageSchema.default("en") }),
  reply_draft: z.object({
    tone: z.enum(TONES).default("formal"),
    length: z.enum(LENGTHS).default("short"),
  }),
  classify: z.object({
    labels: z.array(labelSchema).min(2).max(20).optional(),
    /** 분류 기준 (예: "답장이나 조치가 필요하면 중요") */
    criteria: z.string().trim().max(1000).optional(),
    maxOutputTokens: maxOutputTokensSchema,
  }),
  extract: z.object({ maxOutputTokens: maxOutputTokensSchema }),
  proofread: z.object({}),
} satisfies Record<AiActionId, z.ZodObject>;

export type AiActionOptions<A extends AiActionId> = z.infer<(typeof optionSchemas)[A]>;

/** 분류 결과 */
export const classifyResultSchema = z.object({
  label: labelSchema,
  confidence: z.number().min(0).max(1).optional(),
  reason: z.string().max(500).optional(),
});
export type ClassifyResult = z.infer<typeof classifyResultSchema>;

const dateRe = /^\d{4}-\d{2}-\d{2}$/;
const timeRe = /^\d{2}:\d{2}$/;
const wallRe = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;

/** 할 일/일정 추출 결과. 날짜는 소유자 시간대의 벽시계 값이다 */
export const extractItemSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("task"),
    title: z.string().trim().min(1).max(300),
    due: z.string().regex(dateRe).optional(),
    dueTime: z.string().regex(timeRe).optional(),
    notes: z.string().max(2000).optional(),
    priority: z.number().int().min(0).max(4).optional(),
  }),
  z.object({
    type: z.literal("event"),
    title: z.string().trim().min(1).max(300),
    start: z.string().regex(wallRe),
    end: z.string().regex(wallRe).optional(),
    allDay: z.boolean().optional(),
    location: z.string().max(300).optional(),
    notes: z.string().max(2000).optional(),
  }),
]);
export type ExtractItem = z.infer<typeof extractItemSchema>;
export const extractResultSchema = z.object({ items: z.array(extractItemSchema).max(30) });
export type ExtractResult = z.infer<typeof extractResultSchema>;

export interface AiActionDef {
  id: AiActionId;
  title: string;
  description: string;
  kinds: readonly AiTargetKind[];
  /** 구조화 결과면 결과 스키마 이름 */
  structured: "classify" | "extract" | null;
}

export const AI_ACTIONS: Record<AiActionId, AiActionDef> = {
  summarize: {
    id: "summarize",
    title: "요약",
    description: "핵심 내용을 짧게 정리한다",
    kinds: ["mail", "note"],
    structured: null,
  },
  translate: {
    id: "translate",
    title: "번역",
    description: "고른 언어로 옮긴다",
    kinds: ["mail", "note"],
    structured: null,
  },
  reply_draft: {
    id: "reply_draft",
    title: "답장 초안",
    description: "어조와 길이를 골라 답장 초안을 쓴다 (보내지 않는다)",
    kinds: ["mail"],
    structured: null,
  },
  classify: {
    id: "classify",
    title: "분류",
    description: "라벨 목록 중 하나를 고른다",
    kinds: ["mail", "note"],
    structured: "classify",
  },
  extract: {
    id: "extract",
    title: "할 일/일정 추출",
    description: "할 일과 일정을 뽑아 골라서 만든다",
    kinds: ["mail", "note"],
    structured: "extract",
  },
  proofread: {
    id: "proofread",
    title: "교정",
    description: "맞춤법과 문장을 다듬는다 (diff로 확인 후 적용)",
    kinds: ["note"],
    structured: null,
  },
};

export const TONE_LABELS: Record<(typeof TONES)[number], string> = {
  formal: "격식",
  friendly: "친근",
  brief: "간결",
};
export const LENGTH_LABELS: Record<(typeof LENGTHS)[number], string> = {
  short: "짧게",
  medium: "보통",
  long: "길게",
};

export const DEFAULT_CLASSIFY_LABELS = ["업무", "개인", "중요", "광고", "알림"];

/** 실행 요청 (`POST /api/ai-actions/run`) */
export const runRequestSchema = z.object({
  actionId: aiActionIdSchema,
  target: aiTargetSchema,
  options: z.record(z.string(), z.unknown()).default({}),
  /** 캐시를 무시하고 다시 만든다 */
  regenerate: z.boolean().default(false),
});
export type RunRequest = z.input<typeof runRequestSchema>;

/** SSE 이벤트 (`meta` → `delta`* → `result` | `error`) */
export const runMetaSchema = z.object({
  cached: z.boolean(),
  model: z.string(),
  createdAt: z.string(),
  /** 입력 내용의 etag (메모 교정/번역 적용 때 충돌 확인) */
  etag: z.string().nullable(),
  title: z.string(),
});
export type RunMeta = z.infer<typeof runMetaSchema>;

export const runResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string() }),
  z.object({ kind: z.literal("classify"), data: classifyResultSchema }),
  z.object({ kind: z.literal("extract"), data: extractResultSchema }),
]);
export type RunResult = z.infer<typeof runResultSchema>;

export const actionListSchema = z.object({
  items: z.array(
    z.object({
      id: aiActionIdSchema,
      title: z.string(),
      description: z.string(),
      kinds: z.array(z.enum(AI_TARGET_KINDS)),
      structured: z.enum(["classify", "extract"]).nullable(),
    }),
  ),
  available: z.boolean(),
  labels: z.array(z.string()),
  translateTarget: z.string(),
});
export type ActionList = z.infer<typeof actionListSchema>;
