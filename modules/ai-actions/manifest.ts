import { defineModule } from "@desk/module-sdk";
import { z } from "zod";
import { DEFAULT_CLASSIFY_LABELS, LANGUAGES, languageSchema } from "./shared/actions.ts";

// AI 액션 (SPEC 7.17, ADR 045): 메일/메모에서 버튼 한 번으로 쓰는 단발성 LLM 작업.
// 실행기는 gateway 코어(`/api/ai-actions`)이고 이 모듈은 설정과 메일/메모 화면에 넣는 메뉴/결과 화면을 준다.
export const manifest = defineModule({
  id: "ai-actions",
  name: "AI 액션",
  version: "0.1.0",
  icon: "✨",
  description: "메일과 메모에서 요약, 번역, 답장 초안, 분류, 할 일/일정 추출, 교정을 실행한다",
  settings: {
    scope: "system",
    schema: z.object({
      cacheTtlDays: z.number().int().min(1).max(365).default(30).meta({
        title: "결과 캐시 보관 기간 (일)",
        description: "같은 입력이면 LLM을 다시 부르지 않고 저장한 결과를 쓴다",
      }),
      classifyLabels: z
        .array(z.string().trim().min(1).max(40))
        .min(2)
        .max(20)
        .default(DEFAULT_CLASSIFY_LABELS)
        .meta({ title: "분류 라벨", description: "분류 액션이 고를 라벨 목록" }),
      translateTarget: languageSchema.default("en").meta({
        title: "기본 번역 언어",
        description: Object.entries(LANGUAGES)
          .map(([k, v]) => `${k}: ${v}`)
          .join(", "),
      }),
    }),
  },
});

export type AiActionSettings = z.infer<typeof manifest.settings.schema>;
