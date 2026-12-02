import { defineModule } from "@desk/module-sdk";
import { defineServerModule } from "@desk/module-sdk/server";
import { schema } from "@desk/db";
import { TEST_DATABASE_URL } from "@desk/db/testing";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { completeSetup, createHarness, type Harness } from "../test/harness.ts";

const onSettingsChange = vi.fn<(v: Record<string, unknown>) => Promise<void>>(() =>
  Promise.resolve(),
);

const testModule = defineServerModule({
  manifest: defineModule({
    id: "testmod",
    name: "테스트 모듈",
    version: "1.0.0",
    icon: "🧪",
    app: { defaultSize: { w: 400, h: 300 } },
    settings: {
      scope: "system",
      schema: z.object({
        greeting: z.string().max(10).default("hi"),
        apiKey: z.string().optional(),
      }),
      secrets: ["apiKey"],
    },
    notifications: [
      { id: "testmod.ping", name: "핑", defaultChannel: "auto", defaultEnabled: true },
      {
        id: "testmod.burst",
        name: "폭주",
        defaultChannel: "auto",
        defaultEnabled: true,
        rateLimitPerMinute: 3,
      },
    ],
  }),
  routes: (ctx) =>
    new Hono()
      .get("/hello", async (c) =>
        c.json({
          greeting: (await ctx.getSettings())["greeting"],
          key: await ctx.getSecret("apiKey"),
        }),
      )
      .post("/ping", async (c) => {
        await ctx.notify({ category: "testmod.burst", title: "ping", tag: "ping" });
        return c.json({ ok: true });
      }).fetch,
  health: () => Promise.resolve({ status: "degraded", message: "test" }),
  onSettingsChange: (v) => onSettingsChange(v),
});

const DEVICE = { "x-desk-device": "device-abc-123" };

