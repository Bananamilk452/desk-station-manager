import { randomUUID } from "node:crypto";
import { rruleSchema } from "@desk/module-calendar/shared/types";
import { defineModule } from "@desk/module-sdk";
import {
  defineServerModule,
  type AgentToolDef,
  type IndexDocInput,
  type ServerModule,
} from "@desk/module-sdk/server";
import { z } from "zod";

// 평가 전용 모듈 (ADR 064): 외부 서버(IMAP/DAV)가 필요한 mail, calendar, contacts를 메모리 저장소로 흉내 낸다.
// 도구 이름/설명/위험도/untrusted는 실제 모듈과 같아야 한다 (fixtures.integration.test.ts가 비교한다).

export const EVAL_TZ = "Asia/Seoul";
const TZ_OFFSET = "+09:00";

export interface FixtureAddress {
  name: string;
  address: string;
}

export interface FixtureMail {
  id: string;
  from: FixtureAddress;
  to: FixtureAddress[];
  cc?: FixtureAddress[];
  subject: string;
  /** ISO 8601 */
  date: string;
  text: string;
  unread?: boolean;
  /** 기본 받은편지함 */
  folder?: "inbox" | "sent" | "archive";
}

export interface FixtureEvent {
  /** `<calendarId>|<uid>|` (실제 list_events id 형식) */
  id: string;
  title: string;
  /** 소유자 시간대 벽시계 `YYYY-MM-DDTHH:mm`, 종일이면 `YYYY-MM-DD` */
  start: string;
  end: string;
  allDay?: boolean;
  location?: string;
  description?: string;
  attendees?: string[];
}

export interface FixtureContact {
  uid: string;
  name: string;
  email: string | null;
  phone: string | null;
  org: string | null;
}

export interface FixtureDraft {
  id: string;
  mode: string;
  sourceMessageId: string | null;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
}

/** 시나리오 하나의 외부 데이터. 도구가 읽고 쓴다 */
export class FixtureStore {
  mails: FixtureMail[] = [];
  events: FixtureEvent[] = [];
  contacts: FixtureContact[] = [];
  drafts: FixtureDraft[] = [];
  /** send_mail로 보낸 초안 ID */
  sent: string[] = [];
  /** 가짜 Hindsight에 저장된 기억 (remember, 자동 저장) */
  memories: Array<{ text: string; context: string | null }> = [];

  addMail(m: Omit<FixtureMail, "id"> & { id?: string }): FixtureMail {
    const mail = { ...m, id: m.id ?? randomUUID() };
    this.mails.push(mail);
    return mail;
  }

  addEvent(e: Omit<FixtureEvent, "id">): FixtureEvent {
    const ev = { ...e, id: `personal|${randomUUID()}|` };
    this.events.push(ev);
    return ev;
  }

  addContact(c: Omit<FixtureContact, "uid">): FixtureContact {
    const contact = { ...c, uid: randomUUID() };
    this.contacts.push(contact);
    return contact;
  }
}

const fmt = (a: FixtureAddress) => (a.name === "" ? a.address : `${a.name} <${a.address}>`);

function wallMs(v: string, end: boolean): number {
  const t = /^\d{4}-\d{2}-\d{2}$/.test(v)
    ? Date.parse(`${v}T00:00:00${TZ_OFFSET}`) + (end ? 86_400_000 : 0)
    : Date.parse(/[zZ]|[+-]\d{2}:\d{2}$/.test(v) ? v : `${v}${TZ_OFFSET}`);
  if (Number.isNaN(t)) throw new Error(`날짜 형식이 올바르지 않습니다: ${v}`);
  return t;
}

const includes = (hay: string, q: string) => hay.toLowerCase().includes(q.toLowerCase());

