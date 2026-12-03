import { defineModule } from "@desk/module-sdk";
import { DEFAULT_SPOTLIGHT_HOTKEYS, llmSettingsSchema, SPOTLIGHT_HOTKEYS } from "@desk/shared";
import { z } from "zod";
import { DEFAULT_ALLOWLIST, parseCidr } from "../security/ip.ts";

// gateway에 내장된 코어 모듈. 앱은 없고 설정과 알림 카테고리만 선언한다.

export const securityModule = defineModule({
  id: "security",
  name: "보안",
  version: "1.0.0",
  icon: "🔒",
  settings: {
    scope: "system",
    schema: z.object({
      ipAllowlist: z
        .array(z.string().refine((v) => parseCidr(v) !== null, "IP 또는 CIDR 형식이어야 합니다"))
        .min(1)
        .max(100)
        .default([...DEFAULT_ALLOWLIST])
        .meta({
          title: "접속 허용 대역",
          description: "접속을 허용할 IP 대역 (CIDR). 기본은 사설망/루프백",
        }),
    }),
  },
  notifications: [
    {
      id: "security.login_failed",
      name: "로그인 실패 누적",
      description: "로그인 실패가 여러 번 이어지면 알린다",
      defaultChannel: "both",
      defaultEnabled: true,
      rateLimitPerMinute: 4,
    },
    {
      id: "security.recovery_used",
      name: "복구 코드 사용",
      defaultChannel: "both",
      defaultEnabled: true,
    },
  ],
});

export const notificationsModule = defineModule({
  id: "notifications",
  name: "알림",
  version: "1.0.0",
  icon: "🔔",
  settings: {
    scope: "system",
    schema: z.object({
      alwaysBoth: z.boolean().default(false).meta({
        title: "항상 둘 다",
        description: "탭이 열려 있어도 토스트와 Push를 항상 둘 다 보낸다",
      }),
    }),
  },
  notifications: [
    {
      id: "notifications.test",
      name: "테스트 알림",
      defaultChannel: "both",
      defaultEnabled: true,
      rateLimitPerMinute: 10,
    },
  ],
});

export const windowLayoutSchema = z.object({
  appId: z.string().max(64),
  x: z.number(),
  y: z.number(),
  w: z.number().min(100).max(8000),
  h: z.number().min(80).max(8000),
  minimized: z.boolean().default(false),
  maximized: z.boolean().default(false),
  params: z.record(z.string(), z.string()).default({}),
});

export const shellModule = defineModule({
  id: "shell",
  name: "셸",
  version: "1.0.0",
  icon: "🖥️",
  settings: {
    scope: "device",
    schema: z.object({
      theme: z.enum(["system", "light", "dark"]).default("system").meta({ title: "테마" }),
      restoreLayout: z
        .boolean()
        .default(true)
        .meta({ title: "창 배치 복원", description: "다시 열 때 창 배치를 복원" }),
      layout: z.array(windowLayoutSchema).max(30).default([]),
      // T5.13: 스포트라이트 단축키 (설정 > 일반에서 고른다)
      spotlightHotkeys: z
        .array(z.enum(SPOTLIGHT_HOTKEYS))
        .max(SPOTLIGHT_HOTKEYS.length)
        .default(DEFAULT_SPOTLIGHT_HOTKEYS)
        .meta({ title: "스포트라이트 단축키" }),
    }),
    uiSchema: { layout: { "ui:widget": "hidden" } },
  },
});

/** llm 코어 (SPEC 7.9, ADR 034). 설정 화면은 llm-settings 앱이 `/api/llm`으로 직접 그린다 */
export const llmModule = defineModule({
  id: "llm",
  name: "LLM",
  version: "1.0.0",
  icon: "🧠",
  settings: { scope: "system", schema: llmSettingsSchema },
  notifications: [
    {
      id: "llm.budget",
      name: "LLM 예산",
      description: "월 예산의 80%, 100%에 도달했을 때",
      defaultChannel: "both",
      defaultEnabled: true,
      rateLimitPerMinute: 4,
    },
  ],
});

export const CORE_MODULES = [securityModule, notificationsModule, shellModule, llmModule];