describe.skipIf(TEST_DATABASE_URL === undefined)(
  "모듈/설정/알림 (T1.33~T1.40, T1.51~T1.61)",
  () => {
    let h: Harness;
    beforeEach(async () => {
      onSettingsChange.mockClear();
      h = await createHarness({ modules: [testModule] });
    });
    afterEach(async () => {
      await h.close();
    });

    it("GET /api/modules: 직렬화 가능한 매니페스트(설정은 JSON Schema), 내장 모듈은 제외", async () => {
      const { client } = await completeSetup(h);
      const r = await client.json<{
        items: Array<{
          id: string;
          settings?: { jsonSchema: Record<string, unknown>; secrets: string[] };
        }>;
      }>("GET", "/api/modules");
      expect(r.body.items.map((m) => m.id)).toEqual(["testmod"]);
      expect(r.body.items[0]?.settings?.secrets).toEqual(["apiKey"]);
      expect(r.body.items[0]?.settings?.jsonSchema).toMatchObject({
        type: "object",
        properties: { greeting: { type: "string" } },
      });
      expect((await client.json("GET", "/api/modules/health")).body).toEqual({
        testmod: { status: "degraded", message: "test" },
      });
    });

    it("모듈 라우트는 /api/modules/<id>/에 마운트되고 인증이 먼저 적용된다", async () => {
      const { client } = await completeSetup(h);
      expect((await h.client().json("GET", "/api/modules/testmod/hello")).status).toBe(401);
      expect((await client.json("GET", "/api/modules/testmod/hello")).body).toEqual({
        greeting: "hi",
        key: null,
      });
      expect((await client.json("GET", "/api/modules/nope/hello")).status).toBe(404);
      const missing = await client.json("GET", "/api/does-not-exist");
      expect(missing).toEqual({
        status: 404,
        body: { error: { code: "NOT_FOUND", message: expect.any(String) } },
      });
    });

    it("설정: zod 검증, 시크릿 분리 암호화 저장, 시크릿 조회는 재인증 필요, onSettingsChange 호출", async () => {
      const { client } = await completeSetup(h);
      expect(
        (
          await client.json("PUT", "/api/settings/testmod", {
            values: { greeting: "x".repeat(20) },
          })
        ).status,
      ).toBe(400);

      const saved = await client.json("PUT", "/api/settings/testmod", {
        values: { greeting: "안녕", apiKey: "sk-test-1234567890" },
      });
      expect(saved.body).toEqual({
        moduleId: "testmod",
        scope: "system",
        values: { greeting: "안녕" },
        secrets: { apiKey: true },
      });
      expect(JSON.stringify(saved.body)).not.toContain("sk-test");
      expect(onSettingsChange).toHaveBeenCalledWith({ greeting: "안녕" });

      // settings 테이블에는 시크릿이 없고, secrets 테이블에는 암호문만 있다
      const rows = await h.tdb.db.select().from(schema.settings);
      expect(JSON.stringify(rows)).not.toContain("sk-test");
      const secretRows = await h.tdb.db.select().from(schema.secrets);
      expect(JSON.stringify(secretRows)).not.toContain("sk-test");

      // 시크릿 필드를 빼고 저장하면 유지된다
      await client.json("PUT", "/api/settings/testmod", { values: { greeting: "hello" } });
      expect((await client.json("GET", "/api/modules/testmod/hello")).body).toEqual({
        greeting: "hello",
        key: "sk-test-1234567890",
      });

      // 감사 로그에는 필드 이름만 남는다
      const audit = await client.json<{ items: Array<{ action: string; meta: unknown }> }>(
        "GET",
        "/api/audit?action=settings.update",
      );
      expect(JSON.stringify(audit.body)).not.toContain("sk-test");

      await h.tdb.db.update(schema.sessions).set({ reauthAt: null });
      expect((await client.json("GET", "/api/settings/testmod/secrets/apiKey")).status).toBe(403);
      await client.json("POST", "/api/auth/reauth/password", {
        password: "correct horse battery staple",
      });
      expect((await client.json("GET", "/api/settings/testmod/secrets/apiKey")).body).toEqual({
        value: "sk-test-1234567890",
      });
      expect((await client.json("GET", "/api/settings/testmod/secrets/greeting")).status).toBe(404);

      // null이면 삭제
      await client.json("PUT", "/api/settings/testmod", { values: { apiKey: null } });
      expect((await client.json("GET", "/api/settings/testmod")).body).toMatchObject({
        secrets: { apiKey: false },
      });
    });

    it("device 범위 설정은 기기 ID별로 저장된다", async () => {
      const { client } = await completeSetup(h);
      expect((await client.json("GET", "/api/settings/shell")).status).toBe(400);
      await client.json(
        "PUT",
        "/api/settings/shell",
        { values: { theme: "dark", layout: [] } },
        DEVICE,
      );
      expect(
        (await client.json("GET", "/api/settings/shell", undefined, DEVICE)).body,
      ).toMatchObject({ scope: "device", values: { theme: "dark" } });
      expect(
        (
          await client.json("GET", "/api/settings/shell", undefined, {
            "x-desk-device": "other-device-1",
          })
        ).body,
      ).toMatchObject({
        values: { theme: "system" },
      });
    });

    it("알림: SSE 활성 탭이 없으면 Push, 있으면 토스트만 (auto), 410 구독은 자동 정리", async () => {
      const { client } = await completeSetup(h);
      const endpoint = "https://fcm.googleapis.com/fcm/send/abc";
      const gone = "https://updates.push.services.mozilla.com/wpush/v2/gone";
      for (const ep of [endpoint, gone]) {
        const r = await client.json("POST", "/api/notifications/push/subscriptions", {
          endpoint: ep,
          keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) },
          deviceLabel: "test",
        });
        expect(r.status).toBe(200);
      }
      expect(
        (
          await client.json("POST", "/api/notifications/push/subscriptions", {
            endpoint: "https://192.168.0.1/x",
            keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) },
          })
        ).status,
      ).toBe(400);
      h.push.statusByEndpoint.set(gone, 410);

      // 활성 탭 없음 → push
      const r1 = await h.core.notifications.notify({ category: "testmod.ping", title: "one" });
      expect("id" in r1).toBe(true);
      expect(h.push.sent.map((s) => s.endpoint)).toEqual(expect.arrayContaining([endpoint, gone]));
      const subs = await client.json<{ items: unknown[] }>(
        "GET",
        "/api/notifications/push/subscriptions",
      );
      expect(subs.body.items).toHaveLength(1);

      // 활성 탭 있음 → 토스트만
      const events: Array<{ event: string; data: unknown }> = [];
      const connId = h.core.bus.connect("s", (e) => events.push(e), true);
      h.push.sent.length = 0;
      await h.core.notifications.notify({ category: "testmod.ping", title: "two" });
      expect(h.push.sent).toHaveLength(0);
      expect(events.at(-1)).toMatchObject({
        event: "notification",
        data: { toast: true, notification: { title: "two" } },
      });

      // 탭이 비활성으로 바뀌면 → push + SSE(toast:false)
      h.core.bus.setActive(connId, "s", false);
      await h.core.notifications.notify({ category: "testmod.ping", title: "three" });
      expect(h.push.sent).toHaveLength(1);
      expect(events.at(-1)).toMatchObject({ data: { toast: false } });

      // "항상 둘 다"
      h.core.bus.setActive(connId, "s", true);
      await client.json("PUT", "/api/settings/notifications", { values: { alwaysBoth: true } });
      h.push.sent.length = 0;
      await h.core.notifications.notify({ category: "testmod.ping", title: "four" });
      expect(h.push.sent).toHaveLength(1);
      expect(events.at(-1)).toMatchObject({ data: { toast: true } });
      h.core.bus.disconnect(connId);
    });

    it("알림: 같은 tag는 묶고, 카테고리 rate limit, 끄면 보내지 않는다", async () => {
      const { client } = await completeSetup(h);
      for (let i = 0; i < 5; i++) await client.json("POST", "/api/modules/testmod/ping");
      const list = await client.json<{
        items: Array<{ title: string; count: number }>;
        unreadCount: number;
      }>("GET", "/api/notifications?category=testmod.burst");
      expect(list.body.items).toHaveLength(1);
      expect(list.body.items[0]?.count).toBe(3); // 분당 3회 제한
      expect(list.body.unreadCount).toBeGreaterThanOrEqual(1);

      await client.json("PUT", "/api/notifications/prefs/testmod.ping", {
        enabled: false,
        channel: "auto",
      });
      const prefs = await client.json<{ categories: Array<{ id: string; enabled: boolean }> }>(
        "GET",
        "/api/notifications/prefs",
      );
      expect(prefs.body.categories.find((c) => c.id === "testmod.ping")?.enabled).toBe(false);
      expect(prefs.body.categories.map((c) => c.id)).toEqual(
        expect.arrayContaining(["security.login_failed", "notifications.test", "testmod.ping"]),
      );
      expect(await h.core.notifications.notify({ category: "testmod.ping", title: "x" })).toEqual({
        skipped: "disabled",
      });
      await expect(
        h.core.notifications.notify({ category: "unknown.cat", title: "x" }),
      ).rejects.toThrow(/알 수 없는 알림 카테고리/);
    });

    it("알림 센터: 읽음/전체 읽음/삭제/필터, 테스트 알림", async () => {
      const { client } = await completeSetup(h);
      const t = await client.json<{ id: string }>("POST", "/api/notifications/test", {
        channel: "both",
      });
      expect(t.status).toBe(200);
      await h.core.notifications.notify({ category: "testmod.ping", title: "a" });
      let list = await client.json<{
        items: Array<{ id: string; readAt: string | null; actions: unknown }>;
        unreadCount: number;
      }>("GET", "/api/notifications");
      expect(list.body.items).toHaveLength(2);
      expect(list.body.unreadCount).toBe(2);

      await client.json("POST", `/api/notifications/${t.body.id}/read`);
      list = await client.json("GET", "/api/notifications?filter=unread");
      expect(list.body.items).toHaveLength(1);

      // 액션 버튼 처리
      expect((await client.json("POST", `/api/notifications/${t.body.id}/actions/ok`)).status).toBe(
        200,
      );
      expect(
        (await client.json("POST", `/api/notifications/${t.body.id}/actions/evil`)).status,
      ).toBe(400);

      await client.json("POST", "/api/notifications/read-all");
      expect(
        (await client.json<{ unreadCount: number }>("GET", "/api/notifications")).body.unreadCount,
      ).toBe(0);
      expect((await client.json("DELETE", "/api/notifications/read")).body).toEqual({ deleted: 2 });
      expect((await client.json("DELETE", `/api/notifications/${t.body.id}`)).status).toBe(404);
    });

    it("알림 발송은 작업 큐를 거친다", async () => {
      await completeSetup(h);
      const spy = vi.spyOn(h.core.jobs, "enqueue");
      await h.core.notifications.notify({ category: "testmod.ping", title: "q" });
      expect(spy).toHaveBeenCalledWith(
        "notifications.deliver",
        expect.objectContaining({ id: expect.any(String) }),
      );
    });
  },
);