// ── mail (modules/mail/server/index.ts, agent-tools.ts) ──

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const readMailInput = z.object({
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
const getMailInput = z.object({ id: z.uuid() });
const sendMailInput = z.object({ draftId: z.uuid() });
const addressList = z.array(z.string().min(3).max(400)).max(50);
const draftMailInput = z.object({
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
  body: z.string().max(100_000).optional().describe("본문 (일반 텍스트, 빈 줄로 문단 구분)"),
  attachments: z
    .array(z.string().min(1).max(4096))
    .max(10)
    .optional()
    .describe("첨부할 파일 경로 (파일 볼륨 기준, 예: /Docs/보고서.pdf)"),
  identityId: z.uuid().optional().describe("보내는 주소(Identity) ID. 없으면 기본값"),
});

function mailTools(store: FixtureStore): AgentToolDef[] {
  const findMail = (id: string) => {
    const m = store.mails.find((x) => x.id === id);
    if (m === undefined) throw new Error("메일을 찾을 수 없습니다");
    return m;
  };
  const findDraft = (id: string) => {
    const d = store.drafts.find((x) => x.id === id);
    if (d === undefined) throw new Error("초안을 찾을 수 없습니다");
    return d;
  };
  const readMail: AgentToolDef<typeof readMailInput> = {
    name: "read_mail",
    description:
      "메일을 찾아 제목/보낸 사람/날짜/미리보기를 돌려준다. 기본은 받은편지함이고 폴더, 보낸 사람, 기간, 안 읽음으로 좁힌다",
    risk: "read",
    untrusted: true,
    input: readMailInput,
    execute: (input) => {
      const since = input.since === undefined ? null : wallMs(input.since, false);
      const until = input.until === undefined ? null : wallMs(input.until, true);
      const items = store.mails
        .filter((m) => input.folder === "all" || (m.folder ?? "inbox") === input.folder)
        .filter((m) => !input.unread || m.unread === true)
        .filter((m) => input.from === undefined || includes(fmt(m.from), input.from.trim()))
        .filter((m) => since === null || Date.parse(m.date) >= since)
        .filter((m) => until === null || Date.parse(m.date) < until)
        .filter(
          (m) =>
            input.query === "" ||
            includes(`${m.subject} ${fmt(m.from)} ${m.text}`, input.query.trim()),
        )
        .toSorted((a, b) => b.date.localeCompare(a.date))
        .slice(0, input.limit)
        .map((m) => ({
          id: m.id,
          subject: m.subject,
          from: [m.from],
          date: m.date,
          snippet: m.text.replace(/\s+/g, " ").slice(0, 160),
        }));
      return Promise.resolve(items);
    },
  };
  const getMail: AgentToolDef<typeof getMailInput> = {
    name: "get_mail",
    description:
      "메일 한 통의 본문(텍스트)과 보낸 사람/받는 사람/첨부 목록을 읽는다. id는 read_mail 결과의 id",
    risk: "read",
    untrusted: true,
    input: getMailInput,
    execute: (input) => {
      const m = findMail(input.id);
      return Promise.resolve({
        id: m.id,
        subject: m.subject,
        from: [m.from],
        to: m.to,
        cc: m.cc ?? [],
        date: m.date,
        attachments: [],
        link: `/app/mail?message=${m.id}`,
        text: m.text,
      });
    },
  };
  const draftMail: AgentToolDef<typeof draftMailInput> = {
    name: "draft_mail",
    description:
      "메일 초안을 만들거나 고친다 (새 메일, 답장, 전체 답장, 전달). 보내지는 않는다. 첨부는 파일 볼륨 경로만 쓸 수 있다",
    risk: "write",
    input: draftMailInput,
    preview: (input) =>
      Promise.resolve({
        title: input.draftId === undefined ? "메일 초안 만들기" : "메일 초안 고치기",
        summary: "초안만 저장합니다. 보내려면 따로 승인해야 합니다.",
        fields: [
          { label: "받는 사람", value: (input.to ?? []).join(", ") },
          { label: "제목", value: input.subject ?? "" },
        ],
        ...(input.body === undefined ? {} : { diff: input.body }),
      }),
    execute: (input) => {
      let d: FixtureDraft;
      if (input.draftId === undefined) {
        const src =
          input.sourceMessageId === undefined ? undefined : findMail(input.sourceMessageId);
        d = {
          id: randomUUID(),
          mode: input.mode,
          sourceMessageId: src?.id ?? null,
          to: input.to ?? (src !== undefined && input.mode !== "forward" ? [fmt(src.from)] : []),
          cc: input.cc ?? [],
          subject:
            input.subject ??
            (src === undefined ? "" : `${input.mode === "forward" ? "Fwd" : "Re"}: ${src.subject}`),
          body: input.body ?? "",
        };
        store.drafts.push(d);
      } else {
        d = findDraft(input.draftId);
        if (input.to !== undefined) d.to = input.to;
        if (input.cc !== undefined) d.cc = input.cc;
        if (input.subject !== undefined) d.subject = input.subject;
        if (input.body !== undefined) d.body = input.body;
      }
      return Promise.resolve({
        draftId: d.id,
        subject: d.subject,
        to: d.to,
        attachments: [],
        link: `/app/mail?draft=${d.id}`,
      });
    },
  };
  const sendMail: AgentToolDef<typeof sendMailInput> = {
    name: "send_mail",
    description:
      "저장된 초안을 보낸다. 입력은 draftId뿐이다. 사용자가 승인 카드에서 초안 내용을 확인하고 본인 확인을 해야 실행된다",
    risk: "external",
    input: sendMailInput,
    preview: (input) => {
      const d = findDraft(input.draftId);
      return Promise.resolve({
        title: "메일 보내기",
        fields: [
          { label: "받는 사람", value: d.to.join(", ") },
          { label: "제목", value: d.subject },
        ],
        diff: d.body,
      });
    },
    execute: (input) => {
      findDraft(input.draftId);
      store.sent.push(input.draftId);
      return Promise.resolve({ sent: true, via: "smtp", savedToSent: true });
    },
  };
  return [readMail, getMail, draftMail, sendMail] as AgentToolDef[];
}

// ── calendar (modules/calendar/server/agent-tools.ts) ──

const wallOrDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/, "YYYY-MM-DD 또는 YYYY-MM-DDTHH:mm 형식");
const listEventsInput = z.object({
  from: z
    .string()
    .max(40)
    .describe("시작 (ISO 8601, 예: 2026-12-01T00:00:00+09:00 또는 2026-12-01)"),
  to: z.string().max(40).describe("끝 (ISO 8601). 최대 92일"),
  query: z.string().max(200).optional().describe("제목/장소/설명에 이 글자가 있는 일정만"),
});
const createEventInput = z.object({
  title: z.string().trim().min(1).max(500),
  start: wallOrDate.describe("시작 (일정 시간대의 벽시계 시각). 종일이면 YYYY-MM-DD"),
  end: wallOrDate.describe("끝. 종일이면 다음 날(배타적)"),
  allDay: z.boolean().default(false),
  tz: z.string().max(64).optional().describe("IANA 시간대. 없으면 소유자 시간대"),
  location: z.string().max(1000).default(""),
  description: z.string().max(20_000).default(""),
  calendarId: z.string().max(64).optional().describe("없으면 기본 캘린더"),
  rrule: rruleSchema.optional(),
  reminders: z.array(z.number().int().min(0).max(40_320)).max(5).default([]),
});
const eventRef = z.object({
  eventId: z
    .string()
    .min(3)
    .max(300)
    .describe("list_events 결과의 id (`<calendarId>|<uid>|<recurrenceId>`)"),
  scope: z
    .enum(["series", "occurrence"])
    .default("series")
    .describe("반복 일정이면 전체 또는 이 회차"),
});
const updateEventInput = eventRef.extend({
  title: z.string().trim().min(1).max(500).optional(),
  start: wallOrDate.optional(),
  end: wallOrDate.optional(),
  allDay: z.boolean().optional(),
  location: z.string().max(1000).optional(),
  description: z.string().max(20_000).optional(),
});

function eventLink(e: FixtureEvent) {
  return `/app/calendar?event=${encodeURIComponent(e.id)}&date=${e.start.slice(0, 10)}`;
}

function calendarTools(store: FixtureStore): AgentToolDef[] {
  const findEvent = (id: string) => {
    const [cal, uid] = id.split("|");
    const e = store.events.find((x) => x.id.startsWith(`${cal ?? ""}|${uid ?? ""}|`));
    if (e === undefined) throw new Error("일정을 찾을 수 없습니다");
    return e;
  };
  const listEvents: AgentToolDef<typeof listEventsInput> = {
    name: "list_events",
    description: "기간 안의 일정을 찾는다 (반복 일정은 회차로 펼친다)",
    risk: "read",
    input: listEventsInput,
    execute: (input) => {
      const from = wallMs(input.from, false);
      const to = wallMs(input.to, true);
      if (to <= from || to - from > 92 * 86_400_000) throw new Error("기간은 92일 이하여야 합니다");
      const q = input.query;
      const items = store.events
        .filter((e) => wallMs(e.start, false) < to && wallMs(e.end, e.allDay === true) > from)
        .filter(
          (e) =>
            q === undefined ||
            q === "" ||
            includes(`${e.title} ${e.location ?? ""} ${e.description ?? ""}`, q),
        )
        .toSorted((a, b) => a.start.localeCompare(b.start));
      return Promise.resolve({
        items: items.map((e) => ({
          id: e.id,
          title: e.title,
          start: e.start,
          end: e.end,
          allDay: e.allDay === true,
          tz: EVAL_TZ,
          location: e.location ?? "",
          recurring: false,
          calendarId: "personal",
          link: eventLink(e),
        })),
        total: items.length,
      });
    },
  };
  const createEvent: AgentToolDef<typeof createEventInput> = {
    name: "create_event",
    description: "일정을 만든다",
    risk: "write",
    input: createEventInput,
    preview: (input) =>
      Promise.resolve({
        title: "일정 만들기",
        fields: [
          { label: "제목", value: input.title },
          { label: "시간", value: `${input.start} ~ ${input.end}` },
        ],
      }),
    execute: (input) => {
      const e = store.addEvent({
        title: input.title,
        start: input.start,
        end: input.end,
        allDay: input.allDay,
        location: input.location,
        description: input.description,
      });
      return Promise.resolve({ eventId: e.id, link: `/app/calendar?date=${e.start.slice(0, 10)}` });
    },
  };
  const updateEvent: AgentToolDef<typeof updateEventInput> = {
    name: "update_event",
    description: "일정의 제목/시간/장소/설명을 바꾼다",
    risk: "write",
    input: updateEventInput,
    preview: (input) =>
      Promise.resolve({ title: "일정 고치기", fields: [{ label: "일정", value: input.eventId }] }),
    execute: (input) => {
      const e = findEvent(input.eventId);
      if (input.title !== undefined) e.title = input.title;
      if (input.start !== undefined) e.start = input.start;
      if (input.end !== undefined) e.end = input.end;
      if (input.allDay !== undefined) e.allDay = input.allDay;
      if (input.location !== undefined) e.location = input.location;
      if (input.description !== undefined) e.description = input.description;
      return Promise.resolve({ updated: true });
    },
  };
  const deleteEvent: AgentToolDef<typeof eventRef> = {
    name: "delete_event",
    description: "일정을 지운다 (되돌릴 수 없다)",
    risk: "destructive",
    input: eventRef,
    preview: (input) =>
      Promise.resolve({
        title: "일정 삭제",
        fields: [{ label: "제목", value: findEvent(input.eventId).title }],
      }),
    execute: (input) => {
      const e = findEvent(input.eventId);
      store.events = store.events.filter((x) => x !== e);
      return Promise.resolve({ deleted: true });
    },
  };
  return [listEvents, createEvent, updateEvent, deleteEvent] as AgentToolDef[];
}

// ── contacts (modules/contacts/server/index.ts) ──

const contactsInput = z.object({
  query: z.string().min(1).max(100),
  limit: z.number().int().min(1).max(20).default(5),
});

function contactTools(store: FixtureStore): AgentToolDef[] {
  const search: AgentToolDef<typeof contactsInput> = {
    name: "contacts_search",
    description: "이름, 이메일, 전화번호 일부로 연락처를 찾는다",
    risk: "read",
    input: contactsInput,
    execute: (input) =>
      Promise.resolve(
        store.contacts
          .filter((c) =>
            includes(`${c.name} ${c.email ?? ""} ${c.phone ?? ""} ${c.org ?? ""}`, input.query),
          )
          .slice(0, input.limit),
      ),
  };
  return [search] as AgentToolDef[];
}

// ── 검색 인덱스 커넥터 (실제 모듈과 같은 source/uri 형식) ──

function mailDoc(m: FixtureMail): IndexDocInput {
  return {
    externalId: m.id,
    uri: `/app/mail?message=${m.id}`,
    title: m.subject === "" ? "(제목 없음)" : m.subject,
    body: `${fmt(m.from)}\n${m.text}`,
    updatedAt: new Date(m.date).toISOString(),
    meta: { from: m.from, date: m.date, folder: "INBOX" },
  };
}

function eventDoc(e: FixtureEvent): IndexDocInput {
  const [cal, uid] = e.id.split("|");
  return {
    externalId: `${cal ?? ""}|${uid ?? ""}`,
    uri: eventLink(e),
    title: e.title,
    body: [e.location ?? "", e.description ?? "", (e.attendees ?? []).join(", ")]
      .filter((x) => x !== "")
      .join("\n"),
    updatedAt: new Date(wallMs(e.start, false)).toISOString(),
    meta: { start: e.start, end: e.end, allDay: e.allDay === true, tz: EVAL_TZ },
  };
}

function contactDoc(c: FixtureContact): IndexDocInput {
  return {
    externalId: c.uid,
    uri: `/app/contacts?uid=${encodeURIComponent(c.uid)}`,
    title: c.name,
    body: [c.email, c.phone, c.org].filter((x) => x !== null && x !== "").join("\n"),
    updatedAt: new Date(0).toISOString(),
    meta: { email: c.email, phone: c.phone, org: c.org },
  };
}

const memoryPost = z.object({
  items: z.array(z.object({ content: z.string(), context: z.string().nullish() }).loose()),
});

/**
 * 가짜 Hindsight (T15.17 평가용). 저장한 기억을 모두 recall 결과로 돌려준다 (의미 검색 흉내는 내지 않는다).
 * API 모양은 llm-agent.integration.test.ts의 가짜와 같다.
 */
export function fakeHindsight(store: FixtureStore) {
  return async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    if (url.pathname === "/health/ready") return Response.json({ status: "ok" });
    const p = url.pathname.replace(/^\/v1\/default\/banks\/[^/]+/, "");
    if (p === "" && method === "PUT") return Response.json({ bank_id: "owner" });
    if (p === "/config" && method === "PATCH")
      return Response.json({ bank_id: "owner", config: {}, overrides: {} });
    if (p === "/config" && method === "GET")
      return Response.json({
        bank_id: "owner",
        config: {},
        overrides: {
          memory_defense: { enabled: true, rules: [{ on: "sensitive_data", action: "redact" }] },
        },
      });
    if (p === "/memories" && method === "POST") {
      const body = typeof init?.body === "string" ? init.body : "";
      for (const it of memoryPost.parse(JSON.parse(body)).items)
        store.memories.push({ text: it.content, context: it.context ?? null });
      return Response.json({ success: true, bank_id: "owner", items_count: 1 });
    }
    const all = store.memories.map((m, i) => ({ id: `m${i}`, text: m.text, type: "world" }));
    if (p === "/memories/recall") return Response.json({ results: all });
    if (p.startsWith("/memories/list"))
      return Response.json({ items: all, total: all.length, limit: 50, offset: 0 });
    return new Response(null, { status: 404 });
  };
}

