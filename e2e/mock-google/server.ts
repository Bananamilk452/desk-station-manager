import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { handleMail } from "./mail.ts";

// E2E용 가짜 Google (OAuth 동의 화면 + 토큰 + userinfo + Calendar API v3 + People API 일부 + Gmail API 일부(mail.ts)).
// 개발 중 실제 계정에 대고 테스트하지 않는다 (SPEC 10절 8항). infra/compose.e2e.yaml이 띄운다.
// 브라우저는 http://localhost:9090/o/oauth2/v2/auth 로, gateway는 http://mock-google:9090 으로 접속한다.

const PORT = Number(process.env["PORT"] ?? 9090);
const CLIENT_ID = "mock-client-id.apps.googleusercontent.com";
const CLIENT_SECRET = "mock-client-secret-0123456789";
const EMAIL = "owner@gmail.com";
const TZ = "Asia/Seoul";

type Json = Record<string, unknown>;

const codes = new Map<string, { challenge: string; scope: string; redirectUri: string }>();
const accessTokens = new Set<string>();
const refreshTokens = new Set<string>();

interface Cal {
  id: string;
  summary: string;
  accessRole: string;
  backgroundColor: string;
  defaultReminders: Array<{ method: string; minutes: number }>;
}
const calendars: Cal[] = [
  {
    id: "primary",
    summary: EMAIL,
    accessRole: "owner",
    backgroundColor: "#16a765",
    defaultReminders: [{ method: "popup", minutes: 10 }],
  },
  {
    id: "ko.south_korea#holiday@group.v.calendar.google.com",
    summary: "대한민국의 휴일",
    accessRole: "reader",
    backgroundColor: "#9a9cff",
    defaultReminders: [],
  },
];
const events = new Map<string, Map<string, Json>>(calendars.map((c) => [c.id, new Map()]));
let version = 1;
const changedAt = new Map<string, number>();

function put(calId: string, ev: Json) {
  const id = String(ev["id"]);
  const etag = `"${++version}"`;
  events.get(calId)?.set(id, { ...ev, etag, updated: new Date().toISOString() });
  changedAt.set(`${calId}/${id}`, version);
}

// ── 시드 데이터 (오늘 기준, 서울 시간) ──
const p2 = (n: number) => String(n).padStart(2, "0");
function seoulDate(offsetDays: number): string {
  const d = new Date(Date.now() + 9 * 3600_000 + offsetDays * 86_400_000);
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
}
function seoulMonday(): string {
  const d = new Date(Date.now() + 9 * 3600_000);
  const dow = d.getUTCDay();
  return seoulDate(-((dow + 6) % 7));
}
put("primary", {
  id: "weeklysync01",
  status: "confirmed",
  summary: "팀 주간 회의",
  location: "회의실 A",
  start: { dateTime: `${seoulMonday()}T10:00:00+09:00`, timeZone: TZ },
  end: { dateTime: `${seoulMonday()}T11:00:00+09:00`, timeZone: TZ },
  recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO"],
  reminders: { useDefault: true },
});
put("primary", {
  id: "dentist0001",
  status: "confirmed",
  summary: "치과 예약",
  start: { dateTime: `${seoulDate(2)}T15:00:00+09:00`, timeZone: TZ },
  end: { dateTime: `${seoulDate(2)}T16:00:00+09:00`, timeZone: TZ },
  reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 60 }] },
});
put("primary", {
  id: "jejutrip001",
  status: "confirmed",
  summary: "제주 여행",
  start: { date: seoulDate(8) },
  end: { date: seoulDate(11) },
});
put("ko.south_korea#holiday@group.v.calendar.google.com", {
  id: "holiday0001",
  status: "confirmed",
  summary: "기념일 (휴일)",
  start: { date: seoulDate(5) },
  end: { date: seoulDate(6) },
});

