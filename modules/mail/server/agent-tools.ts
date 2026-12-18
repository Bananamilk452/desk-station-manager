import { aiBlockedResult, type AgentToolDef, type ModuleContext } from "@desk/module-sdk/server";
import { z } from "zod";
import { formatAddress, splitAddresses, type Draft } from "../shared/types.ts";
import type { DraftService } from "./drafts.ts";
import type { IdentityService } from "./identities.ts";
import { escapeHtml, htmlToText } from "./sanitize.ts";
import type { MailService } from "./service.ts";

// mail 에이전트 도구 (T6.30, ADR 029). 발송은 항상 초안을 거친다: draft_mail(write) → send_mail(external, draftId만).
// send_mail 승인 카드에는 실제로 나갈 초안 내용이 들어가고, gateway가 그 해시를 승인 시점에 고정해 실행 직전에 다시 비교한다.

const MAX_BODY_TEXT = 100_000;

/** 그 시간대에서 `YYYY-MM-DD` 0시의 시각 (T15.14). 형식이 틀리면 null */
export function zonedDayStart(ymd: string, tz: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (m === null) return null;
  const guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(guess)) return null;
  // guess(UTC 0시)를 그 시간대 벽시계로 읽은 값과의 차이 = 시간대 오프셋
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(new Date(guess));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  const wall = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return new Date(guess - (wall - guess));
}

/** 그 시간대에서 `YYYY-MM-DD` 다음 날 0시 (그날 끝, 미포함) */
export function zonedDayEnd(ymd: string, tz: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (m === null) return null;
  const next = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1));
  return zonedDayStart(next.toISOString().slice(0, 10), tz);
}

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");

export const readMailInput = z.object({
  query: z
    .string()
    .max(200)
    .default("")
    .describe("제목/보낸 사람/받는 사람/미리보기에 이 글자가 있는 메일"),
  from: z.string().max(200).optional().describe("보낸 사람 이름이나 주소 일부"),
  since: ymd.optional().describe("이 날짜부터 (YYYY-MM-DD, 소유자 시간대)"),
  until: ymd.optional().describe("이 날짜까지 (포함)"),
  folder: z
    .enum(["inbox", "sent", "archive", "all"])
    .default("inbox")
    .describe("inbox 받은편지함, sent 보낸편지함, archive 보관함, all 휴지통/스팸 제외 전부"),
  limit: z.number().int().min(1).max(20).default(10),
  unread: z.boolean().default(false).describe("안 읽은 메일만"),
});

export const READ_MAIL_DESCRIPTION =
  "메일을 찾아 제목/보낸 사람/날짜/미리보기를 돌려준다. 기본은 받은편지함이고 폴더, 보낸 사람, 기간, 안 읽음으로 좁힌다";

const getMailInput = z.object({ id: z.uuid() });
const sendMailInput = z.object({ draftId: z.uuid() });

const addressList = z.array(z.string().min(3).max(400)).max(50);

export const draftMailInput = z.object({
  draftId: z.uuid().optional().describe("고칠 초안 ID. 없으면 새 초안을 만든다"),
  mode: z.enum(["new", "reply", "replyAll", "forward"]).default("new"),
  sourceMessageId: z
    .uuid()
    .optional()
    .describe("답장/전달할 메일 ID (read_mail/get_mail 결과의 id)"),
  to: addressList.optional().describe('받는 사람 ("이름 <a@b.com>" 또는 주소)'),
  cc: addressList.optional(),
  bcc: addressList.optional(),
  subject: z.string().max(998).optional(),
  body: z.string().max(MAX_BODY_TEXT).optional().describe("본문 (일반 텍스트, 빈 줄로 문단 구분)"),
  attachments: z
    .array(z.string().min(1).max(4096))
    .max(10)
    .optional()
    .describe("첨부할 파일 경로 (파일 볼륨 기준, 예: /Docs/보고서.pdf)"),
  identityId: z.uuid().optional().describe("보내는 주소(Identity) ID. 없으면 기본값"),
});
export type DraftMailInput = z.infer<typeof draftMailInput>;

