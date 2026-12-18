import { AGENT_TOOL_RISKS } from "@desk/module-sdk";
import { AppError, ErrorCode, type AgentSkillsResponse } from "@desk/shared";
import { Hono } from "hono";
import { z } from "zod";
import { feedbackInputSchema } from "../agent/feedback.ts";
import { mcpServerInputSchema } from "../agent/mcp.ts";
import { importSkill } from "../agent/skill-import.ts";
import type { Skill } from "../agent/skills.ts";
import type { AppEnv } from "../context.ts";
import { skillEnabled, type Core } from "../core/index.ts";
import { requireReauth, requireSession } from "../http/middleware.ts";
import { validate } from "../http/validate.ts";

// 에이전트 API (T6.16~T6.27, T6.38, T6.42~T6.44, T6.53). 상태 바꾸는 MCP/스킬 관리와 메모리 전체 삭제는 재인증.

const idParam = z.object({ id: z.uuid() });
const textBody = z.object({ text: z.string().trim().min(1).max(20_000) });

function skillInfo(s: Skill, enabled: boolean) {
  return {
    name: s.name,
    description: s.description,
    source: s.source.kind,
    sourceId: s.source.id,
    enabled,
    license: s.license,
    compatibility: s.compatibility,
    allowedTools: s.allowedTools,
    metadata: s.metadata,
    files: s.files,
  };
}

