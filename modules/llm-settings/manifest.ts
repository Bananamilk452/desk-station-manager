import { defineModule } from "@desk/module-sdk";

// llm-settings (SPEC 7.9, T6.10~T6.13): provider/모델/단가/용도별 기본 모델/비용 대시보드 화면.
// 데이터와 getModel()은 gateway 코어(`/api/llm`)에 있다 (ADR 034).
export const manifest = defineModule({
  id: "llm-settings",
  name: "LLM 설정",
  version: "0.1.0",
  icon: "🧠",
  description: "LLM provider 연결, 모델과 단가, 용도별 기본 모델, 비용 대시보드",
  app: {
    defaultSize: { w: 1080, h: 720 },
    minSize: { w: 640, h: 460 },
    singleton: true,
    mobile: "full",
  },
  widgets: [
    {
      id: "llm-settings.cost",
      name: "LLM 비용",
      description: "이번 달 합계와 예산",
      size: { w: 3, h: 2, minW: 2, minH: 2 },
      refreshSec: 300,
      link: "/app/llm-settings?tab=usage",
    },
  ],
  actions: [
    {
      id: "llm-settings.open",
      title: "LLM 설정 열기",
      keywords: ["llm", "ai", "model", "provider", "openai", "모델", "비용"],
      run: { type: "open-app", appId: "llm-settings" },
    },
    {
      id: "llm-settings.usage",
      title: "LLM 비용 대시보드",
      keywords: ["llm", "usage", "cost", "비용", "사용량", "예산"],
      run: { type: "open-app", appId: "llm-settings", params: { tab: "usage" } },
    },
  ],
});
