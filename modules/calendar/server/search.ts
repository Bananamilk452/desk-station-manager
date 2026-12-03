import type { IndexDocInput, SearchConnectorDef } from "@desk/module-sdk/server";
import type { CalendarService } from "./service.ts";

// calendar 검색 커넥터 (T5.7, ADR 027). 일정 하나(반복 일정은 마스터 하나)가 문서 하나다.
// externalId: `<calendarId>|<uid>`. 일정 저장소가 바뀌면 서비스가 resync를 부르고, 인덱서가 해시로 바뀐 것만 넣는다.

function splitId(id: string): { calId: string; uid: string } | null {
  const i = id.indexOf("|");
  return i <= 0 ? null : { calId: id.slice(0, i), uid: id.slice(i + 1) };
}

function iso(v: string): string {
  const t = Date.parse(v);
  return Number.isNaN(t) ? new Date(0).toISOString() : new Date(t).toISOString();
}

export function calendarConnector(svc: CalendarService): SearchConnectorDef {
  return {
    source: "event",
    scan: async function* () {
      for (const cal of await svc.calendars()) {
        const events = await svc.events(cal.id);
        const ids = events.filter((e) => e.status !== "cancelled").map((e) => `${cal.id}|${e.uid}`);
        if (ids.length > 0) yield ids;
      }
    },
    load: async (ids) => {
      const cals = new Map((await svc.calendars()).map((c) => [c.id, c]));
      const byCal = new Map<string, string[]>();
      for (const id of ids) {
        const p = splitId(id);
        if (p === null || !cals.has(p.calId)) continue;
        byCal.set(p.calId, [...(byCal.get(p.calId) ?? []), p.uid]);
      }
      const out: IndexDocInput[] = [];
      for (const [calId, uids] of byCal) {
        const cal = cals.get(calId);
        const wanted = new Set(uids);
        for (const e of await svc.events(calId)) {
          if (!wanted.has(e.uid) || e.status === "cancelled") continue;
          const date = e.start.slice(0, 10);
          const recurring = e.rrule !== null || e.seriesId != null;
          const q = new URLSearchParams({ date });
          if (!recurring) q.set("event", `${calId}|${e.uid}|`);
          out.push({
            externalId: `${calId}|${e.uid}`,
            uri: `/app/calendar?${q.toString()}`,
            title: e.summary === "" ? "(제목 없음)" : e.summary,
            body: [e.location, e.description, e.attendees.map((a) => a.name ?? a.email).join(", ")]
              .filter((x) => x !== "")
              .join("\n"),
            updatedAt: iso(e.updatedAt),
            meta: {
              start: e.start,
              end: e.end,
              allDay: e.allDay,
              tz: e.tz,
              location: e.location,
              recurring,
              calendar: cal?.name ?? "",
            },
          });
        }
      }
      return out;
    },
  };
}
