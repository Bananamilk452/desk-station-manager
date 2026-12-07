import { onModuleError, validate } from "@desk/module-files/http";
import type { ModuleContext } from "@desk/module-sdk/server";
import { AppError, ErrorCode } from "@desk/shared";
import { Hono } from "hono";
import { z } from "zod";
import {
  DATE_RE,
  LINK_KINDS,
  linkInputSchema,
  listQuerySchema,
  moveInputSchema,
  projectInputSchema,
  taskInputSchema,
  taskPatchSchema,
} from "../shared/types.ts";
import { TaskError, type TaskService } from "./service.ts";

// 할 일 API (`/api/modules/tasks/*`, T10.3). 입력은 전부 zod로 검증한다.

const CODE: Record<TaskError["code"], ErrorCode> = {
  not_found: ErrorCode.NotFound,
  invalid: ErrorCode.ValidationFailed,
  conflict: ErrorCode.Conflict,
};

export async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof TaskError) throw new AppError(CODE[err.code], err.message);
    throw err;
  }
}

const idParam = z.object({ id: z.uuid() });
const dateParam = z.string().regex(DATE_RE);

export function createTasksApp(ctx: ModuleContext, svc: TaskService) {
  const app = new Hono()
    .get("/tasks", validate("query", listQuerySchema), async (c) =>
      c.json(await guard(() => svc.list(c.req.valid("query")))),
    )
    .post("/tasks", validate("json", taskInputSchema), async (c) =>
      c.json(await guard(() => svc.create(c.req.valid("json")))),
    )
    .get("/tasks/:id", validate("param", idParam), async (c) =>
      c.json(await guard(() => svc.detail(c.req.valid("param").id))),
    )
    .patch("/tasks/:id", validate("param", idParam), validate("json", taskPatchSchema), async (c) =>
      c.json(await guard(() => svc.update(c.req.valid("param").id, c.req.valid("json")))),
    )
    // 하위 작업까지 지우므로 confirm: true가 있어야 한다 (SPEC 10절 8항)
    .delete(
      "/tasks/:id",
      validate("param", idParam),
      validate("query", z.object({ confirm: z.literal("1") })),
      async (c) => {
        const ids = await guard(() => svc.remove(c.req.valid("param").id));
        await ctx.audit({
          action: "task.delete",
          target: c.req.valid("param").id,
          meta: { count: ids.length },
        });
        return c.json({ deleted: ids.length });
      },
    )
    .post("/tasks/:id/complete", validate("param", idParam), async (c) =>
      c.json(await guard(() => svc.complete(c.req.valid("param").id))),
    )
    .post("/tasks/:id/reopen", validate("param", idParam), async (c) =>
      c.json(await guard(() => svc.reopen(c.req.valid("param").id))),
    )
    .post(
      "/tasks/:id/move",
      validate("param", idParam),
      validate("json", moveInputSchema),
      async (c) =>
        c.json(await guard(() => svc.move(c.req.valid("param").id, c.req.valid("json")))),
    )
    .post(
      "/tasks/:id/links",
      validate("param", idParam),
      validate("json", linkInputSchema),
      async (c) =>
        c.json(await guard(() => svc.addLink(c.req.valid("param").id, c.req.valid("json")))),
    )
    .delete(
      "/tasks/:id/links/:linkId",
      validate("param", z.object({ id: z.uuid(), linkId: z.uuid() })),
      async (c) => {
        const p = c.req.valid("param");
        await guard(() => svc.removeLink(p.id, p.linkId));
        return c.json({ ok: true });
      },
    )
    // 다른 앱 화면의 "연결된 할 일"
    .get(
      "/linked",
      validate(
        "query",
        z.object({ kind: z.enum(LINK_KINDS), target: z.string().min(1).max(4096) }),
      ),
      async (c) => {
        const q = c.req.valid("query");
        return c.json({ items: await svc.linkedTo(q.kind, q.target) });
      },
    )
    // 캘린더 마감 레이어
    .get("/due", validate("query", z.object({ from: dateParam, to: dateParam })), async (c) => {
      const q = c.req.valid("query");
      return c.json({ items: await svc.dueBetween(q.from, q.to) });
    })
    .get("/projects", async (c) => c.json({ items: await svc.projects() }))
    .post("/projects", validate("json", projectInputSchema), async (c) =>
      c.json(await svc.createProject(c.req.valid("json"))),
    )
    .patch(
      "/projects/:id",
      validate("param", idParam),
      validate("json", projectInputSchema.partial().extend({ archived: z.boolean().optional() })),
      async (c) => {
        await guard(() => svc.updateProject(c.req.valid("param").id, c.req.valid("json")));
        return c.json({ ok: true });
      },
    )
    .delete("/projects/:id", validate("param", idParam), async (c) => {
      await guard(() => svc.removeProject(c.req.valid("param").id));
      return c.json({ ok: true });
    })
    .get("/tags", async (c) => c.json({ items: await svc.tags() }));
  app.onError(onModuleError((err) => ctx.logger.error({ err }, "tasks request failed")));
  return app;
}
