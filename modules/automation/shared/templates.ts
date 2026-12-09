import type { RuleInput } from "@desk/shared";

// 예시 규칙 템플릿 (SPEC 7.20, T12.14). 자동화 앱의 "템플릿에서 만들기"가 쓴다.

export interface RuleTemplate {
  id: string;
  title: string;
  description: string;
  rule: RuleInput;
}

export const RULE_TEMPLATES: RuleTemplate[] = [
  {
    id: "morning-briefing",
    title: "매일 아침 8시 브리핑",
    description:
      "오늘 일정, 오늘 할 일, 안 읽은 메일을 요약해 알림으로 보내고 브리핑 메모에 덧붙인다",
    rule: {
      name: "매일 아침 8시 브리핑",
      description: "오늘 일정/할 일/안 읽은 메일 요약 → 알림 + 메모",
      trigger: {
        type: "automation.schedule",
        config: { mode: "simple", frequency: "daily", time: "08:00" },
      },
      steps: [
        {
          id: "events",
          name: "오늘 일정",
          action: "calendar.list_events",
          input: { from: "{{now.date}}", to: "{{now.date}}" },
        },
        {
          id: "tasks",
          name: "오늘 할 일",
          action: "tasks.list",
          input: { view: "today", limit: 20 },
        },
        {
          id: "mail",
          name: "안 읽은 메일",
          action: "mail.read",
          input: { query: "", limit: 10, unread: true },
        },
        {
          id: "summary",
          name: "브리핑 요약",
          action: "automation.ai",
          input: {
            action: "summarize",
            title: "{{now.date}} 브리핑",
            options: { length: "medium" },
            text: "## 오늘 일정\n{{steps.events}}\n\n## 오늘 할 일\n{{steps.tasks}}\n\n## 안 읽은 메일\n{{steps.mail}}",
          },
        },
        {
          id: "notify",
          name: "알림",
          action: "automation.notify",
          input: {
            title: "{{now.date}} 아침 브리핑",
            body: "{{steps.summary.text}}",
            link: "/app/notes?path=%2FNotes%2F%EB%B8%8C%EB%A6%AC%ED%95%91",
          },
        },
        {
          id: "note",
          name: "브리핑 메모에 덧붙이기",
          action: "notes.append",
          input: {
            path: "브리핑/{{now.date}}.md",
            text: "## {{now.date}} ({{now.weekday}}) 아침 브리핑\n\n{{steps.summary.text}}",
          },
        },
      ],
      allowlist: ["append_note"],
    },
  },
  {
    id: "mail-to-event",
    title: "특정 메일 → 일정 등록 제안",
    description: "제목에 '회의'가 들어간 메일이 오면 일정을 뽑아 등록을 제안한다 (승인해야 만든다)",
    rule: {
      name: "회의 메일 → 일정 등록 제안",
      description: "메일에서 일정을 추출해 승인 알림으로 제안",
      trigger: { type: "mail.new", config: { subjectContains: "회의" } },
      steps: [
        {
          id: "extract",
          name: "일정 추출",
          action: "automation.ai",
          input: { action: "extract", target: { kind: "mail", id: "{{trigger.mail.id}}" } },
        },
        {
          id: "event",
          name: "일정 등록 (제안)",
          action: "calendar.create_event",
          when: "steps.extract.events.0",
          input: {
            title: "{{steps.extract.events.0.title}}",
            start: "{{steps.extract.events.0.start}}",
            end: "{{steps.extract.events.0.end ?? steps.extract.events.0.start}}",
            description: "메일에서 등록: {{trigger.mail.subject}} ({{trigger.mail.from}})",
          },
        },
      ],
      allowlist: [],
    },
  },
  {
    id: "important-mail",
    title: "중요한 메일만 알림",
    description:
      "새 메일을 AI가 '중요/일반'으로 나눠 중요한 메일만 알린다. 알림 설정에서 '새 메일' 알림은 끄고 쓴다",
    rule: {
      name: "중요한 메일만 알림",
      description: "새 메일 → AI 분류 → 중요하면 알림",
      trigger: { type: "mail.new", config: {} },
      steps: [
        {
          id: "classify",
          name: "중요도 분류",
          action: "automation.ai",
          input: {
            action: "classify",
            target: { kind: "mail", id: "{{trigger.mail.id}}" },
            options: {
              labels: ["중요", "일반"],
              criteria:
                "사람이 직접 보냈고 답장, 결정, 기한 안의 조치가 필요하면 중요. 뉴스레터, 광고, 자동 알림, 영수증은 일반.",
            },
          },
        },
        {
          id: "notify",
          name: "알림",
          action: "automation.notify",
          when: "steps.classify.label",
          whenOp: "equals",
          whenValue: "중요",
          input: {
            title: "중요 메일: {{trigger.mail.from}}",
            body: "{{trigger.mail.subject}}\n{{steps.classify.data.reason ?? trigger.mail.snippet}}",
            link: "{{trigger.mail.link}}",
          },
        },
      ],
      allowlist: [],
      limits: { maxRunsPerHour: 60 },
    },
  },
  {
    id: "mail-to-webhook",
    title: "새 메일 → Discord/Slack 알림",
    description:
      "새 메일이 오면 보낸 사람과 제목을 웹훅으로 보낸다 ('보낼 곳' 탭에서 대상을 먼저 등록)",
    rule: {
      name: "새 메일 → 웹훅",
      description: "보낸 사람/제목/미리보기를 등록한 웹훅으로",
      trigger: { type: "mail.new", config: {} },
      steps: [
        {
          id: "send",
          name: "웹훅 보내기",
          action: "automation.send_webhook",
          input: {
            destination: "",
            title: "📧 {{trigger.mail.subject}}",
            message: "{{trigger.mail.from}}\n{{trigger.mail.snippet}}",
            link: "{{trigger.mail.link}}",
          },
        },
      ],
    },
  },
  {
    id: "inbox-file",
    title: "받은 파일 정리 알림",
    description: "/Inbox 폴더에 파일이 생기면 알림을 보낸다",
    rule: {
      name: "Inbox 새 파일 알림",
      trigger: {
        type: "files.changed",
        config: { path: "/Inbox/**", events: ["add"], debounceSec: 10 },
      },
      steps: [
        {
          id: "notify",
          action: "automation.notify",
          input: {
            title: "새 파일: {{trigger.file.name}}",
            body: "{{trigger.file.path}}",
            link: "{{trigger.file.link}}",
          },
        },
      ],
    },
  },
];
