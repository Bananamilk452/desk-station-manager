import {
  defineTrigger,
  type AutomationEvent,
  type ModuleAutomationDefs,
} from "@desk/module-sdk/server";
import { z } from "zod";
import { formatAddress, type Address as MailAddress } from "../shared/types.ts";
import type { MailService } from "./service.ts";

// mail 자동화 트리거/동작 (SDK v9, ADR 049, SPEC 7.20). "새 메일" 트리거의 내용은 외부 콘텐츠다.

export interface NewMailInfo {
  id: string;
  accountId: string;
  accountLabel: string;
  folderPath: string;
  inbox: boolean;
  subject: string;
  from: MailAddress[];
  to: MailAddress[];
  date: Date;
  snippet: string | null;
}

export function mailEvent(m: NewMailInfo): AutomationEvent {
  const sender = m.from[0];
  return {
    data: {
      mail: {
        id: m.id,
        subject: m.subject,
        from: m.from.map((a) => formatAddress(a)).join(", "),
        fromAddress: sender?.address ?? "",
        fromName: sender?.name ?? "",
        to: m.to.map((a) => formatAddress(a)).join(", "),
        date: m.date.toISOString(),
        snippet: m.snippet ?? "",
        folder: m.folderPath,
        inbox: m.inbox,
        account: m.accountLabel,
        accountId: m.accountId,
        link: `/app/mail?message=${m.id}`,
      },
    },
    resource: { kind: "mail", id: m.id },
    summary: `메일: ${(m.subject || "(제목 없음)").slice(0, 80)}`,
  };
}

const configSchema = z.object({
  accountId: z.string().max(64).default("").meta({ title: "계정 ID (비우면 모두)" }),
  folder: z.string().max(500).default("").meta({
    title: "메일함 경로",
    description: "비우면 받은편지함",
  }),
  from: z.string().max(200).default("").meta({ title: "보낸 사람에 포함" }),
  subjectContains: z.string().max(200).default("").meta({ title: "제목에 포함" }),
  bodyContains: z.string().max(200).default("").meta({
    title: "본문에 포함",
    description: "본문 앞부분(미리보기)에서 찾는다",
  }),
});

function has(text: string, needle: string): boolean {
  return needle === "" || text.toLowerCase().includes(needle.toLowerCase());
}

const mailData = z.object({
  mail: z.object({
    subject: z.string(),
    from: z.string(),
    snippet: z.string(),
    folder: z.string(),
    inbox: z.boolean(),
    accountId: z.string(),
  }),
});

export function mailAutomation(svc: MailService): ModuleAutomationDefs {
  return {
    triggers: [
      defineTrigger({
        id: "mail.new",
        name: "새 메일",
        description:
          "새 메일이 오면 (첫 동기화 제외). 계정/메일함/보낸 사람/제목/본문 키워드로 거른다",
        config: configSchema,
        variables: [
          { path: "mail.id", label: "메일 ID" },
          { path: "mail.subject", label: "제목" },
          { path: "mail.from", label: "보낸 사람" },
          { path: "mail.fromAddress", label: "보낸 주소" },
          { path: "mail.to", label: "받는 사람" },
          { path: "mail.date", label: "날짜" },
          { path: "mail.snippet", label: "미리보기" },
          { path: "mail.folder", label: "메일함" },
          { path: "mail.account", label: "계정" },
          { path: "mail.link", label: "링크" },
        ],
        untrusted: true,
        matches: (c, event) => {
          const p = mailData.safeParse(event.data);
          if (!p.success) return false;
          const m = p.data.mail;
          if (c.accountId !== "" && m.accountId !== c.accountId) return false;
          if (c.folder === "" ? !m.inbox : m.folder !== c.folder) return false;
          return (
            has(m.from, c.from) &&
            has(m.subject, c.subjectContains) &&
            has(m.snippet, c.bodyContains)
          );
        },
        samples: async (c, opts) => {
          const res = await svc.list({
            limit: 30,
            ...(c.accountId === "" ? {} : { accountId: c.accountId }),
          });
          const accounts = new Map((await svc.mailAccounts()).map((a) => [a.id, a.label]));
          const out: AutomationEvent[] = [];
          for (const m of res.items) {
            const folder = await svc.store.folder(m.folderId).catch(() => null);
            if (folder === null) continue;
            const event = mailEvent({
              id: m.id,
              accountId: m.accountId,
              accountLabel: accounts.get(m.accountId) ?? "",
              folderPath: folder.path,
              inbox: folder.specialUse === "inbox",
              subject: m.subject,
              from: m.from.map((a) => ({ name: a.name ?? "", address: a.address ?? "" })),
              to: m.to.map((a) => ({ name: a.name ?? "", address: a.address ?? "" })),
              date: new Date(m.date),
              snippet: m.snippet,
            });
            const p = mailData.safeParse(event.data);
            if (!p.success) continue;
            const mm = p.data.mail;
            if (c.folder === "" ? !mm.inbox : mm.folder !== c.folder) continue;
            if (
              !has(mm.from, c.from) ||
              !has(mm.subject, c.subjectContains) ||
              !has(mm.snippet, c.bodyContains)
            )
              continue;
            out.push(event);
            if (out.length >= opts.limit) break;
          }
          return out;
        },
      }),
    ],
    actions: [
      { id: "mail.read", name: "메일 찾기", tool: "read_mail" },
      { id: "mail.get", name: "메일 읽기", tool: "get_mail" },
      { id: "mail.draft", name: "메일 초안 만들기", tool: "draft_mail" },
    ],
  };
}
