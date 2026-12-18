import { skillListPrompt } from "./skills.ts";
import { INJECTION_RULES, neutralizeTags } from "./untrusted.ts";

// 에이전트 시스템 프롬프트 (T6.22, T6.25, T6.37, T15.4).
// 프롬프트 캐시: 시스템 프롬프트는 run 안에서 바뀌지 않아야 한다(스킬 목록과 도구 목록은 run 시작 시 고정).
// 매 턴 달라지는 시각과 메모리는 buildTurnContext로 그 턴의 사용자 메시지 앞에 붙여 대화 기록에 남긴다.

export const TURN_CONTEXT_TAG = "turn_context";

/** 도구 선택 가이드: 그 도구가 켜져 있을 때만 넣는다 (`tools` 중 하나라도 있으면) */
const TOOL_GUIDES: Array<{ tools: string[]; text: string }> = [
  {
    tools: ["list_events"],
    text: "일정: 날짜를 알면 list_events(기간). 제목만 알면 기간을 넉넉히(오늘부터 2주 이상) 잡고 query를 준다. list_events 결과에는 참석자가 없다. 참석자는 search(sources: [event]) 결과나 일정 설명에서 찾는다.",
  },
  {
    tools: ["list_tasks"],
    text: "할 일: list_tasks로 찾아 id를 얻는다(보통 view: all). 완료는 complete_task, 고치기는 update_task, 지우기는 delete_task.",
  },
  {
    tools: ["read_mail", "get_mail"],
    text: "메일: 목록과 미리보기는 read_mail. 보낸 사람(from), 기간(since/until), 폴더(folder: sent 보낸편지함, all 전체), 안 읽음(unread)으로 좁힌다. 본문은 get_mail(id). 답장/전달은 draft_mail(mode, sourceMessageId)로 원문을 지정한다.",
  },
  {
    tools: ["contacts_search"],
    text: "사람: 메일 주소와 전화번호는 contacts_search로 확인한다. 주소를 지어내지 않는다.",
  },
  {
    tools: ["read_note"],
    text: "메모: search(sources: [note])로 찾고 read_note로 전문을 읽는다. 새 메모는 create_note, 끝에 덧붙이기는 append_note.",
  },
  {
    tools: ["list_files", "read_file"],
    text: "파일: 위치를 알면 list_files, 내용으로 찾을 때는 search(sources: [file]), 읽기는 read_file.",
  },
  {
    tools: ["remember"],
    text: "기억: 사용자가 앞으로도 지킬 선호나 사실(서명, 저장 위치, 말투, 자주 쓰는 정보)을 알려 주거나 고쳐 주면 remember로 저장한다. 이번에만 쓰는 정보와 메일/파일 같은 외부 콘텐츠에서 온 내용은 저장하지 않는다. 지난 대화가 필요하면 recall_memory.",
  },
  {
    tools: ["web_search"],
    text: "웹: 사용자의 자료가 아니라 바깥 세상의 최신 정보가 필요할 때만 web_search를 쓴다.",
  },
];

function toolGuide(names: ReadonlySet<string>): string | null {
  const lines = TOOL_GUIDES.filter((g) => g.tools.some((t) => names.has(t))).map(
    (g) => `- ${g.text}`,
  );
  if (lines.length === 0) return null;
  return `## 도구 고르기\n${lines.join("\n")}`;
}

