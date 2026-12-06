import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { eq, schema, sql } from "@desk/db";
import { TEST_DATABASE_URL } from "@desk/db/testing";
import { serverModule as filesModule } from "@desk/module-files/server";
import { serverModule as notesModule } from "@desk/module-notes/server";
import type { ShareLink } from "@desk/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { completeSetup, createHarness, type Client, type Harness } from "../test/harness.ts";

// 11단계 통합 테스트: 공유 링크 (T11.13~T11.20) 🔒

const DAY = 24 * 60 * 60_000;
const tokenOf = (url: string) => new URL(url).pathname.split("/")[2] ?? "";

describe.skipIf(TEST_DATABASE_URL === undefined)("share links", () => {
  let h: Harness;
  let client: Client;
  let files: string;

  /** 로그인하지 않은 외부 방문자 (기본 IP는 인터넷) */
  const visit = async (
    url: string,
    init: { method?: string; headers?: Record<string, string>; body?: string; ip?: string } = {},
  ) =>
    h.app.request(`http://localhost:8080${url}`, {
      method: init.method ?? "GET",
      headers: {
        host: "localhost:8080",
        "x-forwarded-for": init.ip ?? "203.0.113.7",
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: init.body }),
    });

  const enable = async (values: Record<string, unknown> = {}) => {
    const r = await client.json("PUT", "/api/settings/share", {
      values: { enabled: true, ...values },
    });
    if (r.status !== 200) throw new Error(`enable failed ${JSON.stringify(r.body)}`);
  };
  const create = async (body: Record<string, unknown>) =>
    client.json<{ link: ShareLink; url: string }>("POST", "/api/shares", {
      expiresAt: new Date(Date.now() + DAY).toISOString(),
      ...body,
    });
  beforeEach(async () => {
    h = await createHarness({ modules: [filesModule, notesModule] });
    ({ client } = await completeSetup(h));
    files = path.join(h.core.config.dataDir, "files");
    mkdirSync(path.join(files, "Docs", "sub"), { recursive: true });
    mkdirSync(path.join(files, "Private"), { recursive: true });
    writeFileSync(path.join(files, "Docs", "report.txt"), "보고서 내용 0123456789");
    writeFileSync(path.join(files, "Docs", "sub", "deep.txt"), "deep");
    writeFileSync(path.join(files, "Docs", "page.html"), "<script>alert(1)</script>");
    writeFileSync(path.join(files, "Private", "secret.txt"), "secret");
  });
  afterEach(async () => {
    h.core.versions.stop();
    await h.close();
  });

  it("🔒 is off by default; turning it on and creating links both need a recent re-authentication", async () => {
    expect((await create({ path: "/Docs/report.txt" })).status).toBe(403);
    await h.core.db.update(schema.sessions).set({ reauthAt: null });
    const off = await client.json("PUT", "/api/settings/share", { values: { enabled: true } });
    expect(off.status).toBe(403);
    expect(off.body).toMatchObject({ error: { code: "REAUTH_REQUIRED" } });
    await h.core.db.update(schema.sessions).set({ reauthAt: new Date() });
    await enable();
    await h.core.db.update(schema.sessions).set({ reauthAt: null });
    const noReauth = await create({ path: "/Docs/report.txt" });
    expect(noReauth.body).toMatchObject({ error: { code: "REAUTH_REQUIRED" } });
    await h.core.db.update(schema.sessions).set({ reauthAt: new Date() });
    const ok = await create({ path: "/Docs/report.txt" });
    expect(ok.status).toBe(200);
    // 토큰은 응답에 한 번만, DB에는 해시만
    const token = tokenOf(ok.body.url);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const [row] = await h.core.db.select().from(schema.shareLinks);
    expect(row?.tokenHash).not.toContain(token);
    expect(JSON.stringify((await client.json("GET", "/api/shares")).body)).not.toContain(token);
    const audit = await h.core.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "share.create"));
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0])).not.toContain(token);
  });

  it("🔒 validates expiry (required, capped), path (no root/.desk/.agent/outside) and options", async () => {
    await enable({ maxExpiryDays: 10 });
    const far = await create({
      path: "/Docs/report.txt",
      expiresAt: new Date(Date.now() + 11 * DAY).toISOString(),
    });
    expect(far.status).toBe(400);
    const past = await create({
      path: "/Docs/report.txt",
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    expect(past.status).toBe(400);
    const missing = await client.json("POST", "/api/shares", { path: "/Docs/report.txt" });
    expect(missing.status).toBe(400);
    mkdirSync(path.join(files, ".agent", "skills"), { recursive: true });
    for (const p of ["/", "/.desk/trash", "/.agent/skills", "/../etc/passwd", "/Docs/none.txt"]) {
      expect({ p, status: (await create({ path: p })).status }).not.toEqual({ p, status: 200 });
    }
  });

  it("serves a minimal public page and attachment-only downloads with Range, counting downloads", async () => {
    await enable();
    const { body } = await create({ path: "/Docs/report.txt", maxDownloads: 2 });
    const token = tokenOf(body.url);
    const page = await visit(`/s/${token}`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("report.txt");
    expect(html).not.toMatch(/<script/i);
    expect(page.headers.get("content-security-policy")).toMatch(/default-src 'none'/);
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    expect(page.headers.get("cache-control")).toBe("no-store");

    const part = await visit(`/s/${token}/download`, { headers: { range: "bytes=5-" } });
    expect(part.status).toBe(206);
    const full = await visit(`/s/${token}/download`);
    expect(full.status).toBe(200);
    expect(full.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(full.headers.get("x-content-type-options")).toBe("nosniff");
    expect(full.headers.get("content-security-policy")).toMatch(/^sandbox/);
    expect(await full.text()).toBe("보고서 내용 0123456789");
    // 0이 아닌 Range는 세지 않는다 → 아직 1회
    let [row] = await h.core.db.select().from(schema.shareLinks);
    expect(row?.downloadCount).toBe(1);
    expect((await visit(`/s/${token}/download`)).status).toBe(200);
    [row] = await h.core.db.select().from(schema.shareLinks);
    expect(row?.downloadCount).toBe(2);
    // 횟수 초과: 없는 링크와 같은 응답
    const over = await visit(`/s/${token}/download`);
    const unknown = await visit(`/s/${"A".repeat(43)}`);
    expect(over.status).toBe(404);
    expect(await over.text()).toBe(await unknown.text());
    const log = await client.json<{ items: Array<{ result: string }> }>(
      "GET",
      `/api/shares/${body.link.id}/access`,
    );
    expect(log.body.items.map((i) => i.result)).toEqual(
      expect.arrayContaining(["view", "download", "denied"]),
    );
  });

  it("🔒 expired, revoked, disabled and moved targets answer exactly like unknown tokens", async () => {
    await enable();
    const unknownBody = await (await visit(`/s/${"B".repeat(43)}`)).text();
    const a = await create({ path: "/Docs/report.txt" });
    const b = await create({ path: "/Docs/report.txt" });
    const c = await create({ path: "/Docs/sub/deep.txt" });
    await h.core.db
      .update(schema.shareLinks)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.shareLinks.id, a.body.link.id));
    expect((await client.json("DELETE", `/api/shares/${b.body.link.id}`)).status).toBe(200);
    writeFileSync(path.join(files, "Docs", "sub", "deep.txt"), "x");
    const { renameSync } = await import("node:fs");
    renameSync(path.join(files, "Docs", "sub", "deep.txt"), path.join(files, "Docs", "moved.txt"));
    for (const url of [a.body.url, b.body.url, c.body.url, `http://x/s/short`]) {
      const res = await visit(new URL(url).pathname);
      expect({ url, status: res.status }).toEqual({ url, status: 404 });
      expect(await res.text()).toBe(unknownBody);
    }
    const live = await create({ path: "/Docs/report.txt" });
    await client.json("PUT", "/api/settings/share", { values: { enabled: false } });
    expect((await visit(new URL(live.body.url).pathname)).status).toBe(404);
  });

  it("🔒 password links: argon2 check, grant cookie scoped to the link, backoff per token+IP", async () => {
    await enable();
    const { body } = await create({ path: "/Docs/report.txt", password: "열려라 참깨" });
    const token = tokenOf(body.url);
    const form = await visit(`/s/${token}`);
    expect(form.status).toBe(401);
    expect(await form.text()).toContain('type="password"');
    expect((await visit(`/s/${token}/download`)).status).toBe(303);
    const post = (pw: string, ip = "203.0.113.9") =>
      visit(`/s/${token}`, {
        method: "POST",
        ip,
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ password: pw }).toString(),
      });
    for (let i = 0; i < 5; i++) expect((await post("wrong")).status).toBe(401);
    // 5번째 실패로 잠겼다 → 맞는 비밀번호도 기다려야 한다
    expect((await post("열려라 참깨")).status).toBe(429);
    // 다른 IP는 영향을 받지 않는다
    const ok = await post("열려라 참깨", "198.51.100.4");
    expect(ok.status).toBe(303);
    const cookie = ok.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(new RegExp(`Path=/s/${token}`));
    expect(cookie).toMatch(/HttpOnly/i);
    const grant = cookie.split(";")[0] ?? "";
    const page = await visit(`/s/${token}`, { headers: { cookie: grant } });
    expect(page.status).toBe(200);
    const dl = await visit(`/s/${token}/download`, { headers: { cookie: grant } });
    expect(await dl.text()).toBe("보고서 내용 0123456789");
    // 다른 링크에는 쓸 수 없다
    const other = await create({ path: "/Docs/sub/deep.txt", password: "다른 비밀" });
    expect(
      (await visit(`/s/${tokenOf(other.body.url)}`, { headers: { cookie: grant } })).status,
    ).toBe(401);
    const fails = await h.core.db
      .select()
      .from(schema.shareAccessLog)
      .where(eq(schema.shareAccessLog.result, "password_failed"));
    expect(fails).toHaveLength(5);
  });

  it("🔒 folder links list only regular files inside the folder and re-validate every request", async () => {
    await enable();
    // 폴더 밖(같은 볼륨)과 볼륨 밖을 가리키는 링크
    try {
      symlinkSync(path.join(files, "Private"), path.join(files, "Docs", "to-private"), "dir");
      symlinkSync(
        path.join(files, "Private", "secret.txt"),
        path.join(files, "Docs", "secret-link.txt"),
      );
    } catch {
      // Windows에서 권한이 없으면 링크 검사는 건너뛴다
    }
    const { body } = await create({ path: "/Docs" });
    const token = tokenOf(body.url);
    const html = await (await visit(`/s/${token}`)).text();
    expect(html).toContain("sub/deep.txt");
    expect(html).toContain("page.html");
    expect(html).not.toContain("secret");
    expect(html).not.toContain("<script>alert");
    const deep = await visit(`/s/${token}/download?path=${encodeURIComponent("sub/deep.txt")}`);
    expect(await deep.text()).toBe("deep");
    const htmlFile = await visit(`/s/${token}/download?path=page.html`);
    expect(htmlFile.headers.get("content-type")).toBe("application/octet-stream");
    expect(htmlFile.headers.get("content-disposition")).toMatch(/^attachment/);
    for (const p of [
      "../Private/secret.txt",
      "/../Private/secret.txt",
      "secret-link.txt",
      "to-private/secret.txt",
      "sub",
    ]) {
      const res = await visit(`/s/${token}/download?path=${encodeURIComponent(p)}`);
      expect({ p, status: res.status }).toEqual({ p, status: 404 });
    }
    const zip = await visit(`/s/${token}/zip`);
    expect(zip.status).toBe(200);
    expect(zip.headers.get("content-disposition")).toMatch(/attachment; filename="Docs.zip"/);
    const buf = Buffer.from(await zip.arrayBuffer());
    expect(buf.subarray(0, 2).toString()).toBe("PK");
    expect(buf.includes(Buffer.from("secret"))).toBe(false);
  });

  it("🔒 uses its own IP allowlist (internet by default, Q7) while the app stays on the main allowlist", async () => {
    await enable();
    const { body } = await create({ path: "/Docs/report.txt" });
    const p = new URL(body.url).pathname;
    expect((await visit(p, { ip: "8.8.8.8" })).status).toBe(200);
    expect((await visit("/api/health", { ip: "8.8.8.8" })).status).toBe(403);
    await enable({ ipAllowlist: ["10.0.0.0/8"] });
    expect((await visit(p, { ip: "8.8.8.8" })).status).toBe(403);
    expect((await visit(p, { ip: "10.1.2.3" })).status).toBe(200);
  });

  it("🔒 there is no share-creation path for agent tools or modules", () => {
    expect(h.core.modules.agentTools().some((t) => /share|link/i.test(t.name))).toBe(false);
    for (const m of h.core.modules.list()) {
      expect(Object.keys(m.ctx).some((k) => /share/i.test(k))).toBe(false);
    }
  });

  it("revoke is immediate and the sweep removes old links and access logs", async () => {
    await enable();
    const { body } = await create({ path: "/Docs/report.txt", notify: true });
    const token = tokenOf(body.url);
    expect((await visit(`/s/${token}/download`)).status).toBe(200);
    const notes = await h.core.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.category, "share.accessed"));
    expect(notes).toHaveLength(1);
    const r = await client.json<{ link: ShareLink }>("DELETE", `/api/shares/${body.link.id}`);
    expect(r.body.link.status).toBe("revoked");
    expect((await visit(`/s/${token}`)).status).toBe(404);
    await h.core.db
      .update(schema.shareLinks)
      .set({ revokedAt: sql`now() - interval '40 days'` })
      .where(eq(schema.shareLinks.id, body.link.id));
    const kept = await create({ path: "/Docs/report.txt" });
    await visit(new URL(kept.body.url).pathname);
    await h.core.db.update(schema.shareAccessLog).set({ at: sql`now() - interval '100 days'` });
    const swept = await h.core.share.sweep();
    expect(swept.links).toBe(1);
    expect(swept.logs).toBeGreaterThanOrEqual(1);
    expect((await client.json<{ items: unknown[] }>("GET", "/api/shares")).body.items).toHaveLength(
      1,
    );
  });
});
