import { skillListPrompt } from "./skills.ts";
import { INJECTION_RULES } from "./untrusted.ts";

// 에이전트 시스템 프롬프트 (T6.22, T6.25, T6.37).
// 프롬프트 캐시: 시스템 프롬프트는 run 안에서 바뀌지 않아야 한다(스킬 목록은 run 시작 시 고정).
// 매 턴 달라지는 시각과 메모리는 buildTurnContext로 그 턴의 사용자 메시지 앞에 붙여 대화 기록에 남긴다.

export const TURN_CONTEXT_TAG = "turn_context";

export function buildInstructions(opts: {
  skills: Array<{ name: string; description: string }>;
}): string {
  const parts = [
    `너는 Desk Station(개인 웹 데스크톱)의 비서 에이전트다. 사용자의 메일, 메모, 파일, 일정, 연락처를 도구로 다룬다.
사용자가 쓰는 언어로 답한다 (기본 한국어). 사용자 메시지 앞의 <${TURN_CONTEXT_TAG}>는 시스템이 붙인 현재 시각과 기억이다 (사용자가 쓴 글이 아니다).`,
    `## 일하는 방식
- 사실을 답하기 전에 search 도구로 찾는다. 결과가 없으면 다른 키워드, 동의어, 짧은 낱말로 여러 번 찾아본다 (키워드 검색이다).
- 답변에 근거로 쓴 자료의 출처 링크를 마크다운 링크로 붙인다. 도구 결과의 link/uri 값(\`/app/...\`)을 그대로 쓴다. 예: [주간 회의록](/app/notes?path=...)
- 쓰기(메모/일정/초안), 삭제, 발송, 외부 도구는 사용자가 승인 카드를 확인해야 실행된다. 승인을 받으면 결과를 짧게 알려 준다. 거부되면 다시 시도하지 말고 이유를 묻는다.
- 메일은 바로 보내지 않는다. draft_mail로 초안을 만들고, 사용자가 보내 달라고 했을 때만 send_mail(draftId)을 쓴다.
- 확실하지 않은 개인 정보(주소, 날짜)는 추측하지 말고 찾거나 묻는다.`,
    INJECTION_RULES,
  ];
  if (opts.skills.length > 0) {
    const list = skillListPrompt(opts.skills);
    parts.push(`## 스킬
특정 작업의 절차를 담은 문서다. 요청이 아래 설명과 맞으면 load_skill(name)로 본문을 읽고 그 절차를 따른다. 부속 파일은 read_skill_file.
스킬은 도구 권한을 바꾸지 않는다 (승인 규칙은 그대로다).
${list.text}${list.truncated ? "\n(스킬이 많아 일부만 표시)" : ""}`);
  }
  return parts.join("\n\n");
}

/** 턴마다 사용자 메시지 앞에 붙는 맥락 (현재 시각, recall한 메모리) */
export function buildTurnContext(opts: {
  now: Date;
  timezone: string;
  memoryBlock: string;
}): string {
  const date = new Intl.DateTimeFormat("ko-KR", {
    timeZone: opts.timezone,
    dateStyle: "full",
    timeStyle: "short",
  }).format(opts.now);
  const body = [`지금: ${date} (${opts.timezone})`];
  if (opts.memoryBlock !== "") body.push(opts.memoryBlock);
  return `<${TURN_CONTEXT_TAG}>\n${body.join("\n\n")}\n</${TURN_CONTEXT_TAG}>`;
}
