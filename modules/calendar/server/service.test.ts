import { createFakeCtx, type FakeCtx } from "@desk/module-files/test-ctx";
import { DavClient } from "@desk/dav";
import { DEFAULT_MAIL_ENDPOINTS } from "@desk/module-sdk/server";
import type { AccountInfo } from "@desk/shared";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { instanceId } from "./providers/google.ts";
import { CalendarService } from "./service.ts";

// 캘린더 서비스: Google 증분 동기화/쓰기(목 API), ICS 구독, 리마인더, 로컬 Radicale 왕복(TEST_RADICALE_URL)

const GOOGLE = "https://google.test";
const RADICALE = process.env["TEST_RADICALE_URL"];

const googleAccount: AccountInfo = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "google",
  label: "Google",
  identity: "owner@gmail.com",
  services: ["calendar"],
  status: "ok",
  lastError: null,
  config: {},
  createdAt: "",
  updatedAt: "",
};

interface Call {
  method: string;
  url: URL;
  body: unknown;
}

function obj(v: unknown): Record<string, unknown> {
  return z.record(z.string(), z.unknown()).parse(v ?? {});
}

function jsonRes(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

/** 가짜 Google Calendar API: 일정 저장소 + syncToken */
function fakeGoogle() {
  const calls: Call[] = [];
  const events = new Map<string, Record<string, unknown>>();
  let version = 0;
  const changedSince = new Map<string, number>();
  const touch = (id: string) => changedSince.set(id, ++version);
  let expireToken = false;
  const fetchFn: typeof fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    const method = init?.method ?? "GET";
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ method, url, body });
    const auth = new Headers(init?.headers).get("authorization");
    if (auth !== "Bearer google-token") return jsonRes({ error: { message: "bad token" } }, 401);
    const path = url.pathname.replace("/calendar/v3", "");
    if (path === "/users/me/calendarList")
      return jsonRes({
        items: [
          {
            id: "primary@gmail.com",
            summary: "내 Google",
            backgroundColor: "#16a765",
            accessRole: "owner",
            timeZone: "Asia/Seoul",
            defaultReminders: [{ method: "popup", minutes: 30 }],
          },
          { id: "holidays", summary: "공휴일", accessRole: "reader" },
        ],
      });
    const m = /^\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(path);
    if (m === null) return jsonRes({ error: { message: "not found" } }, 404);
    if (decodeURIComponent(m[1] ?? "") === "holidays")
      return jsonRes({ items: [], nextSyncToken: "h" });
    const id = m[2] === undefined ? undefined : decodeURIComponent(m[2]);
    if (method === "GET" && id === undefined) {
      const token = url.searchParams.get("syncToken");
      if (token !== null && expireToken) {
        expireToken = false;
        return jsonRes({ error: { message: "Sync token is no longer valid" } }, 410);
      }
      const since = token === null ? 0 : Number(token);
      const items = [...events.values()].filter(
        (e) => (changedSince.get(String(e["id"])) ?? 0) > since,
      );
      return jsonRes({ items, nextSyncToken: String(version) });
    }
    if (method === "POST") {
      const newId = `g${events.size + 1}`;
      const ev = { ...obj(body), id: newId, etag: `"e${version + 1}"`, status: "confirmed" };
      events.set(newId, ev);
      touch(newId);
      return jsonRes(ev);
    }
    if (id === undefined) return jsonRes({}, 400);
    if (method === "PATCH") {
      const prev = events.get(id) ?? { id, status: "confirmed" };
      const ev = { ...prev, ...obj(body), etag: `"e${version + 1}"` };
      events.set(id, ev);
      touch(id);
      return jsonRes(ev);
    }
    if (method === "DELETE") {
      const prev = events.get(id);
      events.set(id, { ...(prev ?? { id }), status: "cancelled" });
      touch(id);
      return jsonRes(null, 204);
    }
    return jsonRes({}, 405);
  };
  return {
    calls,
    events,
    fetchFn,
    put: (ev: Record<string, unknown>) => {
      events.set(String(ev["id"]), ev);
      touch(String(ev["id"]));
    },
    expire: () => {
      expireToken = true;
    },
  };
}

let ctx: FakeCtx;
afterEach(async () => {
  await ctx.cleanup();
});

function googleCtx(notified: unknown[] = []) {
  return createFakeCtx("calendar", {
    notify: (n) => {
      notified.push(n);
      return Promise.resolve();
    },
    accounts: {
      list: () => Promise.resolve([googleAccount]),
      get: () => Promise.resolve(googleAccount),
      getAccessToken: () => Promise.resolve("google-token"),
      getCredentials: () => Promise.resolve(null),
      reportAuthFailure: () => Promise.resolve(),
      endpoints: () => ({
        googleApi: GOOGLE,
        googlePeopleApi: GOOGLE,
        microsoftGraph: GOOGLE,
        mail: DEFAULT_MAIL_ENDPOINTS,
      }),
    },
  });
}

