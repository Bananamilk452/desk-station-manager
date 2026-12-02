import { defineModule } from "@desk/module-sdk";
import { defineServerModule, REAUTH_HEADER } from "@desk/module-sdk/server";
import { schema } from "@desk/db";
import { TEST_DATABASE_URL } from "@desk/db/testing";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { completeSetup, createHarness, PASSWORD, type Harness } from "../test/harness.ts";

// 모듈 SDK v2 (ADR 012): kv, publish, jobs, 재인증 내부 헤더, paths

const published: unknown[] = [];

const v2Module = defineServerModule({
  manifest: defineModule({ id: "v2mod", name: "v2", version: "1.0.0", icon: "🧪" }),
  routes: (ctx) =>
    new Hono()
      .get("/reauth", (c) =>
        c.json({ reauthed: ctx.isReauthed(c.req.raw), raw: c.req.header(REAUTH_HEADER) ?? null }),
      )
      .put("/kv/:key", async (c) => {
        await ctx.kv.set(c.req.param("key"), await c.req.json());
        return c.json({ ok: true });
      })
      .get("/kv/:key", async (c) =>
        c.json({ value: await ctx.kv.get(c.req.param("key"), z.object({ n: z.number() })) }),
      )
      .post("/publish", (c) => {
        ctx.publish("tick", { at: 1 });
        return c.json({ ok: true });
      })
      .post("/job", async (c) => {
        await ctx.jobs.enqueue("work", { n: 2 });
        return c.json({ ok: true });
      })
      .get("/paths", (c) => c.json(ctx.paths)).fetch,
  init: async (ctx) => {
    await ctx.jobs.register("work", (data) => {
      published.push(data);
      return Promise.resolve();
    });
  },
});

describe.skipIf(TEST_DATABASE_URL === undefined)("모듈 SDK v2 (ADR 012)", () => {
  let h: Harness;

  beforeEach(async () => {
    published.length = 0;
    h = await createHarness({ modules: [v2Module] });
  });
  afterEach(async () => {
    await h.close();
  });

  it("클라이언트가 보낸 재인증 헤더는 지우고, 재인증한 세션에만 gateway가 붙인다", async () => {
    const { client } = await completeSetup(h);
    // 재인증 시각이 없는 세션으로 만든다
    await h.core.db.update(schema.sessions).set({ reauthAt: null });
    const forged = await client.json("GET", "/api/modules/v2mod/reauth", undefined, {
      [REAUTH_HEADER]: "1",
      "X-Desk-Other": "x",
    });
    expect(forged.body).toEqual({ reauthed: false, raw: null });

    const re = await client.json("POST", "/api/auth/reauth/password", { password: PASSWORD });
    expect(re.status).toBe(200);
    const ok = await client.json("GET", "/api/modules/v2mod/reauth");
    expect(ok.body).toEqual({ reauthed: true, raw: "1" });
  });

  it("kv는 모듈별로 저장하고 스키마로 검증해 읽는다", async () => {
    const { client } = await completeSetup(h);
    expect((await client.json("PUT", "/api/modules/v2mod/kv/a", { n: 1 })).status).toBe(200);
    expect((await client.json("GET", "/api/modules/v2mod/kv/a")).body).toEqual({ value: { n: 1 } });
    await client.json("PUT", "/api/modules/v2mod/kv/b", { n: "not a number" });
    expect((await client.json("GET", "/api/modules/v2mod/kv/b")).body).toEqual({ value: null });
    expect((await client.json("GET", "/api/modules/v2mod/kv/none")).body).toEqual({ value: null });
  });

  it("publish는 SSE 버스로 module 이벤트를 보내고, 작업 이름에는 모듈 접두사가 붙는다", async () => {
    const { client } = await completeSetup(h);
    const events: unknown[] = [];
    const conn = h.core.bus.connect("s", (e) => events.push(e));
    await client.json("POST", "/api/modules/v2mod/publish");
    h.core.bus.disconnect(conn);
    expect(events).toEqual([
      { event: "module", data: { moduleId: "v2mod", type: "tick", data: { at: 1 } } },
    ]);

    await client.json("POST", "/api/modules/v2mod/job");
    expect(published).toEqual([{ n: 2 }]);

    const paths = await client.json<{ data: string; cache: string }>(
      "GET",
      "/api/modules/v2mod/paths",
    );
    expect(paths.body.data).toBe(h.core.config.dataDir);
    expect(paths.body.cache).toBe(h.core.config.cacheDir);
  });
});
