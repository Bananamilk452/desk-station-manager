import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cacheControlFor, webStatic } from "./static.ts";

describe("cacheControlFor", () => {
  it("hashed assets are immutable, shell files are revalidated", () => {
    expect(cacheControlFor("/assets/index-abc123.js")).toContain("immutable");
    expect(cacheControlFor("/sw.js")).toBe("no-cache");
    expect(cacheControlFor("/index.html")).toBe("no-cache");
    expect(cacheControlFor("/manifest.webmanifest")).toBe("no-cache");
    expect(cacheControlFor("/")).toBe("no-cache");
    expect(cacheControlFor("/icons/icon-192.png")).toBe("public, max-age=86400");
  });
});

describe("webStatic", () => {
  let dir = "";
  let app: Hono;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "desk-static-"));
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>shell</title>");
    writeFileSync(join(dir, "sw.js"), "self.x = 1;");
    const js = "console.log('app');".repeat(100);
    writeFileSync(join(dir, "assets", "index-abc.js"), js);
    writeFileSync(join(dir, "assets", "index-abc.js.gz"), gzipSync(js));
    const mw = webStatic(dir);
    if (mw === null) throw new Error("no middleware");
    app = new Hono();
    app.use("*", mw);
    app.get("/api/health", (c) => c.json({ ok: true }));
    app.notFound((c) => c.text("Not Found", 404));
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("serves precompressed assets with immutable caching", async () => {
    const res = await app.request("/assets/index-abc.js", {
      headers: { "accept-encoding": "br, gzip" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(res.headers.get("vary")).toContain("Accept-Encoding");
  });

  it("serves uncompressed when the client does not accept encodings", async () => {
    const res = await app.request("/assets/index-abc.js");
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(await res.text()).toContain("console.log");
  });

  it("falls back to index.html for SPA routes without caching", async () => {
    const res = await app.request("/app/mail");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<title>shell</title>");
    expect(res.headers.get("cache-control")).toBe("no-cache");
  });

  it("does not answer missing files with index.html (would poison the SW cache)", async () => {
    const res = await app.request("/assets/old-hash.js");
    expect(res.status).toBe(404);
  });

  it("sw.js is always revalidated", async () => {
    const res = await app.request("/sw.js");
    expect(res.headers.get("cache-control")).toBe("no-cache");
  });

  it("leaves /api to the API routes", async () => {
    const res = await app.request("/api/health");
    expect(await res.json()).toEqual({ ok: true });
  });
});