// ── Microsoft (Outlook) ──
const MS_CLIENT_ID = "mock-ms-client-id-0000";
const MS_CLIENT_SECRET = "mock-ms-client-secret-0000";
const MS_EMAIL = "owner@outlook.com";
const MS_SCOPE_LABEL: Record<string, string> = {
  openid: "로그인",
  email: "이메일 주소 보기",
  profile: "기본 프로필 보기",
  offline_access: "액세스 권한을 부여한 데이터에 대한 액세스 유지",
  "User.Read": "로그인 및 사용자 프로필 읽기",
  "Calendars.ReadWrite": "일정에 대한 모든 권한",
  "Contacts.Read": "연락처 읽기",
};
const msEvents = new Map<string, Json>();
let msVersion = 0;
const msChanged = new Map<string, number>();
function msPut(e: Json) {
  const id = String(e["id"]);
  msEvents.set(id, {
    ...e,
    "@odata.etag": `W/"${++msVersion}"`,
    lastModifiedDateTime: new Date().toISOString(),
  });
  msChanged.set(id, msVersion);
}
/** 서울 날짜/시각 → Graph UTC dateTime */
function seoulUtc(date: string, hhmm: string): Json {
  const ms = Date.parse(`${date}T${hhmm}:00+09:00`);
  return { dateTime: new Date(ms).toISOString().replace("Z", "0000"), timeZone: "UTC" };
}
function seoulWednesday(offsetWeeks: number): string {
  const d = new Date(Date.now() + 9 * 3600_000);
  const toWed = (3 - d.getUTCDay() + 7) % 7;
  return seoulDate(toWed + offsetWeeks * 7);
}
for (const w of [0, 1, 2]) {
  const date = seoulWednesday(w);
  msPut({
    id: `ms-oneonone-${date}`,
    type: "occurrence",
    seriesMasterId: "ms-oneonone",
    subject: "Outlook 1:1 미팅",
    location: { displayName: "Teams" },
    start: seoulUtc(date, "14:00"),
    end: seoulUtc(date, "14:30"),
    originalStartTimeZone: "Korea Standard Time",
    isReminderOn: true,
    reminderMinutesBeforeStart: 15,
  });
}
msEvents.set("ms-oneonone", {
  id: "ms-oneonone",
  type: "seriesMaster",
  subject: "Outlook 1:1 미팅",
  start: seoulUtc(seoulWednesday(0), "14:00"),
  end: seoulUtc(seoulWednesday(0), "14:30"),
});
msPut({
  id: "ms-dinner",
  type: "singleInstance",
  subject: "Outlook 저녁 약속",
  body: { contentType: "html", content: "<p>예약 <b>19시</b></p>" },
  start: seoulUtc(seoulDate(3), "19:00"),
  end: seoulUtc(seoulDate(3), "21:00"),
  originalStartTimeZone: "Asia/Seoul",
});

const people = [
  {
    resourceName: "people/c1",
    names: [{ displayName: "김민지", familyName: "김", givenName: "민지" }],
    phoneNumbers: [{ value: "010-2222-3333", type: "mobile" }],
    emailAddresses: [{ value: "minji@example.com", type: "home" }],
    organizations: [{ name: "벚꽃 스튜디오", title: "디자이너" }],
  },
  {
    resourceName: "people/c2",
    names: [{ displayName: "박서준", familyName: "박", givenName: "서준" }],
    phoneNumbers: [{ value: "+82 10-4444-5555", type: "mobile" }],
    birthdays: [{ date: { month: 3, day: 14 } }],
  },
  {
    resourceName: "people/c3",
    names: [{ displayName: "홍길동" }],
    phoneNumbers: [{ value: "010-1234-5678", type: "mobile" }],
    emailAddresses: [{ value: "gildong@gmail.com" }],
  },
];

// ── HTTP 도구 ──
function send(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": typeof body === "string" ? "text/html; charset=utf-8" : "application/json",
    ...headers,
  });
  res.end(status === 204 ? undefined : text);
}

async function bodyOf(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)));
  return Buffer.concat(chunks).toString("utf8");
}

function jsonOf(text: string): Json {
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === "object" && v !== null && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v))
      : {};
  } catch {
    return {};
  }
}

const esc = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

function authorized(req: IncomingMessage): boolean {
  const h = req.headers["authorization"] ?? "";
  return h.startsWith("Bearer ") && accessTokens.has(h.slice(7));
}

function issue(): { access: string; refresh: string } {
  const access = `mock-at-${randomBytes(12).toString("hex")}`;
  const refresh = `mock-rt-${randomBytes(12).toString("hex")}`;
  accessTokens.add(access);
  refreshTokens.add(refresh);
  return { access, refresh };
}