export function agentRoutes(core: Core) {
  const audit = (
    c: { var: AppEnv["Variables"] },
    action: string,
    target: string | null,
    meta?: Record<string, unknown>,
  ) =>
    core.audit.record({
      action,
      target,
      req: c.var.req,
      sessionId: c.var.session?.id ?? null,
      ...(meta === undefined ? {} : { meta }),
    });

  const skillsResponse = async (): Promise<AgentSkillsResponse> => {
    const cat = await core.skills();
    const st = await core.agent.settings();
    return {
      skills: cat.skills.map((s) => skillInfo(s, skillEnabled(s, st))),
      shadowed: cat.shadowed.map((s) => skillInfo(s, false)),
      problems: cat.problems.map((p) => ({ dir: p.dir, source: p.source.kind, reason: p.reason })),
    };
  };

  return (
    new Hono<AppEnv>()
      .get("/status", async (c) =>
        c.json({
          llm: await core.llm.available("agent"),
          memory: {
            configured: core.memory.configured,
            ready: core.memory.configured && (await core.memory.ready()),
          },
          docs: core.config.docrunner?.url != null,
        }),
      )
      // 대화 (run)
      .get(
        "/runs",
        validate("query", z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) })),
        async (c) => c.json({ items: await core.agent.list(c.req.valid("query").limit) }),
      )
      .post("/runs", validate("json", textBody), async (c) => {
        if (!(await core.llm.available("agent")))
          throw new AppError(
            ErrorCode.LlmNotConfigured,
            "에이전트 모델이 설정되지 않았습니다. LLM 설정에서 모델을 고르세요",
          );
        const r = await core.agent.start(c.req.valid("json").text);
        await audit(c, "agent.start", r.runId);
        return c.json(r);
      })
      .get("/runs/:id", validate("param", idParam), async (c) =>
        c.json(await core.agent.get(c.req.valid("param").id)),
      )
      .post(
        "/runs/:id/messages",
        validate("param", idParam),
        validate("json", textBody),
        async (c) => {
          await core.agent.send(c.req.valid("param").id, c.req.valid("json").text);
          return c.json({ ok: true });
        },
      )
      .post("/runs/:id/stop", validate("param", idParam), async (c) => {
        await core.agent.stop(c.req.valid("param").id);
        return c.json({ ok: true });
      })
      .post("/runs/:id/resume", validate("param", idParam), async (c) => {
        await core.agent.resume(c.req.valid("param").id);
        return c.json({ ok: true });
      })
      // 10분 자동 승인 (ADR 063). 켤 때는 본인 확인
      .post(
        "/runs/:id/auto-approve",
        validate("param", idParam),
        validate("json", z.object({ enabled: z.boolean() })),
        async (c) => {
          const session = requireSession(c);
          return c.json(
            await core.agent.setAutoApprove(c.req.valid("param").id, {
              enabled: c.req.valid("json").enabled,
              reauthed: core.sessions.isReauthValid(session),
            }),
          );
        },
      )
      // 답변 피드백 (T15.18)
      .get("/runs/:id/feedback", validate("param", idParam), async (c) =>
        c.json({ items: await core.agentFeedback.forRun(c.req.valid("param").id) }),
      )
      .post(
        "/runs/:id/feedback",
        validate("param", idParam),
        validate("json", feedbackInputSchema),
        async (c) =>
          c.json(await core.agentFeedback.set(c.req.valid("param").id, c.req.valid("json"))),
      )
      // 평가 시나리오 후보로 내보내기 (docs/agent-eval.md)
      .get(
        "/feedback",
        validate(
          "query",
          z.object({
            rating: z.enum(["1", "-1"]).optional(),
            limit: z.coerce.number().int().min(1).max(500).default(100),
          }),
        ),
        async (c) => {
          const q = c.req.valid("query");
          return c.json({
            items: await core.agentFeedback.list({
              limit: q.limit,
              ...(q.rating === undefined ? {} : { rating: q.rating === "1" ? 1 : -1 }),
            }),
          });
        },
      )
      .delete("/runs/:id", validate("param", idParam), async (c) => {
        await core.agent.remove(c.req.valid("param").id);
        return c.json({ ok: true });
      })
      // 승인 (T6.20, T6.21)
      .get("/approvals", async (c) => c.json({ items: await core.agent.pendingApprovals() }))
      .post(
        "/approvals/:id",
        validate("param", idParam),
        validate(
          "json",
          z.object({
            approved: z.boolean(),
            userInput: z.record(z.string().max(64), z.string().max(1024)).optional(),
            remember: z.boolean().optional(),
          }),
        ),
        async (c) => {
          const session = requireSession(c);
          const body = c.req.valid("json");
          await core.agent.decide(c.req.valid("param").id, {
            approved: body.approved,
            via: "app",
            reauthed: core.sessions.isReauthValid(session),
            ...(body.userInput === undefined ? {} : { userInput: body.userInput }),
            ...(body.remember === true ? { remember: true } : {}),
          });
          return c.json({ ok: true });
        },
      )
      .get("/tools", async (c) => c.json({ items: await core.agent.toolCatalog() }))
      // 웹 검색 연결 테스트 (ADR 061). 설정에 저장된 백엔드로 검색 한 번 (Exa는 크레딧을 조금 쓴다)
      .post("/web-search/test", async (c) => {
        const r = await core.webSearchTest();
        await audit(c, "agent.web_search.test", null, { ok: r.ok });
        return c.json(r);
      })
      // 스킬 (T6.38)
      .get("/skills", async (c) => c.json(await skillsResponse()))
      .get(
        "/skills/:name",
        validate("param", z.object({ name: z.string().max(64) })),
        async (c) => {
          const s = (await core.skills()).skills.find((x) => x.name === c.req.valid("param").name);
          if (s === undefined) throw new AppError(ErrorCode.NotFound, "스킬을 찾을 수 없습니다");
          return c.json({ name: s.name, body: s.body, extra: s.extra, files: s.files });
        },
      )
      .put(
        "/skills/:name/enabled",
        validate("param", z.object({ name: z.string().max(64) })),
        validate("json", z.object({ enabled: z.boolean() })),
        async (c) => {
          const { name } = c.req.valid("param");
          const { enabled } = c.req.valid("json");
          const s = (await core.skills()).skills.find((x) => x.name === name);
          if (s === undefined) throw new AppError(ErrorCode.NotFound, "스킬을 찾을 수 없습니다");
          const st = await core.agent.settings();
          const values = await core.settings.getValues("agent");
          const skillsOn = new Set(st.skillsOn);
          const skillsOff = new Set(st.skillsOff);
          if (s.source.kind === "user") {
            if (enabled) skillsOn.add(name);
            else skillsOn.delete(name);
          } else if (enabled) skillsOff.delete(name);
          else skillsOff.add(name);
          await core.settings.save(
            "agent",
            { ...values, skillsOn: [...skillsOn], skillsOff: [...skillsOff] },
            { req: c.var.req },
          );
          await audit(c, "agent.skill.toggle", name, { enabled, source: s.source.kind });
          return c.json(await skillsResponse());
        },
      )
      .post("/skills/import", requireReauth(core), async (c) => {
        const ct = c.req.header("content-type") ?? "";
        if (!ct.startsWith("application/zip") && !ct.startsWith("application/octet-stream"))
          throw new AppError(ErrorCode.BadRequest, "zip 파일을 올려 주세요");
        const len = Number(c.req.header("content-length") ?? "0");
        if (len > 10 * 1024 * 1024)
          throw new AppError(ErrorCode.BadRequest, "스킬 zip은 10MB 이하여야 합니다");
        const buf = Buffer.from(await c.req.arrayBuffer());
        const r = await importSkill(buf, `${core.config.dataDir}/files/.agent/skills`);
        await audit(c, "agent.skill.import", r.name, { files: r.files });
        return c.json(r);
      })
      // MCP (T6.42~T6.44)
      .get("/mcp", async (c) => c.json({ items: await core.mcp.list() }))
      .post("/mcp", requireReauth(core), validate("json", mcpServerInputSchema), async (c) => {
        const id = await core.mcp.create(c.req.valid("json"));
        return c.json({ id, server: await core.mcp.refresh(id) });
      })
      .put(
        "/mcp/:id",
        requireReauth(core),
        validate("param", idParam),
        validate("json", mcpServerInputSchema),
        async (c) => {
          const { id } = c.req.valid("param");
          await core.mcp.update(id, c.req.valid("json"));
          return c.json({ server: await core.mcp.refresh(id) });
        },
      )
      .delete("/mcp/:id", requireReauth(core), validate("param", idParam), async (c) => {
        await core.mcp.remove(c.req.valid("param").id);
        return c.json({ ok: true });
      })
      .post("/mcp/:id/refresh", validate("param", idParam), async (c) =>
        c.json({ server: await core.mcp.refresh(c.req.valid("param").id) }),
      )
      .post("/mcp/:id/approve", requireReauth(core), validate("param", idParam), async (c) => {
        const { id } = c.req.valid("param");
        await core.mcp.approveTools(id);
        return c.json({ server: await core.mcp.refresh(id) });
      })
      .put(
        "/mcp/:id/enabled",
        requireReauth(core),
        validate("param", idParam),
        validate("json", z.object({ enabled: z.boolean() })),
        async (c) => {
          await core.mcp.setEnabled(c.req.valid("param").id, c.req.valid("json").enabled);
          return c.json({ ok: true });
        },
      )
      .put(
        "/mcp/:id/tools/:tool",
        requireReauth(core),
        validate("param", idParam.extend({ tool: z.string().min(1).max(128) })),
        validate("json", z.object({ enabled: z.boolean(), risk: z.enum(AGENT_TOOL_RISKS) })),
        async (c) => {
          const p = c.req.valid("param");
          await core.mcp.setToolPolicy(p.id, p.tool, c.req.valid("json"));
          return c.json({ ok: true });
        },
      )
      // 메모리 (T6.53)
      .get(
        "/memory",
        validate(
          "query",
          z.object({
            limit: z.coerce.number().int().min(1).max(200).default(50),
            offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
            q: z.string().max(200).optional(),
          }),
        ),
        async (c) => {
          const st = await core.agent.settings();
          if (!core.memory.configured || !(await core.memory.ready()))
            return c.json({ enabled: st.memoryEnabled, available: false, items: [], total: 0 });
          const q = c.req.valid("query");
          const r = await core.memory.list({
            limit: q.limit,
            offset: q.offset,
            ...(q.q === undefined ? {} : { q: q.q }),
          });
          return c.json({ enabled: st.memoryEnabled, available: true, ...r });
        },
      )
      .delete(
        "/memory/items/:id",
        validate("param", z.object({ id: z.string().min(1).max(100) })),
        async (c) => {
          await core.memory.invalidate(c.req.valid("param").id);
          return c.json({ ok: true });
        },
      )
      .delete("/memory/runs/:id", validate("param", idParam), async (c) => {
        await core.memory.forgetRun(c.req.valid("param").id);
        return c.json({ ok: true });
      })
      .delete("/memory", requireReauth(core), async (c) => {
        await core.memory.forgetAll();
        await audit(c, "agent.memory.forget_all", null);
        return c.json({ ok: true });
      })
      .get("/memory/export", async (c) => {
        const data = await core.memory.exportAll();
        c.header("content-disposition", 'attachment; filename="desk-memory.json"');
        return c.json({ exportedAt: new Date().toISOString(), ...data });
      })
  );
}