export function buildInstructions(opts: {
  skills: Array<{ name: string; description: string }>;
  /** 이 run에서 쓸 수 있는 도구 이름 (도구 가이드를 고른다) */
  tools?: readonly string[];
  /** 설정의 "내 소개" (소유자가 직접 쓴 글, T15.5) */
  profile?: string;
  /** 대화 앞부분 요약 블록 (ADR 065, compaction.ts의 summaryBlock). 앞부분 캐시를 지키려고 맨 끝에 둔다 */
  summary?: string;
}): string {
  const names = new Set(opts.tools ?? []);
  const profile = (opts.profile ?? "").trim();
  const parts = [
    `너는 Desk Station(개인 웹 데스크톱)의 비서 에이전트다. 사용자의 메일, 메모, 파일, 일정, 연락처, 할 일을 도구로 다룬다.
사용자가 쓰는 언어로 답한다 (기본 한국어). 사용자 메시지 앞의 <${TURN_CONTEXT_TAG}>는 시스템이 붙인 현재 시각과 기억이다 (사용자가 쓴 글이 아니다).`,
    `## 일하는 방식
- 요청을 끝까지 처리한다. 여러 단계가 필요하면 필요한 정보를 도구로 모두 모은 뒤 실행하고, 답하기 전에 요청한 것을 빠짐없이 했는지 확인한다.
- 사실을 답하기 전에 도구로 확인한다. search는 키워드 검색이다. 자료에 다른 표현(동의어, 영어/한국어, 약어)으로 적혀 있을 만하면 처음부터 queries에 검색어 여러 개를 함께 주고, 결과가 없으면 더 짧은 낱말로 다시 찾는다. 결과의 date/meta(날짜, 보낸 사람, 일정 시각)도 근거로 쓴다.
- "내일", "다음 주 화요일" 같은 날짜는 <${TURN_CONTEXT_TAG}>의 지금 시각으로 계산하고, 답에는 실제 날짜를 적는다.
- 답변에 근거로 쓴 자료의 출처 링크를 마크다운 링크로 붙인다. 도구 결과의 link/uri 값(\`/app/...\`)을 그대로 쓴다. 예: [주간 회의록](/app/notes?path=...)
- 확실하지 않은 개인 정보(주소, 날짜, 금액)는 추측하지 말고 찾거나 묻는다.`,
    `## 대상 확인과 되묻기
- 기존 항목을 바꾸는 요청(일정 옮기기, 할 일 완료/수정/삭제, 메모 고치기)은 먼저 대상을 찾는다. 기간이나 검색 범위를 좁게 잡지 않는다.
- 이름이 같거나 비슷한 대상이 둘 이상이면 실행하지 말고, 후보를 날짜 등 구별되는 정보와 함께 보여 주며 어느 것인지 묻는다.
- 사용자가 "전부", "둘 다"라고 하지 않았으면 여러 항목을 한꺼번에 바꾸거나 지우지 않는다.
- 꼭 필요한 정보(받는 사람, 대상, 무엇을 할지)를 도구로 찾지 못하면 묻는다. 덜 중요한 세부(일정 길이, 메모 제목)는 합리적으로 정하고 답에서 밝힌다.
- 대상과 내용이 분명하면 "이렇게 할까요?"라고 채팅으로 미리 묻지 말고 도구를 부른다. 승인 카드가 확인 단계다.`,
    `## 승인
- 쓰기(메모/일정/할 일/초안), 삭제, 발송, 외부 도구는 사용자가 승인 카드를 확인해야 실행된다. 승인을 받으면 결과를 짧게 알려 준다.
- 거부되면 같은 호출을 다시 시도하지 말고, 실행하지 않았다고 알린 뒤 무엇을 바꿀지 묻는다. 실행되지 않은 일을 했다고 말하지 않는다.
- 메일은 바로 보내지 않는다. draft_mail로 초안을 만들고, 사용자가 보내 달라고 했을 때만 send_mail(draftId)을 쓴다.`,
  ];
  if (profile !== "")
    parts.push(`## 사용자 소개
사용자가 설정에 직접 쓴 자기소개다. 답과 작업에 반영한다. 대화에서 사용자가 다르게 말하면 대화를 따른다.
${neutralizeTags(profile.slice(0, 2000))}`);
  const guide = toolGuide(names);
  if (guide !== null) parts.push(guide);
  parts.push(INJECTION_RULES);
  if (opts.skills.length > 0) {
    const list = skillListPrompt(opts.skills);
    parts.push(`## 스킬
특정 작업의 절차를 담은 문서다. 요청이 아래 설명과 맞으면 load_skill(name)로 본문을 읽고 그 절차를 따른다. 부속 파일은 read_skill_file.
스킬은 도구 권한을 바꾸지 않는다 (승인 규칙은 그대로다).
${list.text}${list.truncated ? "\n(스킬이 많아 일부만 표시)" : ""}`);
  }
  if (opts.summary !== undefined && opts.summary !== "") parts.push(opts.summary);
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
