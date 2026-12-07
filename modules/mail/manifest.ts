import { defineModule } from "@desk/module-sdk";
import { z } from "zod";

// mail (SPEC 7.6): 로컬 복제본(읽기) + 원본 서버 반영(상태 변경/발송). ADR 023~025.
export const manifest = defineModule({
  id: "mail",
  name: "메일",
  version: "0.1.0",
  icon: "✉️",
  description: "Gmail/Outlook/IMAP 계정의 메일을 통합 받은편지함으로 읽고 보낸다",
  app: {
    defaultSize: { w: 1180, h: 740 },
    minSize: { w: 720, h: 460 },
    singleton: true,
    mobile: "full",
  },
  widgets: [
    {
      id: "mail.unread",
      name: "안 읽은 메일",
      size: { w: 4, h: 3, minW: 3, minH: 2 },
      refreshSec: 60,
      link: "/app/mail",
    },
  ],
  settings: {
    scope: "system",
    schema: z.object({
      initialMessages: z.number().int().min(50).max(20_000).default(500).meta({
        title: "처음 받을 메일 수 (폴더마다)",
        description: "계정을 처음 동기화할 때 폴더마다 최신 메일을 이만큼 받는다",
      }),
      notifyNew: z
        .boolean()
        .default(true)
        .meta({ title: "새 메일 알림", description: "받은편지함에 새 메일이 오면 알린다" }),
      idle: z.boolean().default(true).meta({
        title: "실시간 수신 (IMAP IDLE)",
        description: "받은편지함 연결을 열어 두고 새 메일을 바로 받는다. 끄면 5분마다 확인한다",
      }),
    }),
  },
  actions: [
    {
      id: "mail.open",
      title: "메일 열기",
      keywords: ["mail", "email", "inbox", "메일", "받은편지함"],
      run: { type: "open-app", appId: "mail" },
    },
    {
      id: "mail.compose",
      title: "새 메일 쓰기",
      keywords: ["compose", "write", "메일 쓰기", "새 메일"],
      run: { type: "open-app", appId: "mail", params: { compose: "new" } },
    },
  ],
  notifications: [
    {
      id: "mail.new",
      name: "새 메일",
      description: "받은편지함에 새 메일이 도착했을 때",
      defaultChannel: "auto",
      defaultEnabled: true,
      rateLimitPerMinute: 20,
    },
    {
      id: "mail.send",
      name: "메일 발송 결과",
      description: "메일을 보냈거나 보내지 못했을 때",
      defaultChannel: "toast",
      defaultEnabled: true,
      rateLimitPerMinute: 30,
    },
  ],
});