/** 일반 텍스트 본문 → 초안 HTML 문단 */
export function bodyToHtml(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

function parseAddresses(list: string[] | undefined, field: string) {
  if (list === undefined) return undefined;
  const { valid, invalid } = splitAddresses(list.join(", "));
  if (invalid.length > 0)
    throw new Error(`${field} 주소 형식이 올바르지 않습니다: ${invalid.join(", ")}`);
  return valid;
}

const fmt = (xs: Array<{ name: string; address: string }>) => xs.map(formatAddress).join(", ");

function draftFields(d: Draft, from: string): Array<{ label: string; value: string }> {
  return [
    { label: "보내는 사람", value: from },
    { label: "받는 사람", value: fmt(d.to) || "(없음)" },
    ...(d.cc.length > 0 ? [{ label: "참조", value: fmt(d.cc) }] : []),
    ...(d.bcc.length > 0 ? [{ label: "숨은 참조", value: fmt(d.bcc) }] : []),
    { label: "제목", value: d.subject || "(제목 없음)" },
    ...(d.attachments.length > 0
      ? [{ label: "첨부", value: d.attachments.map((a) => a.name).join(", ") }]
      : []),
  ];
}

export function mailAgentTools(
  ctx: ModuleContext,
  s: { svc: MailService; ids: IdentityService; drafts: DraftService },
): AgentToolDef[] {
  const fromLabel = async (identityId: string | null | undefined) => {
    const row =
      identityId === undefined || identityId === null
        ? await s.ids.defaultRow()
        : await s.ids.row(identityId);
    if (row === null) return "(보내는 주소 없음)";
    return formatAddress({ name: row.displayName, address: row.address });
  };

  const getMail: AgentToolDef<typeof getMailInput> = {
    name: "get_mail",
    description:
      "메일 한 통의 본문(텍스트)과 보낸 사람/받는 사람/첨부 목록을 읽는다. id는 read_mail 결과의 id",
    risk: "read",
    untrusted: true,
    input: getMailInput,
    execute: async (input) => {
      // 🔒 T10.18: AI 금지 폴더의 메일은 본문을 읽지 않는다
      if (!(await ctx.aiPolicy.check({ kind: "mail", id: input.id })).allowed)
        return { id: input.id, ...aiBlockedResult("메일") };
      const { row, parsed } = await s.svc.parsed(input.id);
      const text =
        parsed.text.length > 30_000 ? `${parsed.text.slice(0, 30_000)}\n…(잘림)` : parsed.text;
      return {
        id: row.id,
        subject: parsed.subject,
        from: parsed.from,
        to: parsed.to,
        cc: parsed.cc,
        date: parsed.date,
        attachments: parsed.attachments.map((a) => ({
          name: a.filename ?? "(이름 없음)",
          size: a.size,
        })),
        link: `/app/mail?message=${row.id}`,
        text,
      };
    },
  };

  const draftMail: AgentToolDef<typeof draftMailInput> = {
    name: "draft_mail",
    description:
      "메일 초안을 만들거나 고친다 (새 메일, 답장, 전체 답장, 전달). 보내지는 않는다. 첨부는 파일 볼륨 경로만 쓸 수 있다",
    risk: "write",
    input: draftMailInput,
    preview: async (input) => {
      const to = parseAddresses(input.to, "받는 사람");
      const cc = parseAddresses(input.cc, "참조");
      const fields: Array<{ label: string; value: string }> = [
        {
          label: "종류",
          value: input.draftId === undefined ? `새 초안 (${input.mode})` : "초안 수정",
        },
        { label: "보내는 사람", value: await fromLabel(input.identityId) },
      ];
      if (to !== undefined)
        fields.push({ label: "받는 사람", value: to.map(formatAddress).join(", ") });
      if (cc !== undefined && cc.length > 0)
        fields.push({ label: "참조", value: cc.map(formatAddress).join(", ") });
      if (input.subject !== undefined) fields.push({ label: "제목", value: input.subject });
      if (input.attachments !== undefined && input.attachments.length > 0)
        fields.push({ label: "첨부", value: input.attachments.join(", ") });
      return {
        title: input.draftId === undefined ? "메일 초안 만들기" : "메일 초안 고치기",
        summary: "초안만 저장합니다. 보내려면 따로 승인해야 합니다.",
        fields,
        ...(input.body === undefined ? {} : { diff: input.body }),
      };
    },
    execute: async (input) => {
      const to = parseAddresses(input.to, "받는 사람");
      const cc = parseAddresses(input.cc, "참조");
      const bcc = parseAddresses(input.bcc, "숨은 참조");
      let draft: Draft;
      let html: string | undefined;
      if (input.draftId === undefined) {
        draft = await s.drafts.create({
          mode: input.mode,
          sourceMessageId: input.sourceMessageId,
          to,
        });
        // 새 초안의 빈 첫 문단(서명/인용 앞)을 본문으로 바꾼다
        if (input.body !== undefined)
          html = bodyToHtml(input.body) + draft.html.replace(/^<p><\/p>/, "");
      } else {
        draft = await s.drafts.get(input.draftId);
        if (input.body !== undefined) html = bodyToHtml(input.body);
      }
      draft = await s.drafts.patch(draft.id, {
        ...(input.identityId === undefined ? {} : { identityId: input.identityId }),
        ...(to === undefined || input.draftId === undefined ? {} : { to }),
        ...(cc === undefined ? {} : { cc }),
        ...(bcc === undefined ? {} : { bcc }),
        ...(input.subject === undefined ? {} : { subject: input.subject }),
        ...(html === undefined ? {} : { html }),
      });
      for (const p of input.attachments ?? []) draft = await s.drafts.addFile(draft.id, p);
      await ctx.audit({ action: "agent.draft", target: draft.id });
      return {
        draftId: draft.id,
        subject: draft.subject,
        to: draft.to.map(formatAddress),
        attachments: draft.attachments.map((a) => a.name),
        link: `/app/mail?draft=${draft.id}`,
      };
    },
  };

  const sendMail: AgentToolDef<typeof sendMailInput> = {
    name: "send_mail",
    description:
      "저장된 초안을 보낸다. 입력은 draftId뿐이다. 사용자가 승인 카드에서 초안 내용을 확인하고 본인 확인을 해야 실행된다",
    risk: "external",
    input: sendMailInput,
    preview: async (input) => {
      const d = await s.drafts.get(input.draftId);
      return {
        title: "메일 보내기",
        summary: "아래 초안을 실제로 보냅니다. 승인 뒤 초안이 바뀌면 보내지 않습니다.",
        fields: draftFields(d, await fromLabel(d.identityId)),
        diff: htmlToText(d.html).slice(0, 20_000),
        links: [{ label: "메일 앱에서 초안 열기", uri: `/app/mail?draft=${d.id}` }],
      };
    },
    execute: async (input) => {
      const res = await s.drafts.send(input.draftId);
      await ctx.audit({ action: "agent.send", target: input.draftId, meta: { via: res.via } });
      return { sent: true, via: res.via, savedToSent: res.savedToSent };
    },
  };

  return [getMail, draftMail, sendMail] as AgentToolDef[];
}