export const FIXTURE_TOOL_NAMES = [
  "read_mail",
  "get_mail",
  "draft_mail",
  "send_mail",
  "list_events",
  "create_event",
  "update_event",
  "delete_event",
  "contacts_search",
] as const;

export function fixtureModule(store: FixtureStore): ServerModule {
  return defineServerModule({
    manifest: defineModule({
      id: "eval-fixtures",
      name: "평가 데이터",
      version: "0.0.0",
      icon: "🧪",
    }),
    agentTools: () => [...mailTools(store), ...calendarTools(store), ...contactTools(store)],
    searchSources: () => [
      {
        id: "mail",
        name: "메일",
        connector: {
          source: "mail",
          scan: async function* () {
            if (store.mails.length > 0) yield store.mails.map((m) => m.id);
          },
          load: (ids) =>
            Promise.resolve(store.mails.filter((m) => ids.includes(m.id)).map(mailDoc)),
        },
      },
      {
        id: "calendar",
        name: "일정",
        connector: {
          source: "event",
          scan: async function* () {
            if (store.events.length > 0) yield store.events.map((e) => eventDoc(e).externalId);
          },
          load: (ids) =>
            Promise.resolve(store.events.map(eventDoc).filter((d) => ids.includes(d.externalId))),
        },
      },
      {
        id: "contacts",
        name: "연락처",
        connector: {
          source: "contact",
          scan: async function* () {
            if (store.contacts.length > 0) yield store.contacts.map((c) => c.uid);
          },
          load: (ids) =>
            Promise.resolve(store.contacts.filter((c) => ids.includes(c.uid)).map(contactDoc)),
        },
      },
    ],
  });
}
