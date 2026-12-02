// 레포의 모든 LLM 호출은 이 패키지를 거친다 (SPEC 7.9). provider 레지스트리와 getModel()은 6단계에서 구현한다.
// AI SDK provider와 벤더 SDK의 import는 이 패키지 안에서만 허용된다 (.oxlintrc.json no-restricted-imports).
export const LLM_PACKAGE_NAME = "@desk/llm";
