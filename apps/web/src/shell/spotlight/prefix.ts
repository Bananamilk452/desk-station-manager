// 스포트라이트 접두사 (SPEC 7.8): (없음) 통합 검색 / `>` 액션 / `?` 에이전트 / `=` 계산 / `!` 터미널 / `@` 연락처

export type SpotlightMode = "all" | "action" | "agent" | "calc" | "terminal" | "contact";

export interface ParsedInput {
  mode: SpotlightMode;
  /** 접두사를 뗀 나머지 (앞뒤 공백 제거) */
  text: string;
}

const PREFIXES: Record<string, SpotlightMode> = {
  ">": "action",
  "?": "agent",
  "=": "calc",
  "!": "terminal",
  "@": "contact",
};

export function parseInput(raw: string): ParsedInput {
  const s = raw.trimStart();
  const mode = PREFIXES[s.charAt(0)];
  if (mode === undefined) return { mode: "all", text: s.trim() };
  return { mode, text: s.slice(1).trim() };
}

export const MODE_HINTS: Array<{ prefix: string; mode: SpotlightMode; label: string }> = [
  { prefix: ">", mode: "action", label: "액션 실행" },
  { prefix: "=", mode: "calc", label: "계산" },
  { prefix: "@", mode: "contact", label: "연락처" },
  { prefix: "?", mode: "agent", label: "에이전트에게 질문" },
  { prefix: "!", mode: "terminal", label: "터미널 명령 (확인 후 실행)" },
];