describe("Google Calendar (T3.17)", () => {
  it("캘린더 목록, 초기/증분 동기화, 반복 예외 합치기, 쓰기 반영", async () => {
    const g = fakeGoogle();
    g.put({
      id: "weekly",
      status: "confirmed",
      etag: '"1"',
      summary: "주간 회의",
      start: { dateTime: "2026-12-07T10:00:00+09:00", timeZone: "Asia/Seoul" },
      end: { dateTime: "2026-12-07T11:00:00+09:00", timeZone: "Asia/Seoul" },
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO", "EXDATE;TZID=Asia/Seoul:20261221T100000"],
      reminders: { useDefault: true },
    });
    g.put({
      id: "weekly_20261214T010000Z",
      status: "confirmed",
      recurringEventId: "weekly",
      originalStartTime: { dateTime: "2026-12-14T10:00:00+09:00", timeZone: "Asia/Seoul" },
      summary: "주간 회의 (늦춤)",
      start: { dateTime: "2026-12-14T15:00:00+09:00" },
      end: { dateTime: "2026-12-14T16:00:00+09:00" },
    });
    g.put({
      id: "allday",
      status: "confirmed",
      summary: "휴가",
      start: { date: "2026-12-24" },
      end: { date: "2026-12-26" },
    });
    ctx = await googleCtx();
    const svc = new CalendarService(ctx, { fetch: g.fetchFn });
    await svc.syncAll();

    const cals = await svc.calendarInfos();
    expect(cals.map((c) => [c.name, c.readOnly, c.provider])).toEqual([
      ["내 Google", false, "google"],
      ["공휴일", true, "google"],
    ]);
    const primary = cals.find((c) => c.name === "내 Google");
    expect(primary?.isDefault).toBe(true);
    const calId = primary?.id ?? "";

    const range = (from: string, to: string) => svc.list(Date.parse(from), Date.parse(to));
    let res = await range("2026-12-01T00:00:00Z", "2026-12-31T00:00:00Z");
    expect(res.items.map((o) => `${o.title}@${o.start}`)).toEqual([
      "주간 회의@2026-12-07T01:00:00Z",
      "주간 회의 (늦춤)@2026-12-14T06:00:00Z",
      "휴가@2026-12-24",
      "주간 회의@2026-12-28T01:00:00Z",
    ]);
    // 캘린더 기본 알림(useDefault)
    expect(res.items[0]?.reminders).toEqual([30]);

    // 원격 변경 → 증분 동기화 (syncToken)
    g.put({ id: "allday", status: "cancelled" });
    g.put({
      id: "new1",
      status: "confirmed",
      summary: "폰에서 추가",
      start: { dateTime: "2026-12-10T09:00:00Z" },
      end: { dateTime: "2026-12-10T09:30:00Z" },
    });
    await svc.syncAll();
    const listCalls = g.calls.filter(
      (c) =>
        c.method === "GET" &&
        c.url.pathname.includes("primary") &&
        c.url.searchParams.has("syncToken"),
    );
    expect(listCalls.length).toBeGreaterThan(0);
    res = await range("2026-12-01T00:00:00Z", "2026-12-31T00:00:00Z");
    expect(res.items.map((o) => o.title)).toEqual([
      "주간 회의",
      "폰에서 추가",
      "주간 회의 (늦춤)",
      "주간 회의",
    ]);
    // 증분 동기화 뒤에도 예외(늦춤)가 남아 있다

    // 웹에서 만들기 → Google에 POST
    const created = await svc.create({
      calendarId: calId,
      title: "웹에서 만든 일정",
      description: "",
      location: "회의실",
      allDay: false,
      start: "2026-12-11T14:00",
      end: "2026-12-11T15:00",
      tz: "Asia/Seoul",
      rrule: null,
      reminders: [10],
    });
    const post = g.calls.find((c) => c.method === "POST");
    expect(post?.body).toMatchObject({
      summary: "웹에서 만든 일정",
      start: { dateTime: "2026-12-11T14:00:00", timeZone: "Asia/Seoul" },
      reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 10 }] },
    });

    // 수정 → PATCH (If-Match etag)
    await svc.update(calId, created.uid, {
      title: "제목 바꿈",
      scope: "series",
      recurrenceId: null,
    });
    const patch = g.calls.filter((c) => c.method === "PATCH").at(-1);
    expect(patch?.url.pathname).toContain(`/events/${created.uid}`);
    expect(patch?.body).toMatchObject({ summary: "제목 바꿈" });

    // 반복 일정 한 회차만 옮기기 → 인스턴스 ID로 PATCH
    await svc.update(calId, "weekly", {
      start: "2026-12-28T13:00",
      end: "2026-12-28T14:00",
      scope: "occurrence",
      recurrenceId: "2026-12-28T10:00:00",
    });
    const inst = g.calls.filter((c) => c.method === "PATCH").at(-1);
    expect(inst?.url.pathname).toContain("/events/weekly_20261228T010000Z");
    // 한 회차 삭제 → 인스턴스 DELETE
    await svc.remove(calId, "weekly", "occurrence", "2026-12-07T10:00:00");
    expect(g.calls.filter((c) => c.method === "DELETE").at(-1)?.url.pathname).toContain(
      "/events/weekly_20261207T010000Z",
    );
    res = await range("2026-12-01T00:00:00Z", "2026-12-31T00:00:00Z");
    expect(res.items.map((o) => `${o.title}@${o.start}`)).toEqual([
      "폰에서 추가@2026-12-10T09:00:00Z",
      "제목 바꿈@2026-12-11T05:00:00Z",
      "주간 회의 (늦춤)@2026-12-14T06:00:00Z",
      "주간 회의@2026-12-28T04:00:00Z",
    ]);

    // 전체 삭제
    await svc.remove(calId, created.uid, "series", null);
    expect(g.events.get(created.uid)?.["status"]).toBe("cancelled");

    // syncToken 만료(410) → 전체 다시 받기
    g.expire();
    await svc.syncAll();
    const after = await range("2026-12-01T00:00:00Z", "2026-12-31T00:00:00Z");
    expect(after.items.some((o) => o.title === "폰에서 추가")).toBe(true);

    // 읽기 전용 캘린더에는 쓸 수 없다
    const holidays = cals.find((c) => c.name === "공휴일")?.id ?? "";
    await expect(
      svc.create({
        calendarId: holidays,
        title: "x",
        description: "",
        location: "",
        allDay: true,
        start: "2026-12-01",
        end: "2026-12-02",
        tz: "Asia/Seoul",
        rrule: null,
        reminders: [],
      }),
    ).rejects.toThrow("읽기 전용");
  });

  it("인스턴스 ID 형식", () => {
    const base = {
      uid: "abc",
      remoteId: "abc",
      etag: null,
      summary: "",
      description: "",
      location: "",
      start: "",
      end: "",
      rrule: "FREQ=DAILY",
      exdates: [],
      overrides: [],
      reminders: [],
      status: "confirmed" as const,
      attendees: [],
      raw: null,
      updatedAt: "",
    };
    expect(instanceId({ ...base, allDay: false, tz: "Asia/Seoul" }, "2026-12-03T10:00:00")).toBe(
      "abc_20261203T010000Z",
    );
    expect(instanceId({ ...base, allDay: true, tz: "" }, "2026-12-03")).toBe("abc_20261203");
  });
});

