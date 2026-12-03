import type { AgentToolDef, ModuleContext } from "@desk/module-sdk/server";
import { z } from "zod";
import { eventInputSchema, rruleSchema, type Occurrence } from "../shared/types.ts";
import type { CalendarService } from "./service.ts";

// calendar 에이전트 도구 (T6.19, T6.33, ADR 029): list_events(read), create/update_event(write), delete_event(destructive).

const wallOrDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/, "YYYY-MM-DD 또는 YYYY-MM-DDTHH:mm 형식");

const listInput = z.object({
  from: z
    .string()
    .max(40)
    .describe("시작 (ISO 8601, 예: 2026-12-01T00:00:00+09:00 또는 2026-12-01)"),
  to: z.string().max(40).describe("끝 (ISO 8601). 최대 92일"),
  query: z.string().max(200).optional().describe("제목/장소/설명에 이 글자가 있는 일정만"),
});

const createInput = z.object({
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

const updateInput = eventRef.extend({
  title: z.string().trim().min(1).max(500).optional(),
  start: wallOrDate.optional(),
  end: wallOrDate.optional(),
  allDay: z.boolean().optional(),
  location: z.string().max(1000).optional(),
  description: z.string().max(20_000).optional(),
});

function parseRef(id: string) {
  const [calendarId, uid, rid] = id.split("|");
  if (calendarId === undefined || uid === undefined || calendarId === "" || uid === "")
    throw new Error("eventId 형식이 올바르지 않습니다");
  return { calendarId, uid, recurrenceId: rid === undefined || rid === "" ? null : rid };
}

function toMs(v: string, end: boolean): number {
  const t = /^\d{4}-\d{2}-\d{2}$/.test(v)
    ? Date.parse(`${v}T00:00:00Z`) + (end ? 86_400_000 : 0)
    : Date.parse(v);
  if (Number.isNaN(t)) throw new Error(`날짜 형식이 올바르지 않습니다: ${v}`);
  return t;
}

function brief(o: Occurrence) {
  return {
    id: o.id,
    title: o.title,
    start: o.allDay ? o.start : o.wallStart,
    end: o.allDay ? o.end : o.wallEnd,
    allDay: o.allDay,
    tz: o.tz,
    location: o.location,
    recurring: o.recurring,
    calendarId: o.calendarId,
    link: `/app/calendar?event=${encodeURIComponent(o.id)}&date=${o.start.slice(0, 10)}`,
  };
}

export function calendarAgentTools(ctx: ModuleContext, svc: CalendarService): AgentToolDef[] {
  const calendarName = async (id: string | undefined) => {
    const cals = await svc.calendarInfos();
    const c = id === undefined ? cals.find((x) => x.isDefault) : cals.find((x) => x.id === id);
    if (c === undefined) throw new Error("캘린더를 찾을 수 없습니다");
    if (c.readOnly) throw new Error("읽기 전용 캘린더입니다");
    return c;
  };

  const findOccurrence = async (eventId: string) => {
    const ref = parseRef(eventId);
    const events = await svc.events(ref.calendarId);
    const found = events.find((e) => e.uid === ref.uid);
    if (found === undefined) throw new Error("일정을 찾을 수 없습니다");
    return { ref, event: found };
  };

  const listEvents: AgentToolDef<typeof listInput> = {
    name: "list_events",
    description: "기간 안의 일정을 찾는다 (반복 일정은 회차로 펼친다)",
    risk: "read",
    input: listInput,
    execute: async (input) => {
      const from = toMs(input.from, false);
      const to = toMs(input.to, true);
      if (to <= from || to - from > 92 * 86_400_000) throw new Error("기간은 92일 이하여야 합니다");
      const { items } = await svc.list(from, to);
      const q = input.query?.toLowerCase();
      const filtered =
        q === undefined || q === ""
          ? items
          : items.filter((o) =>
              `${o.title} ${o.location} ${o.description}`.toLowerCase().includes(q),
            );
      return { items: filtered.slice(0, 100).map(brief), total: filtered.length };
    },
  };

  const createEvent: AgentToolDef<typeof createInput> = {
    name: "create_event",
    description: "일정을 만든다",
    risk: "write",
    input: createInput,
    preview: async (input) => {
      const cal = await calendarName(input.calendarId);
      const tz = input.tz ?? (await ctx.timezone());
      return {
        title: "일정 만들기",
        fields: [
          { label: "제목", value: input.title },
          {
            label: "시간",
            value: `${input.start} ~ ${input.end}${input.allDay ? " (종일)" : ` (${tz})`}`,
          },
          { label: "캘린더", value: cal.name },
          ...(input.location === "" ? [] : [{ label: "장소", value: input.location }]),
          ...(input.rrule === undefined ? [] : [{ label: "반복", value: input.rrule }]),
        ],
        ...(input.description === "" ? {} : { summary: input.description.slice(0, 500) }),
      };
    },
    execute: async (input) => {
      const cal = await calendarName(input.calendarId);
      const ev = await svc.create(
        eventInputSchema.parse({
          calendarId: cal.id,
          title: input.title,
          description: input.description,
          location: input.location,
          allDay: input.allDay,
          start: input.start,
          end: input.end,
          tz: input.tz ?? (await ctx.timezone()),
          rrule: input.rrule ?? null,
          reminders: input.reminders,
        }),
      );
      await ctx.audit({ action: "agent.event.create", target: `${cal.id}|${ev.uid}` });
      return {
        eventId: `${cal.id}|${ev.uid}|`,
        link: `/app/calendar?date=${input.start.slice(0, 10)}`,
      };
    },
  };

  const updateEvent: AgentToolDef<typeof updateInput> = {
    name: "update_event",
    description: "일정의 제목/시간/장소/설명을 바꾼다",
    risk: "write",
    input: updateInput,
    preview: async (input) => {
      const { event } = await findOccurrence(input.eventId);
      const fields: Array<{ label: string; value: string }> = [
        { label: "일정", value: event.summary },
      ];
      const change = (label: string, from: string, to: string | undefined) => {
        if (to !== undefined && to !== from) fields.push({ label, value: `${from} → ${to}` });
      };
      change("제목", event.summary, input.title);
      change("시작", event.start, input.start);
      change("끝", event.end, input.end);
      change("장소", event.location, input.location);
      change("설명", event.description.slice(0, 200), input.description?.slice(0, 200));
      return {
        title: "일정 고치기",
        fields,
        ...(event.rrule !== null
          ? { summary: input.scope === "series" ? "반복 일정 전체" : "이 회차만" }
          : {}),
      };
    },
    execute: async (input) => {
      const { ref } = await findOccurrence(input.eventId);
      await svc.update(ref.calendarId, ref.uid, {
        scope: input.scope,
        recurrenceId: input.scope === "occurrence" ? ref.recurrenceId : null,
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.start === undefined ? {} : { start: input.start }),
        ...(input.end === undefined ? {} : { end: input.end }),
        ...(input.allDay === undefined ? {} : { allDay: input.allDay }),
        ...(input.location === undefined ? {} : { location: input.location }),
        ...(input.description === undefined ? {} : { description: input.description }),
      });
      await ctx.audit({ action: "agent.event.update", target: `${ref.calendarId}|${ref.uid}` });
      return { updated: true };
    },
  };

  const deleteEvent: AgentToolDef<typeof eventRef> = {
    name: "delete_event",
    description: "일정을 지운다 (되돌릴 수 없다)",
    risk: "destructive",
    input: eventRef,
    preview: async (input) => {
      const { event } = await findOccurrence(input.eventId);
      return {
        title: "일정 삭제",
        summary: "이 일정을 지웁니다. 원본 캘린더에서도 지워지고 되돌릴 수 없습니다.",
        fields: [
          { label: "제목", value: event.summary },
          { label: "시간", value: `${event.start} ~ ${event.end}` },
          ...(event.rrule !== null
            ? [{ label: "범위", value: input.scope === "series" ? "반복 일정 전체" : "이 회차만" }]
            : []),
        ],
      };
    },
    execute: async (input) => {
      const { ref } = await findOccurrence(input.eventId);
      await svc.remove(ref.calendarId, ref.uid, input.scope, ref.recurrenceId);
      await ctx.audit({ action: "agent.event.delete", target: `${ref.calendarId}|${ref.uid}` });
      return { deleted: true };
    },
  };

  return [listEvents, createEvent, updateEvent, deleteEvent] as AgentToolDef[];
}
