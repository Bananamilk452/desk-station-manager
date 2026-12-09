import { AppError } from "@desk/shared";
import { beforeEach, describe, expect, it } from "vitest";
import type { AuditEntry, AuditService } from "../core/audit.ts";
import { clearRegisteredSecrets, scrubString } from "../core/redact.ts";
import type { SecretStore } from "../core/secrets.ts";
import {
  buildRequest,
  createDestinationService,
  escapeSlack,
  mergeInput,
  type StoredDestination,
} from "./destinations.ts";
import type { PostRequest, PostResponse } from "./outbound.ts";

// 🔒 웹훅 보내기 대상 (ADR 056): 재인증, 비밀 값 비노출, 멘션/서식 주입 방지, 저장 값 재검사

const DISCORD = "https://discord.com/api/webhooks/123456/SECRET_DISCORD_TOKEN_abcdef";
const TG_TOKEN = "123456789:AAHsecretTelegramTokenValue_123456";

function fakeSecrets(): SecretStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get: (k) => Promise.resolve(data.get(k) ?? null),
    set: (k, v) => {
      data.set(k, v);
      return Promise.resolve();
    },
    delete: (k) => {
      data.delete(k);
      return Promise.resolve();
    },
    listKeys: (p) => Promise.resolve([...data.keys()].filter((k) => k.startsWith(p))),
  };
}

const ok = { reauthed: true, req: null, sessionId: null };
const noReauth = { reauthed: false, req: null, sessionId: null };

let secrets: ReturnType<typeof fakeSecrets>;
let audits: AuditEntry[];
let posts: PostRequest[];
let reply: PostResponse;

function service() {
  const audit: AuditService = {
    record: (e) => {
      audits.push(e);
      return Promise.resolve();
    },
    list: () => Promise.resolve({ items: [], nextCursor: null }),
  };
  return createDestinationService({
    secrets,
    audit,
    poster: (r) => {
      posts.push(r);
      return Promise.resolve(reply);
    },
  });
}

beforeEach(() => {
  secrets = fakeSecrets();
  audits = [];
  posts = [];
  reply = { status: 204, retryAfter: null, body: "" };
  clearRegisteredSecrets();
});

const stored = (p: Partial<StoredDestination>): StoredDestination => ({
  id: "00000000-0000-4000-8000-000000000001",
  name: "t",
  kind: "discord",
  allowPrivate: false,
  url: DISCORD,
  headers: {},
  botToken: null,
  chatId: null,
  createdAt: "",
  updatedAt: "",
  ...p,
});

describe("만들기/고치기", () => {
  it("재인증 없이는 만들거나 고칠 수 없다", async () => {
    const s = service();
    await expect(
      s.create({ kind: "discord", name: "알림", url: DISCORD }, noReauth),
    ).rejects.toMatchObject({ code: "REAUTH_REQUIRED" });
    const d = await s.create({ kind: "discord", name: "알림", url: DISCORD }, ok);
    await expect(s.update(d.id, { kind: "discord", name: "x" }, noReauth)).rejects.toMatchObject({
      code: "REAUTH_REQUIRED",
    });
  });

  it("응답과 감사 로그에 URL/토큰이 없다, 저장 값은 로그에서 가려진다", async () => {
    const s = service();
    const d = await s.create({ kind: "discord", name: "알림", url: DISCORD }, ok);
    const t = await s.create(
      { kind: "telegram", name: "텔레", botToken: TG_TOKEN, chatId: "-100123" },
      ok,
    );
    const out = JSON.stringify([d, t, await s.list(), audits]);
    expect(out).not.toContain("SECRET_DISCORD_TOKEN");
    expect(out).not.toContain(TG_TOKEN);
    expect(d.target).toBe("discord.com/api/webhooks/…");
    expect(scrubString(`err ${DISCORD}`)).not.toContain("SECRET_DISCORD_TOKEN");
    expect(scrubString(`bot${TG_TOKEN}`)).not.toContain(TG_TOKEN);
    expect(audits.map((a) => a.action)).toEqual([
      "automation.destination.create",
      "automation.destination.create",
    ]);
  });

  it("고칠 때 URL을 비우면 이전 값, 종류가 바뀌면 새 값 필요", async () => {
    const s = service();
    const d = await s.create({ kind: "discord", name: "a", url: DISCORD }, ok);
    await s.update(d.id, { kind: "discord", name: "b" }, ok);
    expect((await s.get(d.id))?.url).toBe(DISCORD);
    await expect(s.update(d.id, { kind: "slack", name: "b" }, ok)).rejects.toBeInstanceOf(AppError);
  });

  it("사설망/내부 주소는 저장 때 거부, 사설망 허용이면 LAN만", () => {
    const ids = { id: "00000000-0000-4000-8000-000000000002", now: "" };
    expect(() =>
      mergeInput({ kind: "json", name: "ha", url: "http://192.168.0.5:8123/x" }, null, ids),
    ).toThrow(AppError);
    expect(
      mergeInput(
        { kind: "json", name: "ha", url: "http://192.168.0.5:8123/x", allowPrivate: true },
        null,
        ids,
      ).url,
    ).toBe("http://192.168.0.5:8123/x");
    expect(() =>
      mergeInput(
        { kind: "json", name: "x", url: "http://gateway:8080/api", allowPrivate: true },
        null,
        ids,
      ),
    ).toThrow(AppError);
    expect(() =>
      mergeInput(
        { kind: "discord", name: "x", url: "http://10.0.0.1/", allowPrivate: true },
        null,
        ids,
      ),
    ).toThrow(/https/);
  });

  it("금지 헤더와 줄바꿈 값은 거부", () => {
    const ids = { id: "00000000-0000-4000-8000-000000000003", now: "" };
    const base = { kind: "json", name: "n", url: "https://example.com/hook" };
    expect(() => mergeInput({ ...base, headers: { Host: "evil" } }, null, ids)).toThrow(AppError);
    expect(() => mergeInput({ ...base, headers: { "X-A": "a\r\nX-B: b" } }, null, ids)).toThrow(
      AppError,
    );
    expect(mergeInput({ ...base, headers: { "X-Token": "abc" } }, null, ids).headers).toEqual({
      "x-token": "abc",
    });
  });
});