function page(title: string, inner: string, brand: "google" | "microsoft" = "google") {
  const logo =
    brand === "google"
      ? "<span>G</span><span>o</span><span>o</span><span>g</span>le"
      : '<span style="color:#737373">Microsoft</span>';
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font-family:system-ui,sans-serif;background:#f1f3f4;margin:0;display:flex;justify-content:center;padding:40px}
.card{background:#fff;border-radius:12px;padding:28px 32px;max-width:440px;width:100%;box-shadow:0 1px 3px #0003}
h1{font-size:20px;margin:0 0 4px}.muted{color:#5f6368;font-size:14px}ul{padding-left:18px}li{margin:6px 0;font-size:14px}
.btns{display:flex;gap:8px;justify-content:flex-end;margin-top:24px}a.btn{padding:9px 18px;border-radius:6px;text-decoration:none;font-size:14px}
.primary{background:#1a73e8;color:#fff}.ghost{color:#1a73e8}table{border-collapse:collapse;width:100%;font-size:14px}
td,th{border-bottom:1px solid #eee;padding:6px;text-align:left}.logo{font-weight:600;font-size:22px;margin-bottom:16px}
.logo span:nth-child(1){color:#4285f4}.logo span:nth-child(2){color:#ea4335}.logo span:nth-child(3){color:#fbbc05}.logo span:nth-child(4){color:#34a853}</style>
</head><body><div class="card"><div class="logo">${logo} <small class="muted">(테스트용 목 서버)</small></div>${inner}</div></body></html>`;
}

const SCOPE_LABEL: Record<string, string> = {
  openid: "기본 프로필 연결",
  email: "이메일 주소 보기",
  profile: "개인 정보 보기",
  "https://mail.google.com/": "Gmail의 모든 메일 읽기, 작성, 전송, 삭제",
  "https://www.googleapis.com/auth/calendar": "모든 캘린더의 일정 보기, 수정, 공유, 삭제",
  "https://www.googleapis.com/auth/contacts.readonly": "연락처 보기 및 다운로드",
};

function eventsList(calId: string, url: URL, res: ServerResponse) {
  const map = events.get(calId);
  if (map === undefined) return send(res, 404, { error: { message: "Not Found" } });
  const token = url.searchParams.get("syncToken");
  const since = token === null ? 0 : Number(token);
  const items = [...map.values()].filter(
    (e) => (changedAt.get(`${calId}/${String(e["id"])}`) ?? 0) > since,
  );
  return send(res, 200, {
    kind: "calendar#events",
    items: token === null ? items.filter((e) => e["status"] !== "cancelled") : items,
    nextSyncToken: String(version),
  });
}

/** `<id>_<20261207T010000Z>` → 원래 회차 */
function instanceOf(calId: string, id: string): { base: Json; original: Json } | null {
  const m = /^(.+)_(\d{8})(?:T(\d{6})Z)?$/.exec(id);
  if (m === null) return null;
  const base = events.get(calId)?.get(m[1] ?? "");
  if (base === undefined) return null;
  const d = m[2] ?? "";
  const date = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
  if (m[3] === undefined) return { base, original: { date } };
  const t = m[3];
  return {
    base,
    original: {
      dateTime: `${date}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}Z`,
      timeZone: TZ,
    },
  };
}

createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const path = url.pathname;
    const method = req.method ?? "GET";

    if (path === "/health") return send(res, 200, { ok: true });

    // ── OAuth 동의 화면 ──
    if (path === "/o/oauth2/v2/auth") {
      const q = url.searchParams;
      if (q.get("client_id") !== CLIENT_ID)
        return send(
          res,
          400,
          page("오류", "<h1>잘못된 클라이언트</h1><p class=muted>invalid_client</p>"),
        );
      if (q.get("code_challenge_method") !== "S256")
        return send(res, 400, page("오류", "<h1>PKCE가 필요합니다</h1>"));
      const scopes = (q.get("scope") ?? "").split(" ").filter(Boolean);
      const approve = new URL("/approve", url);
      for (const k of ["redirect_uri", "state", "code_challenge", "scope"])
        approve.searchParams.set(k, q.get(k) ?? "");
      const deny = new URL(q.get("redirect_uri") ?? "/");
      deny.searchParams.set("error", "access_denied");
      deny.searchParams.set("state", q.get("state") ?? "");
      return send(
        res,
        200,
        page(
          "Google 계정으로 로그인",
          `<h1>Desk Station에서 Google 계정에 액세스하려고 합니다</h1><p class=muted>${EMAIL}</p>
<p>Desk Station에서 다음 작업을 허용합니다.</p><ul>${scopes.map((s) => `<li>${esc(SCOPE_LABEL[s] ?? s)}</li>`).join("")}</ul>
<div class=btns><a class="btn ghost" href="${esc(deny.toString())}">취소</a><a class="btn primary" id="allow" href="${esc(approve.toString())}">허용</a></div>`,
        ),
      );
    }
    if (path === "/approve") {
      const q = url.searchParams;
      const code = `mock-code-${randomBytes(8).toString("hex")}`;
      codes.set(code, {
        challenge: q.get("code_challenge") ?? "",
        scope: q.get("scope") ?? "",
        redirectUri: q.get("redirect_uri") ?? "",
      });
      const back = new URL(q.get("redirect_uri") ?? "/");
      back.searchParams.set("code", code);
      back.searchParams.set("state", q.get("state") ?? "");
      back.searchParams.set("scope", q.get("scope") ?? "");
      res.writeHead(302, { location: back.toString() });
      return res.end();
    }
    if (path === "/token" && method === "POST") {
      const form = new URLSearchParams(await bodyOf(req));
      if (form.get("client_id") !== CLIENT_ID || form.get("client_secret") !== CLIENT_SECRET)
        return send(res, 401, { error: "invalid_client" });
      if (form.get("grant_type") === "authorization_code") {
        const c = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        if (c === undefined || c.redirectUri !== form.get("redirect_uri"))
          return send(res, 400, { error: "invalid_grant" });
        const challenge = createHash("sha256")
          .update(form.get("code_verifier") ?? "")
          .digest("base64url");
        if (challenge !== c.challenge)
          return send(res, 400, {
            error: "invalid_grant",
            error_description: "PKCE verification failed",
          });
        const t = issue();
        return send(res, 200, {
          access_token: t.access,
          refresh_token: t.refresh,
          expires_in: 3599,
          scope: c.scope,
          token_type: "Bearer",
        });
      }
      if (form.get("grant_type") === "refresh_token") {
        if (!refreshTokens.has(form.get("refresh_token") ?? ""))
          return send(res, 400, { error: "invalid_grant" });
        const t = issue();
        return send(res, 200, { access_token: t.access, expires_in: 3599, token_type: "Bearer" });
      }
      return send(res, 400, { error: "unsupported_grant_type" });
    }
    if (path === "/userinfo") {
      if (!authorized(req)) return send(res, 401, { error: "invalid_token" });
      return send(res, 200, {
        sub: "1234567890",
        email: EMAIL,
        email_verified: true,
        name: "Owner",
      });
    }

    // ── 테스트 제어 / 확인 화면 ──
    if (path === "/__test/events" && method === "GET") {
      const calId = url.searchParams.get("calendarId") ?? "primary";
      return send(res, 200, { items: [...(events.get(calId)?.values() ?? [])] });
    }
    if (path === "/__test/events" && method === "POST") {
      const b = jsonOf(await bodyOf(req));
      const ev =
        typeof b["event"] === "object" && b["event"] !== null
          ? Object.fromEntries(Object.entries(b["event"]))
          : {};
      put(typeof b["calendarId"] === "string" ? b["calendarId"] : "primary", {
        status: "confirmed",
        ...ev,
      });
      return send(res, 200, { ok: true });
    }
    if (path === "/__view") {
      const rows = [...(events.get("primary")?.values() ?? [])]
        .filter((e) => e["status"] !== "cancelled")
        .map((e) => {
          const s = e["start"];
          const when = typeof s === "object" && s !== null ? String(Object.values(s)[0] ?? "") : "";
          return `<tr><td>${esc(typeof e["summary"] === "string" ? e["summary"] : "")}</td><td>${esc(when)}</td><td>${e["recurrence"] === undefined ? (e["recurringEventId"] === undefined ? "" : "회차 변경") : "반복"}</td></tr>`;
        })
        .join("");
      return send(
        res,
        200,
        page(
          "Google Calendar",
          `<h1>Google Calendar — ${EMAIL}</h1><p class=muted>목 서버에 저장된 일정 (Desk Station에서 만든 일정 포함)</p><table><tr><th>제목</th><th>시작</th><th></th></tr>${rows}</table>`,
        ),
      );
    }

    // ── Calendar API v3 ──
    if (path.startsWith("/calendar/v3/") || path.startsWith("/v1/people/")) {
      if (!authorized(req))
        return send(res, 401, {
          error: { code: 401, message: "Request had invalid authentication credentials." },
        });
    }
    if (path === "/calendar/v3/users/me/calendarList")
      return send(res, 200, {
        items: calendars.map((c) => ({ ...c, timeZone: TZ, primary: c.id === "primary" })),
      });
    const m = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(path);
    if (m !== null) {
      const calId = decodeURIComponent(m[1] ?? "");
      const id = m[2] === undefined ? undefined : decodeURIComponent(m[2]);
      const map = events.get(calId);
      if (map === undefined) return send(res, 404, { error: { message: "Not Found" } });
      if (method === "GET" && id === undefined) return eventsList(calId, url, res);
      const cal = calendars.find((c) => c.id === calId);
      if (method !== "GET" && cal?.accessRole !== "owner")
        return send(res, 403, { error: { message: "Forbidden" } });
      if (method === "POST" && id === undefined) {
        const b = jsonOf(await bodyOf(req));
        const newId = `web${randomBytes(5).toString("hex")}`;
        put(calId, { ...b, id: newId, status: "confirmed" });
        return send(res, 200, map.get(newId));
      }
      if (id === undefined) return send(res, 405, { error: { message: "Method Not Allowed" } });
      const existing = map.get(id);
      const inst = existing === undefined ? instanceOf(calId, id) : null;
      if (existing === undefined && inst === null)
        return send(res, 404, { error: { message: "Not Found" } });
      const ifMatch = req.headers["if-match"];
      if (existing !== undefined && typeof ifMatch === "string" && ifMatch !== existing["etag"])
        return send(res, 412, { error: { message: "Precondition Failed" } });
      if (method === "PATCH" || method === "PUT") {
        const b = jsonOf(await bodyOf(req));
        const base = existing ?? {
          id,
          status: "confirmed",
          recurringEventId: inst?.base["id"],
          originalStartTime: inst?.original,
          summary: inst?.base["summary"],
          start: inst?.original,
          end: inst?.original,
        };
        put(calId, { ...base, ...b, id });
        return send(res, 200, map.get(id));
      }
      if (method === "DELETE") {
        const base = existing ?? {
          id,
          recurringEventId: inst?.base["id"],
          originalStartTime: inst?.original,
        };
        put(calId, { ...base, id, status: "cancelled" });
        return send(res, 204, "");
      }
    }

    // ── People API ──
    if (path === "/v1/people/me/connections")
      return send(res, 200, { connections: people, totalPeople: people.length });

    // ── Microsoft (OAuth v2.0 + Graph 캘린더) ──
    const msAuth = /^\/([A-Za-z0-9.-]+)\/oauth2\/v2\.0\/(authorize|token)$/.exec(path);
    if (msAuth?.[2] === "authorize") {
      const q = url.searchParams;
      if (q.get("client_id") !== MS_CLIENT_ID)
        return send(res, 400, page("오류", "<h1>잘못된 클라이언트</h1>"));
      const scopes = (q.get("scope") ?? "").split(" ").filter(Boolean);
      const approve = new URL("/approve", url);
      for (const k of ["redirect_uri", "state", "code_challenge", "scope"])
        approve.searchParams.set(k, q.get(k) ?? "");
      return send(
        res,
        200,
        page(
          "Microsoft 계정",
          `<h1>Microsoft 계정 — 요청한 권한</h1><p class=muted>${MS_EMAIL} · Desk Station</p>
<ul>${scopes.map((s) => `<li>${esc(MS_SCOPE_LABEL[s] ?? s)}</li>`).join("")}</ul>
<div class=btns><a class="btn primary" id="allow" href="${esc(approve.toString())}">수락</a></div>`,
          "microsoft",
        ),
      );
    }
    if (msAuth?.[2] === "token" && method === "POST") {
      const form = new URLSearchParams(await bodyOf(req));
      if (form.get("client_id") !== MS_CLIENT_ID || form.get("client_secret") !== MS_CLIENT_SECRET)
        return send(res, 401, { error: "invalid_client" });
      const graphScope = "openid email profile offline_access User.Read Calendars.ReadWrite";
      if (form.get("grant_type") === "authorization_code") {
        const c = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const challenge = createHash("sha256")
          .update(form.get("code_verifier") ?? "")
          .digest("base64url");
        if (c === undefined || challenge !== c.challenge)
          return send(res, 400, { error: "invalid_grant" });
        const t = issue();
        return send(res, 200, {
          access_token: t.access,
          refresh_token: t.refresh,
          expires_in: 3599,
          scope: graphScope,
          token_type: "Bearer",
        });
      }
      if (form.get("grant_type") === "refresh_token") {
        if (!refreshTokens.has(form.get("refresh_token") ?? ""))
          return send(res, 400, { error: "invalid_grant" });
        const t = issue();
        // Microsoft는 리프레시 토큰을 회전한다
        return send(res, 200, {
          access_token: t.access,
          refresh_token: t.refresh,
          expires_in: 3599,
          scope: graphScope,
          token_type: "Bearer",
        });
      }
      return send(res, 400, { error: "unsupported_grant_type" });
    }
    if (path.startsWith("/v1.0/")) {
      if (!authorized(req))
        return send(res, 401, {
          error: { code: "InvalidAuthenticationToken", message: "Access token is empty." },
        });
      const p = path.slice("/v1.0".length);
      if (p === "/me")
        return send(res, 200, {
          mail: MS_EMAIL,
          userPrincipalName: MS_EMAIL,
          displayName: "Owner",
        });
      if (p === "/me/calendars")
        return send(res, 200, {
          value: [
            {
              id: "outlook-cal",
              name: "Outlook 캘린더",
              hexColor: "#0078d4",
              canEdit: true,
              isDefaultCalendar: true,
            },
          ],
        });
      if (p === "/me/calendars/outlook-cal/calendarView/delta") {
        const token = url.searchParams.get("$deltatoken");
        const since = token === null ? 0 : Number(token);
        const items = [...msEvents.values()].filter(
          (e) => (msChanged.get(String(e["id"])) ?? 0) > since,
        );
        const value =
          token === null
            ? items.filter((e) => e["isCancelled"] !== true)
            : items.map((e) =>
                e["isCancelled"] === true ? { id: e["id"], "@removed": { reason: "deleted" } } : e,
              );
        return send(res, 200, {
          value,
          "@odata.deltaLink": `${url.origin}/v1.0/me/calendars/outlook-cal/calendarView/delta?$deltatoken=${msVersion}`,
        });
      }
      if (p === "/me/calendars/outlook-cal/events" && method === "POST") {
        const b = jsonOf(await bodyOf(req));
        const id = `ms-web-${randomBytes(4).toString("hex")}`;
        msPut({ ...b, id, type: "singleInstance" });
        return send(res, 201, msEvents.get(id));
      }
      const em = /^\/me\/events\/([^/]+)$/.exec(p);
      if (em !== null) {
        const id = decodeURIComponent(em[1] ?? "");
        const prev = msEvents.get(id);
        if (method === "GET")
          return prev === undefined
            ? send(res, 404, { error: { message: "nf" } })
            : send(res, 200, prev);
        if (prev === undefined) return send(res, 404, { error: { message: "nf" } });
        if (method === "PATCH") {
          const b = jsonOf(await bodyOf(req));
          msPut({
            ...prev,
            ...b,
            id,
            type: prev["type"] === "occurrence" ? "exception" : prev["type"],
          });
          return send(res, 200, msEvents.get(id));
        }
        if (method === "DELETE") {
          msPut({ ...prev, isCancelled: true });
          return send(res, 204, "");
        }
      }
    }
    if (path === "/__test/ms-events") return send(res, 200, { items: [...msEvents.values()] });

    // ── Gmail API / Mailgun / 테스트 메일 서버 제어 (4단계) ──
    if (
      await handleMail(req, res, url, {
        authorized,
        email: EMAIL,
        page: (t, inner) => page(t, inner),
      })
    )
      return;

    return send(res, 404, { error: { message: `no route ${method} ${path}` } });
  })().catch((err: unknown) => send(res, 500, { error: { message: String(err) } }));
}).listen(PORT, "0.0.0.0", () => {
  console.log(`mock google listening on ${PORT}`);
});
