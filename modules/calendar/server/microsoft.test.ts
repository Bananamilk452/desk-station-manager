import { createFakeCtx, type FakeCtx } from "@desk/module-files/test-ctx";
import { DEFAULT_MAIL_ENDPOINTS } from "@desk/module-sdk/server";
import type { AccountInfo } from "@desk/shared";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { htmlToText, mapGraphEvent, rruleToGraph } from "./providers/microsoft.ts";
import { CalendarService } from "./service.ts";

// Microsoft Graph(Outlook) 캘린더 (T3.20): calendarView/delta 증분 동기화, 회차/시리즈 쓰기, RRULE → Graph 변환

const GRAPH = "https://graph.test";

const account: AccountInfo = {
  id: "22222222-2222-4222-8222-222222222222",
  kind: "microsoft",
  label: "Microsoft",
  identity: "owner@outlook.com",
  services: ["calendar"],
  status: "ok",
  lastError: null,
  config: {},
  createdAt: "",
  updatedAt: "",
};

function obj(v: unknown): Record<string, unknown> {
  return z.record(z.string(), z.unknown()).parse(v ?? {});
}

function json(body: unknown, status = 200) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** 가짜 Graph: 회차로 펼친 일정 저장소 + delta 토큰 */
function fakeGraph() {
  const calls: Array<{
    method: string;
    url: URL;
    body: Record<string, unknown>;
    headers: Headers;
  }> = [];
  const instances = new Map<string, Record<string, unknown>>();
  const masters = new Map<string, Record<string, unknown>>();
  let version = 0;
  const changed = new Map<string, number>();
  const removed = new Map<string, number>();
  const put = (e: Record<string, unknown>) => {
    instances.set(String(e["id"]), { ...e, "@odata.etag": `W/"${++version}"` });
    changed.set(String(e["id"]), version);
  };
  const drop = (id: string) => {
    instances.delete(id);
    removed.set(id, ++version);
  };
  const occ = (series: string, date: string, subject: string) =>
    put({
      id: `${series}-${date}`,
      type: "occurrence",
      seriesMasterId: series,
      subject,
      start: { dateTime: `${date}T01:00:00.0000000`, timeZone: "UTC" },
      end: { dateTime: `${date}T02:00:00.0000000`, timeZone: "UTC" },
      originalStartTimeZone: "Korea Standard Time",
      isReminderOn: true,
      reminderMinutesBeforeStart: 15,
    });
  masters.set("series1", {
    id: "series1",
    type: "seriesMaster",
    subject: "주간 회의",
    start: { dateTime: "2026-12-07T01:00:00.0000000", timeZone: "UTC" },
    end: { dateTime: "2026-12-07T02:00:00.0000000", timeZone: "UTC" },
  });
  occ("series1", "2026-12-07", "주간 회의");
  occ("series1", "2026-12-14", "주간 회의");
  put({
    id: "single1",
    type: "singleInstance",
    subject: "점심",
    body: { contentType: "html", content: "<p>강남&nbsp;<b>역</b></p>" },
    location: { displayName: "식당" },
    start: { dateTime: "2026-12-09T03:00:00.0000000", timeZone: "UTC" },
    end: { dateTime: "2026-12-09T04:00:00.0000000", timeZone: "UTC" },
    originalStartTimeZone: "Asia/Seoul",
    attendees: [{ emailAddress: { address: "kim@example.com", name: "Kim" } }],
  });
  put({
    id: "allday1",
    type: "singleInstance",
    subject: "휴가",
    isAllDay: true,
    start: { dateTime: "2026-12-24T00:00:00.0000000", timeZone: "UTC" },
    end: { dateTime: "2026-12-26T00:00:00.0000000", timeZone: "UTC" },
  });

  const fetchFn: typeof fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? obj(JSON.parse(init.body)) : {};
    calls.push({ method, url, body, headers });
    if (headers.get("authorization") !== "Bearer graph-token")
      return json({ error: { message: "bad" } }, 401);
    const p = url.pathname.replace("/v1.0", "");
    if (p === "/me/calendars")
      return json({
        value: [
          {
            id: "cal1",
            name: "Calendar",
            hexColor: "#0078d4",
            canEdit: true,
            isDefaultCalendar: true,
          },
          { id: "holidays", name: "대한민국 휴일", canEdit: false },
        ],
      });
    if (p === "/me/calendars/holidays/calendarView/delta")
      return json({
        value: [],
        "@odata.deltaLink": `${GRAPH}/v1.0/me/calendars/holidays/calendarView/delta?$deltatoken=h`,
      });
    if (p === "/me/calendars/cal1/calendarView/delta") {
      const token = url.searchParams.get("$deltatoken");
      const skip = url.searchParams.get("$skiptoken");
      if (token === null && skip === null) {
        // 첫 페이지: 시리즈 마스터(무시해야 함) + 일부, 다음 페이지 링크
        const all = [...instances.values()];
        return json({
          value: [masters.get("series1"), ...all.slice(0, 2)],
          "@odata.nextLink": `${GRAPH}/v1.0/me/calendars/cal1/calendarView/delta?$skiptoken=p2`,
        });
      }
      if (skip === "p2")
        return json({
          value: [...instances.values()].slice(2),
          "@odata.deltaLink": `${GRAPH}/v1.0/me/calendars/cal1/calendarView/delta?$deltatoken=${version}`,
        });
      if (token === "expired")
        return json({ error: { code: "syncStateNotFound", message: "expired" } }, 410);
      const since = Number(token);
      const value = [
        ...[...instances.values()].filter((e) => (changed.get(String(e["id"])) ?? 0) > since),
        ...[...removed.entries()]
          .filter(([, v]) => v > since)
          .map(([id]) => ({ id, "@removed": { reason: "deleted" } })),
      ];
      return json({
        value,
        "@odata.deltaLink": `${GRAPH}/v1.0/me/calendars/cal1/calendarView/delta?$deltatoken=${version}`,
      });
    }
    if (p === "/me/calendars/cal1/events" && method === "POST") {
      const id = `new${version + 1}`;
      put({ ...body, id, type: "singleInstance" });
      return json(instances.get(id), 201);
    }
    const m = /^\/me\/events\/([^/]+)$/.exec(p);
    if (m !== null) {
      const id = decodeURIComponent(m[1] ?? "");
      if (method === "GET")
        return masters.has(id) ? json(masters.get(id)) : json({ error: { message: "nf" } }, 404);
      if (method === "PATCH") {
        if (masters.has(id)) {
          masters.set(id, { ...masters.get(id), ...body });
          // 마스터가 바뀌면 회차도 바뀐다
          for (const [k, v] of instances)
            if (v["seriesMasterId"] === id)
              put({ ...v, ...("subject" in body ? { subject: body["subject"] } : {}), id: k });
          return json(masters.get(id));
        }
        const prev = instances.get(id);
        if (prev === undefined) return json({ error: { message: "nf" } }, 404);
        const ifMatch = headers.get("if-match");
        if (ifMatch !== null && ifMatch !== prev["@odata.etag"])
          return json({ error: { message: "changed" } }, 412);
        put({
          ...prev,
          ...body,
          id,
          type: prev["type"] === "occurrence" ? "exception" : prev["type"],
        });
        return json(instances.get(id));
      }
      if (method === "DELETE") {
        if (masters.has(id)) {
          masters.delete(id);
          for (const [k, v] of instances) if (v["seriesMasterId"] === id) drop(k);
        } else drop(id);
        return json(null, 204);
      }
    }
    return json({ error: { message: `no route ${method} ${p}` } }, 404);
  };
  return { calls, instances, masters, fetchFn, put };
}