describe("ICS 구독 (T3.19)", () => {
  it("구독 추가, ETag로 다시 받지 않기, 읽기 전용", async () => {
    let hits = 0;
    let notModified = 0;
    const fetchFn: typeof fetch = (_input, init) => {
      hits++;
      if (new Headers(init?.headers).get("if-none-match") === '"v1"') {
        notModified++;
        return Promise.resolve(new Response(null, { status: 304 }));
      }
      return Promise.resolve(
        new Response(
          "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:h1\r\nDTSTART;VALUE=DATE:20261225\r\nSUMMARY:성탄절\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
          { status: 200, headers: { etag: '"v1"', "content-type": "text/calendar" } },
        ),
      );
    };
    ctx = await createFakeCtx("calendar");
    ctx.settings = { icsPollMinutes: 15 };
    const svc = new CalendarService(ctx, { fetch: fetchFn });
    const cal = await svc.addSubscription({
      name: "공휴일",
      url: "https://example.com/holidays.ics",
    });
    expect(cal?.readOnly).toBe(true);
    const res = await svc.list(
      Date.parse("2026-12-01T00:00:00Z"),
      Date.parse("2027-01-01T00:00:00Z"),
    );
    expect(res.items.map((o) => o.title)).toEqual(["성탄절"]);
    await svc.syncAll({ force: true });
    expect(notModified).toBe(1);
    // 주기 안에서는 받지 않는다
    const before = hits;
    await svc.syncAll();
    expect(hits).toBe(before);
    await svc.removeSubscription(cal?.id ?? "");
    expect(await svc.calendars()).toEqual([]);
  });
});

