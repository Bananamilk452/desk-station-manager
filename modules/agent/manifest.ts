import { defineModule } from "@desk/module-sdk";
import { z } from "zod";

// agent (SPEC 7.10, ADR 029~033, 035). 실행 루프/승인/스킬/MCP/메모리는 gateway 코어(`/api/agent`)가 하고,
// 이 모듈은 화면과 설정, 알림 카테고리를 맡는다 (accounts와 같은 구성, ADR 017).
export const manifest = defineModule({
  id: "agent",
  name: "에이전트",
  version: "0.1.0",
  icon: "🤖",
  description: "메일·메모·일정·문서를 다루는 AI 에이전트. 쓰기/발송은 승인 후 실행",
  app: {
    defaultSize: { w: 1100, h: 760 },
    minSize: { w: 640, h: 480 },
    singleton: true,
    mobile: "full",
  },
  // 모듈 SDK v10: PWA 공유 타깃 (ADR 052). 저장(새 대화 시작)은 실행 루프가 있는 gateway 코어가 한다
  shareTargets: [
    {
      id: "agent.chat",
      name: "에이전트",
      description: "새 대화의 첫 메시지로 보낸다. 공유 내용은 외부 콘텐츠로 다룬다",
      accepts: {
        text: true,
        url: true,
        files: { accept: ["*/*"], maxBytes: 20 * 1024 * 1024, maxCount: 5 },
      },
    },
  ],
  widgets: [
    {
      id: "agent.status",
      name: "에이전트 작업",
      description: "실행 중인 작업과 승인 대기",
      size: { w: 4, h: 2, minW: 3, minH: 2 },
      refreshSec: 30,
      link: "/app/agent",
    },
  ],
  settings: {
    scope: "system",
    schema: z.object({
      maxSteps: z.number().int().min(1).max(100).default(20).meta({
        title: "최대 스텝 수",
        description: "한 번의 요청에서 모델이 도구를 부르며 반복할 수 있는 횟수",
      }),
      maxDurationSec: z.number().int().min(30).max(3600).default(600).meta({
        title: "최대 실행 시간 (초)",
        description: "승인 대기 시간은 빼고 잰다",
      }),
      maxTokensPerRun: z.number().int().min(1000).max(5_000_000).default(300_000).meta({
        title: "대화당 토큰 예산",
        description: "입력 + 출력 토큰 합계가 이를 넘으면 멈춘다",
      }),
      maxMcpCallsPerRun: z.number().int().min(1).max(500).default(30).meta({
        title: "대화당 MCP 도구 호출 수",
      }),
      // T15.5, T15.7
      agentProfile: z.string().max(2000).default("").meta({
        title: "내 소개",
        description:
          "에이전트가 항상 참고할 내용 (이름, 하는 일, 자주 연락하는 사람, 선호하는 방식). 모든 대화의 시스템 프롬프트에 들어간다",
      }),
      reasoning: z
        .enum(["provider-default", "none", "minimal", "low", "medium", "high", "xhigh", "max"])
        .default("provider-default")
        .meta({
          title: "추론 강도",
          description:
            "추론(생각) 모델이 답하기 전에 얼마나 생각할지. 높을수록 느리고 비용이 늘어난다. provider-default는 모델 기본값",
        }),
      compactAtTokens: z.number().int().min(0).max(1_000_000).default(60_000).meta({
        title: "대화 요약 기준 (토큰)",
        description:
          "대화가 이 크기(추정)를 넘으면 앞부분을 요약해 보낸다. 원문 기록은 그대로 남는다. 0이면 요약하지 않는다",
      }),
      skillsOff: z.array(z.string().max(64)).max(500).default([]),
      skillsOn: z.array(z.string().max(64)).max(500).default([]),
      memoryEnabled: z.boolean().default(true).meta({ title: "장기 메모리" }),
      memoryAutoRetain: z.boolean().default(true).meta({
        title: "자동 저장",
        description: "대화가 끝나면 사용자 발화/답변/도구 호출 요약을 메모리에 저장한다",
      }),
      memoryRetainToolResults: z.boolean().default(false).meta({
        title: "도구 결과 원문 저장",
        description: "메일 본문/파일 내용 같은 도구 결과도 저장한다 (기본 끔)",
      }),
      memoryExcludeModules: z.array(z.string().max(32)).max(50).default([]).meta({
        title: "저장 제외 모듈",
        description: "이 모듈의 도구를 쓴 대화는 저장하지 않는다 (예: mail)",
      }),
      memoryRecallTokens: z.number().int().min(200).max(8000).default(2000).meta({
        title: "recall 토큰 예산",
      }),
      // 웹 검색 (ADR 061)
      webSearchBackend: z.enum(["off", "searxng", "exa"]).default("off").meta({
        title: "웹 검색",
        description:
          "searxng: 직접 운영(compose websearch 프로필), exa: Exa API(키 필요, Starter 플랜 월 $10 무료 크레딧)",
      }),
      exaApiKey: z.string().trim().min(1).max(256).optional().meta({ title: "Exa API 키" }),
    }),
    secrets: ["exaApiKey"],
    uiSchema: {
      skillsOff: { "ui:widget": "hidden" },
      skillsOn: { "ui:widget": "hidden" },
      agentProfile: { "ui:widget": "textarea", "ui:options": { rows: 6 } },
    },
  },
  actions: [
    {
      id: "agent.open",
      title: "에이전트 열기",
      keywords: ["agent", "ai", "assistant", "에이전트", "비서"],
      run: { type: "open-app", appId: "agent" },
    },
  ],
  notifications: [
    {
      id: "agent.completed",
      name: "에이전트 작업 완료",
      description: "에이전트가 요청을 끝냈거나 실패했을 때",
      defaultChannel: "auto",
      defaultEnabled: true,
      rateLimitPerMinute: 20,
    },
    {
      id: "agent.approval",
      name: "에이전트 승인 요청",
      description: "에이전트가 쓰기/발송/삭제를 하려고 승인을 기다릴 때",
      defaultChannel: "auto",
      defaultEnabled: true,
      rateLimitPerMinute: 30,
    },
    {
      id: "agent.mcp_changed",
      name: "MCP 도구 변경",
      description: "MCP 서버의 도구 목록이 바뀌어 다시 승인해야 할 때",
      defaultChannel: "auto",
      defaultEnabled: true,
      rateLimitPerMinute: 10,
    },
  ],
});