let ctx: FakeCtx;
afterEach(async () => {
  await ctx.cleanup();
});

describe("Microsoft Graph 캘린더 (T3.20)", () => {
  it("calendarView/delta 동기화(페이지, 마스터 무시, 삭제), 회차/시리즈/단일 쓰기", async () => {
    const g = fakeGraph();
    const resources: unknown[] = [];
    ctx = await createFakeCtx("calendar", {
      accounts: {
        list: () => Promise.resolve([account]),
        get: () => Promise.resolve(account),
        getAccessToken: (_id, opts) => {
          resources.push(opts?.resource);
          return Promise.resolve("graph-token");
        },
        getCredentials: () => Promise.resolve(null),
        reportAuthFailure: () => Promise.resolve(),
        endpoints: () => ({
          googleApi: GRAPH,
          googlePeopleApi: GRAPH,
          microsoftGraph: GRAPH,
          mail: DEFAULT_MAIL_ENDPOINTS,
        }),
      },
    });
    const svc = new CalendarService(ctx, {
      fetch: g.fetchFn,
      now: () => Date.parse("2026-12-03T00:00:00Z"),
    });
    await svc.syncAll();
    expect(resources.every((r) => r === "graph")).toBe(true);
    // 모든 요청에 UTC 시간대 선호를 보낸다
    expect(g.calls[0]?.headers.get("prefer")).toContain('outlook.timezone="UTC"');

    const cals = await svc.calendarInfos();
    expect(cals.map((c) => [c.name, c.provider, c.readOnly])).toEqual([
      ["Calendar", "microsoft", false],
      ["대한민국 휴일", "microsoft", true],
    ]);
    const calId = cals[0]?.id ?? "";
    const list = async () =>
      (await svc.list(Date.parse("2026-12-01T00:00:00Z"), Date.parse("2027-01-01T00:00:00Z")))
        .items;
    let items = await list();
    expect(items.map((o) => `${o.title}@${o.start}`)).toEqual([
      "주간 회의@2026-12-07T01:00:00Z",
      "점심@2026-12-09T03:00:00Z",
      "주간 회의@2026-12-14T01:00:00Z",
      "휴가@2026-12-24",
    ]);
    const weekly = items[0];
    expect(weekly).toMatchObject({
      recurring: true,
      recurrenceId: "2026-12-07T10:00:00",
      tz: "Asia/Seoul",
      reminders: [15],
    });
    expect(items[1]).toMatchObject({
      description: "강남 역",
      location: "식당",
      attendees: [{ email: "kim@example.com", name: "Kim" }],
    });

    // 이 회차만 고치기 → 인스턴스 PATCH (If-Match)
    await svc.update(calId, weekly?.uid ?? "", {
      title: "주간 회의 (온라인)",
      scope: "occurrence",
      recurrenceId: weekly?.recurrenceId ?? null,
    });
    const patch = g.calls.filter((c) => c.method === "PATCH").at(-1);
    expect(patch?.url.pathname).toBe("/v1.0/me/events/series1-2026-12-07");
    expect(patch?.headers.get("if-match")).toMatch(/^W\//);
    items = await list();
    expect(items.map((o) => o.title)).toContain("주간 회의 (온라인)");

    // 모든 반복: 시리즈 마스터를 고치고 시각은 같은 만큼 옮긴다 (10:00 → 11:00)
    const second = items.find((o) => o.start === "2026-12-14T01:00:00Z");
    await svc.update(calId, second?.uid ?? "", {
      title: "주간 회의 (전체)",
      start: "2026-12-14T11:00",
      end: "2026-12-14T12:00",
      scope: "series",
      recurrenceId: second?.recurrenceId ?? null,
    });
    const master = g.calls.filter((c) => c.method === "PATCH").at(-1);
    expect(master?.url.pathname).toBe("/v1.0/me/events/series1");
    expect(master?.body).toMatchObject({
      subject: "주간 회의 (전체)",
      start: { dateTime: "2026-12-07T02:00:00", timeZone: "UTC" },
      end: { dateTime: "2026-12-07T03:00:00", timeZone: "UTC" },
    });
    expect(master?.body["recurrence"]).toBeUndefined();
    items = await list();
    expect(items.filter((o) => o.title === "주간 회의 (전체)")).toHaveLength(2);

    // 새 일정(반복) → 패턴으로 바꿔 POST
    await svc.create({
      calendarId: calId,
      title: "요가",
      description: "",
      location: "",
      allDay: false,
      start: "2026-12-08T19:00",
      end: "2026-12-08T20:00",
      tz: "Asia/Seoul",
      rrule: "FREQ=WEEKLY;BYDAY=TU,TH;COUNT=6",
      reminders: [30],
    });
    const post = g.calls.find((c) => c.method === "POST");
    expect(post?.body).toMatchObject({
      subject: "요가",
      start: { dateTime: "2026-12-08T10:00:00", timeZone: "UTC" },
      isReminderOn: true,
      reminderMinutesBeforeStart: 30,
      recurrence: {
        pattern: { type: "weekly", interval: 1, daysOfWeek: ["tuesday", "thursday"] },
        range: { type: "numbered", numberOfOccurrences: 6, startDate: "2026-12-08" },
      },
    });

    // 이 회차만 지우기 → 인스턴스 DELETE, 모든 반복 지우기 → 마스터 DELETE
    items = await list();
    const occ = items.find((o) => o.title === "주간 회의 (전체)");
    await svc.remove(calId, occ?.uid ?? "", "occurrence", occ?.recurrenceId ?? null);
    expect(g.calls.filter((c) => c.method === "DELETE").at(-1)?.url.pathname).toBe(
      `/v1.0/me/events/${occ?.uid ?? ""}`,
    );
    items = await list();
    const rest = items.find((o) => o.title.startsWith("주간 회의"));
    await svc.remove(calId, rest?.uid ?? "", "series", null);
    expect(g.calls.filter((c) => c.method === "DELETE").at(-1)?.url.pathname).toBe(
      "/v1.0/me/events/series1",
    );
    items = await list();
    expect(items.some((o) => o.title.startsWith("주간 회의"))).toBe(false);
    expect(items.map((o) => o.title)).toEqual(expect.arrayContaining(["점심", "휴가", "요가"]));

    // 시리즈 회차는 다른 캘린더로 옮길 수 없다 (전체가 지워지는 것을 막는다)
    g.put({
      id: "s2-1",
      type: "occurrence",
      seriesMasterId: "s2",
      subject: "s2",
      start: { dateTime: "2026-12-20T01:00:00", timeZone: "UTC" },
      end: { dateTime: "2026-12-20T02:00:00", timeZone: "UTC" },
    });
    await svc.syncAll();
    await expect(
      svc.update(calId, "s2-1", {
        calendarId: cals[1]?.id ?? "",
        scope: "series",
        recurrenceId: null,
      }),
    ).rejects.toThrow("옮길 수 없습니다");
  });

  it("RRULE → Graph 반복 패턴", () => {
    expect(rruleToGraph("FREQ=DAILY;INTERVAL=2", "2026-12-08", "Asia/Seoul")).toEqual({
      pattern: { type: "daily", interval: 2 },
      range: { type: "noEnd", startDate: "2026-12-08", recurrenceTimeZone: "Asia/Seoul" },
    });
    expect(rruleToGraph("FREQ=MONTHLY;BYDAY=-1FR", "2026-12-25", "UTC")).toMatchObject({
      pattern: { type: "relativeMonthly", daysOfWeek: ["friday"], index: "last" },
    });
    expect(
      rruleToGraph("FREQ=MONTHLY;BYMONTHDAY=15;UNTIL=20270615T000000Z", "2026-12-15", "UTC"),
    ).toMatchObject({
      pattern: { type: "absoluteMonthly", dayOfMonth: 15 },
      range: { type: "endDate", endDate: "2027-06-15" },
    });
    expect(rruleToGraph("FREQ=YEARLY", "2026-05-05", "UTC")).toMatchObject({
      pattern: { type: "absoluteYearly", dayOfMonth: 5, month: 5 },
    });
    expect(rruleToGraph("FREQ=WEEKLY", "2026-12-08", "UTC")).toMatchObject({
      pattern: { daysOfWeek: ["tuesday"] },
    });
    expect(() => rruleToGraph("FREQ=MONTHLY;BYDAY=MO,TU", "2026-12-08", "UTC")).toThrow(
      "지원하지 않는",
    );
  });

  it("매핑: HTML 본문, 종일, 취소", () => {
    expect(htmlToText("<div>a<br>b</div><p>&lt;c&gt; &amp; d</p>")).toBe("a\nb\n<c> & d");
    const e = mapGraphEvent(
      {
        id: "x",
        subject: "s",
        isAllDay: true,
        isCancelled: true,
        start: { dateTime: "2026-12-24T00:00:00.0000000", timeZone: "UTC" },
        end: { dateTime: "2026-12-25T00:00:00.0000000", timeZone: "UTC" },
      },
      "Asia/Seoul",
    );
    expect(e).toMatchObject({
      allDay: true,
      start: "2026-12-24",
      end: "2026-12-25",
      tz: "",
      status: "cancelled",
    });
  });
});