describe("리마인더 (T3.24)", () => {
  it("알림 시각이 지난 회차를 한 번만 보낸다", async () => {
    const g = fakeGoogle();
    g.put({
      id: "standup",
      status: "confirmed",
      summary: "스탠드업",
      start: { dateTime: "2026-12-03T10:00:00+09:00", timeZone: "Asia/Seoul" },
      end: { dateTime: "2026-12-03T10:15:00+09:00", timeZone: "Asia/Seoul" },
      recurrence: ["RRULE:FREQ=DAILY"],
      reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 10 }] },
    });
    const notified: Array<{ category: string; title: string; link?: string }> = [];
    let now = Date.parse("2026-12-04T00:49:00Z"); // 09:49 KST
    ctx = await googleCtx(notified);
    const svc = new CalendarService(ctx, { fetch: g.fetchFn, now: () => now });
    await svc.syncAll();
    expect(await svc.reminderTick()).toBe(0);
    now += 60_000; // 09:50 → 10시 회차의 10분 전
    expect(await svc.reminderTick()).toBe(1);
    expect(notified[0]).toMatchObject({ category: "calendar.reminder", title: "스탠드업" });
    expect(notified[0]?.link).toContain("/app/calendar?date=2026-12-04");
    now += 60_000;
    expect(await svc.reminderTick()).toBe(0);
  });
});

describe.skipIf(RADICALE === undefined)("로컬 Radicale 왕복 (T3.16)", () => {
  it("기본 캘린더, 만들기/고치기/회차 삭제, 폰에서 바꾼 내용 동기화, 충돌 감지", async () => {
    const home = `${RADICALE ?? ""}/desk/`;
    const headers = { "X-Remote-User": "desk" };
    // 테스트마다 다른 캘린더 경로를 쓰도록 홈을 비운다
    const client = new DavClient({ serverUrl: home, headers });
    for (const c of await client.listCollections(home, "caldav").catch(() => []))
      await client.delete(c.url);
    ctx = await createFakeCtx("calendar", { localDav: { homeUrl: home, headers } });
    const svc = new CalendarService(ctx);
    await svc.ensureLocalDefault();
    await svc.syncAll();
    const [cal] = await svc.calendarInfos();
    expect(cal).toMatchObject({ provider: "local", name: "내 캘린더", isDefault: true });
    const calId = cal?.id ?? "";

    const e = await svc.create({
      calendarId: calId,
      title: "치과",
      description: "",
      location: "",
      allDay: false,
      start: "2026-12-08T15:00",
      end: "2026-12-08T16:00",
      tz: "Asia/Seoul",
      rrule: "FREQ=WEEKLY;COUNT=3",
      reminders: [30],
    });
    await svc.remove(calId, e.uid, "occurrence", "2026-12-15T15:00:00");
    await svc.update(calId, e.uid, { location: "강남역", scope: "series", recurrenceId: null });
    let res = await svc.list(
      Date.parse("2026-12-01T00:00:00Z"),
      Date.parse("2027-01-01T00:00:00Z"),
    );
    expect(res.items.map((o) => `${o.start} ${o.location}`)).toEqual([
      "2026-12-08T06:00:00Z 강남역",
      "2026-12-22T06:00:00Z 강남역",
    ]);

    // 폰(DAVx⁵)이 Radicale에 직접 쓴 일정
    const calUrl = (await client.listCollections(home, "caldav"))[0]?.url ?? "";
    await client.put(
      `${calUrl}phone.ics`,
      "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//phone//EN\r\nBEGIN:VEVENT\r\nUID:phone-1\r\nDTSTAMP:20261201T000000Z\r\nDTSTART:20261209T010000Z\r\nDTEND:20261209T020000Z\r\nSUMMARY:폰 일정\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
      "text/calendar",
      { create: true },
    );
    await svc.syncAll();
    res = await svc.list(Date.parse("2026-12-01T00:00:00Z"), Date.parse("2027-01-01T00:00:00Z"));
    expect(res.items.map((o) => o.title)).toContain("폰 일정");

    // 폰에서 먼저 고친 뒤 웹에서 예전 버전을 고치면 충돌
    const raw = await client.get(`${calUrl}phone.ics`);
    await client.put(
      `${calUrl}phone.ics`,
      (raw?.data ?? "").replace("폰 일정", "폰에서 고침"),
      "text/calendar",
      { etag: raw?.etag ?? null },
    );
    await expect(
      svc.update(calId, "phone-1", { title: "웹에서 고침", scope: "series", recurrenceId: null }),
    ).rejects.toThrow("먼저 바뀌었습니다");
    await svc.syncAll();
    res = await svc.list(Date.parse("2026-12-01T00:00:00Z"), Date.parse("2027-01-01T00:00:00Z"));
    expect(res.items.map((o) => o.title)).toContain("폰에서 고침");
  });
});
