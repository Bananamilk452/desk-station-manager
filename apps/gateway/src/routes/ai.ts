import { runRequestSchema } from "@desk/module-ai-actions/shared/actions";
import { RESOURCE_KINDS } from "@desk/module-sdk";
import { AppError, ErrorCode } from "@desk/shared";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { requireReauth } from "../http/middleware.ts";
import { validate } from "../http/validate.ts";

// AI 액션 (T10.15, T10.17)과 AI 금지 폴더 (T10.18, T10.22) API

const idParam = z.object({ id: z.uuid() });

const policyInput = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("mail_folder"),
    accountId: z.uuid(),
    target: z.string().min(1).max(1000),
  }),
  z.object({ kind: z.literal("path"), target: z.string().min(1).max(4096) }),
]);

export function aiActionRoutes(core: Core) {
  return new Hono<AppEnv>()
    .get("/", async (c) => c.json(await core.aiActions.list()))
    .post("/run", validate("json", runRequestSchema), async (c) => {
      const body = c.req.valid("json");
      // 검증/AI 금지/모델 확인은 스트림을 열기 전에 끝낸다 (오류는 일반 JSON 응답)
      const prepared = await core.aiActions.prepare(body);
      return streamSSE(c, async (stream) => {
        const ac = new AbortController();
        stream.onAbort(() => ac.abort());
        const send = (event: string, data: unknown) =>
          stream.writeSSE({ event, data: JSON.stringify(data) });
        try {
          await core.aiActions.run(
            prepared,
            {
              meta: (m) => send("meta", m),
              delta: (text) => send("delta", { text }),
              result: (r) => send("result", r),
            },
            ac.signal,
          );
        } catch (err) {
          const code = err instanceof AppError ? err.code : ErrorCode.Internal;
          const message =
            err instanceof AppError ? err.message : "AI 액션을 실행하지 못했습니다";
          if (!(err instanceof AppError)) core.logger.error({ err }, "ai action failed");
          await send("error", { code, message });
        }
        await send("done", {});
      });
    })
    .delete("/cache", async (c) => {
      const deleted = await core.aiActions.clearCache();
      await core.audit.record({
        action: "ai-actions.cache.clear",
        req: c.var.req,
        sessionId: c.var.session?.id ?? null,
        meta: { deleted },
      });
      return c.json({ deleted });
    });
}

export function aiPolicyRoutes(core: Core) {
  const audit = (c: { var: AppEnv["Variables"] }, action: string, target: string) =>
    core.audit.record({ action, target, req: c.var.req, sessionId: c.var.session?.id ?? null });
  return (
    new Hono<AppEnv>()
      .get("/", async (c) => c.json({ items: await core.aiPolicy.list() }))
      // 금지를 더하는 것은 보호를 늘리는 쪽이라 재인증 없이 한다
      .post("/", validate("json", policyInput), async (c) => {
        const item = await core.aiPolicy.add(c.req.valid("json"));
        await audit(c, "ai.policy.add", `${item.kind}:${item.target}`);
        return c.json(item);
      })
      // 🔒 금지를 푸는 것은 AI에 데이터가 들어가게 하므로 재인증이 필요하다
      .delete("/:id", requireReauth(core), validate("param", idParam), async (c) => {
        const removed = await core.aiPolicy.remove(c.req.valid("param").id);
        if (removed === null) throw new AppError(ErrorCode.NotFound, "항목을 찾을 수 없습니다");
        await audit(c, "ai.policy.remove", `${removed.kind}:${removed.target}`);
        return c.json({ ok: true });
      })
      .post(
        "/check",
        validate(
          "json",
          z.object({
            refs: z
              .array(z.object({ kind: z.enum(RESOURCE_KINDS), id: z.string().min(1).max(4096) }))
              .max(200),
          }),
        ),
        async (c) => {
          const { refs } = c.req.valid("json");
          const results = await Promise.all(
            refs.map(async (r) => ({ ...r, allowed: (await core.aiPolicy.check(r)).allowed })),
          );
          return c.json({ results });
        },
      )
  );
}