describe("메시지 모양", () => {
  it("Discord: 멘션을 막는다", () => {
    const r = buildRequest(stored({}), { message: "@everyone 긴급 <@123>" });
    const body: unknown = JSON.parse(r.body);
    expect(body).toMatchObject({
      content: "@everyone 긴급 <@123>",
      allowed_mentions: { parse: [] },
    });
    const e: unknown = JSON.parse(
      buildRequest(stored({}), { title: "제목", message: "본문", link: "https://x.test/a" }).body,
    );
    expect(e).toMatchObject({
      embeds: [{ title: "제목", description: "본문", url: "https://x.test/a" }],
      allowed_mentions: { parse: [] },
    });
  });

  it("Discord content는 2000자로 자른다", () => {
    const r = buildRequest(stored({}), { message: "가".repeat(5000) });
    const body = JSON.parse(r.body) as { content: string };
    expect(body.content.length).toBe(2000);
  });

  it("Slack: <!channel>, 링크 서식이 글자로 나간다", () => {
    expect(escapeSlack("<!channel> & <https://x|y>")).toBe(
      "&lt;!channel&gt; &amp; &lt;https://x|y&gt;",
    );
    const r = buildRequest(
      stored({ kind: "slack", url: "https://hooks.slack.com/services/T/B/x" }),
      {
        title: "새 메일",
        message: "<!here> 안녕",
      },
    );
    expect(JSON.parse(r.body)).toEqual({ text: "*새 메일*\n&lt;!here&gt; 안녕" });
  });

  it("Telegram: 서식 없이, 고정 호스트, 사설망 허용 없음", () => {
    const r = buildRequest(
      stored({ kind: "telegram", url: null, botToken: TG_TOKEN, chatId: "-100" }),
      { title: "T", message: "*m*" },
    );
    expect(r.url).toBe(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`);
    expect(r.allowPrivate).toBe(false);
    const body = JSON.parse(r.body) as Record<string, unknown>;
    expect(body).toMatchObject({ chat_id: "-100", text: "T\n\n*m*" });
    expect(body["parse_mode"]).toBeUndefined();
  });

  it("일반 JSON: payload 그대로 또는 기본 모양 + 헤더", () => {
    const d = stored({ kind: "json", url: "https://example.com/h", headers: { "x-token": "k" } });
    expect(JSON.parse(buildRequest(d, { payload: { a: 1 } }).body)).toEqual({ a: 1 });
    const r = buildRequest(d, { title: "t", meta: { runId: "r" } });
    expect(JSON.parse(r.body)).toEqual({ title: "t", runId: "r" });
    expect(r.headers).toEqual({ "x-token": "k" });
  });

  it("빈 메시지, 잘못된 링크, 64KB 초과는 거부", () => {
    expect(() => buildRequest(stored({}), {})).toThrow(AppError);
    expect(() => buildRequest(stored({}), { message: "m", link: "javascript:alert(1)" })).toThrow(
      AppError,
    );
    expect(() =>
      buildRequest(stored({ kind: "json", url: "https://e.com/" }), {
        payload: { x: "a".repeat(70_000) },
      }),
    ).toThrow(/64KB/);
  });
});

describe("보내기", () => {
  it("성공하면 상태를 돌려주고, 실패 메시지에는 URL이 없다", async () => {
    const s = service();
    const d = await s.create({ kind: "discord", name: "알림", url: DISCORD }, ok);
    expect((await s.send(d.id, { message: "hi" }, AbortSignal.timeout(1000))).status).toBe(204);
    expect(posts[0]?.url.href).toBe(DISCORD);
    reply = { status: 404, retryAfter: null, body: `{"message":"Unknown Webhook ${DISCORD}"}` };
    const err = await s
      .send(d.id, { message: "hi" }, AbortSignal.timeout(1000))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err instanceof Error ? err.message : "").not.toContain("SECRET_DISCORD_TOKEN");
    reply = { status: 302, retryAfter: null, body: "" };
    await expect(s.send(d.id, { message: "hi" }, AbortSignal.timeout(1000))).rejects.toThrow(
      /리다이렉트/,
    );
  });

  it("저장된 값이 바뀌어 내부 주소가 되면 보내지 않는다 (DB 직접 수정)", async () => {
    const s = service();
    const d = await s.create({ kind: "json", name: "j", url: "https://example.com/h" }, ok);
    const key = `automation.destination:${d.id}`;
    const raw = JSON.parse(secrets.data.get(key) ?? "{}") as Record<string, unknown>;
    secrets.data.set(key, JSON.stringify({ ...raw, url: "http://169.254.169.254/latest" }));
    await expect(s.send(d.id, { title: "x" }, AbortSignal.timeout(1000))).rejects.toBeInstanceOf(
      AppError,
    );
    expect(posts).toHaveLength(0);
  });

  it("없는 대상/잘못된 ID는 NotFound", async () => {
    const s = service();
    await expect(s.send("nope", { message: "x" }, AbortSignal.timeout(1000))).rejects.toMatchObject(
      {
        code: "NOT_FOUND",
      },
    );
  });
});
