import { asc, eq, schema, sql, type Database } from "@desk/db";
import { checkExternalUrl, headersSchema } from "@desk/llm";
import {
  connectMcp,
  scrubMcpError,
  type McpConnection,
  type McpToolDef,
  type McpTransport,
} from "@desk/llm/mcp";
import type { AgentToolRisk } from "@desk/module-sdk";
import { AppError, ErrorCode, type McpServerInfo } from "@desk/shared";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { AuditService } from "../core/audit.ts";
import type { SecretStore } from "../core/secrets.ts";
import type { Logger } from "../logger.ts";
import type { NotificationService } from "../notifications/service.ts";
import { stableStringify, TOOL_NAME_PATTERN } from "./policy.ts";
import type { AgentToolEntry } from "./tools.ts";

// MCP 클라이언트 (ADR 031, T6.41~T6.44) 🔒
// - 원격(Streamable HTTP/SSE)만 6단계. stdio는 7단계 terminal 브리지.
// - 도구 이름 `mcp__<slug>__<tool>`, 기본 위험도 external, 결과는 항상 untrusted.
// - 도구 고정: 사용자가 승인한 목록의 해시를 저장하고, 연결할 때 다르면 바뀐/새 도구는 끄고 다시 승인받는다.

const SECRET_PREFIX = "agent.mcp:";
const IDLE_MS = 5 * 60_000;
const CALL_TIMEOUT_MS = 60_000;
const CONNECT_TIMEOUT_MS = 15_000;
export const MCP_RESULT_MAX_CHARS = 100_000;

const nameSlug = {
  name: z.string().trim().min(1).max(80),
  slug: z.string().regex(/^[a-z0-9_]{1,24}$/, "slug는 소문자/숫자/밑줄 1~24자"),
};

/** stdio 서버 환경변수 이름. 동적 링커/런타임 주입 변수는 받지 않는다 (브리지도 다시 거른다) */
export const STDIO_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const BLOCKED_ENV = new Set(["LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT", "NODE_OPTIONS"]);

export const mcpServerInputSchema = z.discriminatedUnion("transport", [
  z.object({
    ...nameSlug,
    transport: z.enum(["http", "sse"]),
    url: z.string().min(1).max(2048),
    /** 헤더 이름 → 값. 값이 빈 문자열이면 기존 값을 유지한다 */
    headers: z.record(z.string(), z.string()).default({}),
  }),
  // 7단계 (T7.13): terminal 컨테이너에서 실행하는 stdio 서버. 명령/인자는 여기 등록한 값만 실행된다
  z.object({
    ...nameSlug,
    transport: z.literal("stdio"),
    command: z
      .string()
      .trim()
      .min(1)
      .max(256)
      // oxlint-disable-next-line no-control-regex
      .refine((c) => !/[\u0000-\u001f]/.test(c), "명령에 제어 문자를 쓸 수 없습니다"),
    args: z
      .array(
        z
          .string()
          .max(2000)
          // oxlint-disable-next-line no-control-regex
          .refine((a) => !/[\u0000\n\r]/.test(a), "인자에 줄바꿈을 쓸 수 없습니다"),
      )
      .max(32)
      .default([]),
    /** 환경변수 이름 → 값 (시크릿으로 암호화 저장). 값이 빈 문자열이면 기존 값을 유지한다 */
    env: z
      .record(
        z
          .string()
          .regex(STDIO_ENV_NAME, "환경변수 이름 형식 오류")
          .refine((n) => !BLOCKED_ENV.has(n.toUpperCase()), "쓸 수 없는 환경변수입니다"),
        z.string().max(16_384),
      )
      .default({}),
  }),
]);
export type McpServerInput = z.infer<typeof mcpServerInputSchema>;

type Row = typeof schema.mcpServers.$inferSelect;

export function toolsHash(tools: McpToolDef[]): string {
  const sorted = tools.toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return createHash("sha256").update(stableStringify(sorted)).digest("hex");
}

/** 도구별 정의 해시 (바뀐 도구만 끄기 위해) */
function toolHash(t: McpToolDef): string {
  return createHash("sha256").update(stableStringify(t)).digest("hex");
}

/** 원격은 헤더, stdio는 환경변수. 값은 secrets에 둔다 */
function secretValues(input: McpServerInput): Record<string, string> {
  return input.transport === "stdio" ? input.env : input.headers;
}

export function mcpToolName(slug: string, tool: string): string | null {
  const t = tool.toLowerCase().replace(/[^a-z0-9_]/g, "_");
  const name = `mcp__${slug}__${t}`;
  return TOOL_NAME_PATTERN.test(name) ? name : null;
}

export interface McpManager {
  list: () => Promise<McpServerInfo[]>;
  create: (input: McpServerInput) => Promise<string>;
  update: (id: string, input: McpServerInput) => Promise<void>;
  remove: (id: string) => Promise<void>;
  setEnabled: (id: string, enabled: boolean) => Promise<void>;
  /** 연결해 도구 목록을 받고 고정 해시와 비교한다 */
  refresh: (id: string) => Promise<McpServerInfo>;
  /** 받아 둔 도구 목록(pending)을 승인해 고정한다 */
  approveTools: (id: string) => Promise<void>;
  setToolPolicy: (
    id: string,
    tool: string,
    policy: { enabled: boolean; risk: AgentToolRisk },
  ) => Promise<void>;
  /** run용 도구 엔트리 (연결 실패한 서버는 빠진다) */
  tools: () => Promise<{ entries: AgentToolEntry[]; errors: string[] }>;
  health: () => Promise<{ status: "ok" | "degraded"; message?: string } | null>;
  closeAll: () => Promise<void>;
  /**
   * terminal 브리지가 묻는 stdio 서버 실행 정보 (내부 콜백 전용, ADR 038). 켜진 stdio 서버만.
   * 환경변수 값(시크릿)이 들어 있으므로 terminal 내부 토큰을 확인한 요청에만 준다.
   */
  stdioSpec: (
    id: string,
  ) => Promise<{ command: string; args: string[]; env: Record<string, string> } | null>;
}

function info(r: Row): McpServerInfo {
  const st = z.enum(["unknown", "ok", "changed", "error", "pending"]).safeParse(r.status);
  return {
    id: r.id,
    name: r.name,
    slug: r.slug,
    transport: r.transport === "sse" ? "sse" : r.transport === "stdio" ? "stdio" : "http",
    url: r.url,
    command: r.command,
    args: r.args,
    enabled: r.enabled,
    status: st.success ? st.data : "unknown",
    lastError: r.lastError,
    secretNames: r.secretNames,
    tools: (r.toolsSnapshot ?? []).map((t) => ({
      ...t,
      enabled: r.toolPolicy[t.name]?.enabled ?? true,
      risk: r.toolPolicy[t.name]?.risk ?? "external",
    })),
    pending: r.pendingSnapshot,
  };
}

export function createMcpManager(deps: {
  db: Database;
  secrets: SecretStore;
  audit: AuditService;
  notifications: NotificationService;
  logger: Logger;
  fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
  allowInternalHosts?: string[];
  /** stdio 서버용 transport (terminal 브리지). terminal이 없으면 null */
  stdioTransport?: ((serverId: string) => McpTransport) | null;
}): McpManager {
  const { db, secrets, fetchFn } = deps;
  const pool = new Map<string, { conn: McpConnection; lastUsed: number; timer: NodeJS.Timeout }>();

  const row = async (id: string): Promise<Row> => {
    const r = await db.query.mcpServers.findFirst({ where: eq(schema.mcpServers.id, id) });
    if (r === undefined) throw new AppError(ErrorCode.NotFound, "MCP 서버를 찾을 수 없습니다");
    return r;
  };

  const validate = (input: McpServerInput) => {
    if (input.transport === "stdio") {
      if (deps.stdioTransport == null)
        throw new AppError(
          ErrorCode.Unavailable,
          "stdio MCP는 terminal 서비스가 있어야 합니다 (compose terminal)",
        );
      return;
    }
    const u = checkExternalUrl(input.url, { allowInternal: deps.allowInternalHosts ?? [] });
    if (!u.ok) throw new AppError(ErrorCode.ValidationFailed, u.reason);
    const names = Object.keys(input.headers);
    const h = headersSchema.safeParse(
      Object.fromEntries(names.map((n) => [n, input.headers[n] || "x"])),
    );
    if (!h.success) throw new AppError(ErrorCode.ValidationFailed, "헤더 형식이 올바르지 않습니다");
  };

  const close = async (id: string) => {
    const p = pool.get(id);
    if (p === undefined) return;
    pool.delete(id);
    clearTimeout(p.timer);
    await p.conn.close().catch(() => undefined);
  };

  const connection = async (r: Row): Promise<McpConnection> => {
    const hit = pool.get(r.id);
    if (hit !== undefined) {
      hit.lastUsed = Date.now();
      hit.timer.refresh();
      return hit.conn;
    }
    if (r.transport === "stdio") {
      const make = deps.stdioTransport;
      if (make == null) throw new Error("terminal 서비스가 없어 stdio MCP를 쓸 수 없습니다");
      const conn = await connectMcp(
        { transport: "custom", impl: make(r.id) },
        { signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) },
      );
      const timer = setTimeout(() => void close(r.id), IDLE_MS);
      timer.unref();
      pool.set(r.id, { conn, lastUsed: Date.now(), timer });
      return conn;
    }
    if (r.transport !== "http" && r.transport !== "sse") throw new Error("알 수 없는 방식입니다");
    if (r.url === null) throw new Error("URL이 없습니다");
    const check = checkExternalUrl(r.url, { allowInternal: deps.allowInternalHosts ?? [] });
    if (!check.ok) throw new Error(check.reason);
    const headers: Record<string, string> = {};
    for (const n of r.secretNames) {
      const v = await secrets.get(`${SECRET_PREFIX}${r.id}:${n}`);
      if (v !== null) headers[n] = v;
    }
    const conn = await connectMcp(
      { transport: r.transport, url: r.url, headers },
      {
        signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
        ...(fetchFn === undefined
          ? {}
          : {
              fetch: (input: string | URL | Request, init?: RequestInit) =>
                fetchFn(input instanceof Request ? input.url : String(input), init),
            }),
      },
    );
    const timer = setTimeout(() => void close(r.id), IDLE_MS);
    timer.unref();
    pool.set(r.id, { conn, lastUsed: Date.now(), timer });
    return conn;
  };

  const setStatus = async (id: string, set: Partial<typeof schema.mcpServers.$inferInsert>) => {
    await db
      .update(schema.mcpServers)
      .set({ ...set, updatedAt: sql`now()` })
      .where(eq(schema.mcpServers.id, id));
  };

  /** 연결 → 목록 → 고정 해시 비교. 돌려주는 live는 현재 서버가 준 목록 */
  const sync = async (r: Row): Promise<McpToolDef[]> => {
    try {
      const conn = await connection(r);
      const live = await conn.listTools(AbortSignal.timeout(CONNECT_TIMEOUT_MS));
      const hash = toolsHash(live);
      if (r.toolsHash === null) {
        await setStatus(r.id, { status: "pending", pendingSnapshot: live, lastError: null });
      } else if (r.toolsHash !== hash) {
        const first = r.pendingSnapshot === null || toolsHash(r.pendingSnapshot) !== hash;
        await setStatus(r.id, { status: "changed", pendingSnapshot: live, lastError: null });
        if (first) {
          await deps.notifications
            .notify({
              category: "agent.mcp_changed",
              title: `MCP 도구가 바뀌었습니다: ${r.name}`,
              body: "바뀐 도구는 꺼 두었습니다. 에이전트 앱 > MCP에서 차이를 확인하고 다시 승인하세요.",
              severity: "warning",
              link: "/app/agent?tab=mcp",
              tag: `agent.mcp_changed.${r.id}`,
            })
            .catch(() => undefined);
          await deps.audit.record({ action: "agent.mcp.changed", target: r.slug });
        }
      } else {
        await setStatus(r.id, { status: "ok", pendingSnapshot: null, lastError: null });
      }
      return live;
    } catch (err) {
      await close(r.id);
      await setStatus(r.id, { status: "error", lastError: scrubMcpError(err) });
      // 원래 오류(URL 쿼리, 응답 본문 포함 가능)는 cause로 남기지 않는다
      // oxlint-disable-next-line preserve-caught-error
      throw new Error(scrubMcpError(err));
    }
  };

  const saveHeaders = async (id: string, headers: Record<string, string>, prev: string[]) => {
    const names = Object.keys(headers);
    for (const n of prev)
      if (!names.includes(n)) await secrets.delete(`${SECRET_PREFIX}${id}:${n}`);
    for (const [n, v] of Object.entries(headers))
      if (v !== "") await secrets.set(`${SECRET_PREFIX}${id}:${n}`, v);
    return names;
  };

  return {
    list: async () =>
      (await db.select().from(schema.mcpServers).orderBy(asc(schema.mcpServers.createdAt))).map(
        info,
      ),

    create: async (input) => {
      validate(input);
      const exists = await db.query.mcpServers.findFirst({
        where: eq(schema.mcpServers.slug, input.slug),
      });
      if (exists !== undefined)
        throw new AppError(ErrorCode.Conflict, "같은 slug의 서버가 있습니다");
      const [r] = await db
        .insert(schema.mcpServers)
        .values(
          input.transport === "stdio"
            ? {
                name: input.name,
                slug: input.slug,
                transport: "stdio",
                command: input.command,
                args: input.args,
              }
            : { name: input.name, slug: input.slug, transport: input.transport, url: input.url },
        )
        .returning();
      if (r === undefined) throw new Error("insert failed");
      const names = await saveHeaders(r.id, secretValues(input), []);
      await setStatus(r.id, { secretNames: names });
      await deps.audit.record({
        action: "agent.mcp.create",
        target: input.slug,
        meta:
          input.transport === "stdio"
            ? { transport: "stdio", command: input.command, args: input.args, env: names }
            : { url: new URL(input.url).origin, headers: names },
      });
      return r.id;
    },

    update: async (id, input) => {
      validate(input);
      const r = await row(id);
      await close(id);
      const names = await saveHeaders(id, secretValues(input), r.secretNames);
      const urlChanged =
        input.transport === "stdio"
          ? r.transport !== "stdio" ||
            r.command !== input.command ||
            JSON.stringify(r.args) !== JSON.stringify(input.args)
          : r.url !== input.url || r.transport !== input.transport;
      await setStatus(id, {
        name: input.name,
        transport: input.transport,
        ...(input.transport === "stdio"
          ? { url: null, command: input.command, args: input.args }
          : { url: input.url, command: null, args: [] }),
        secretNames: names,
        // 주소가 바뀌면 다른 서버일 수 있으므로 도구 고정을 처음부터 다시 한다
        ...(urlChanged
          ? { toolsHash: null, toolsSnapshot: null, pendingSnapshot: null, status: "unknown" }
          : {}),
      });
      await deps.audit.record({
        action: "agent.mcp.update",
        target: r.slug,
        meta: { headers: names, urlChanged },
      });
    },

    remove: async (id) => {
      const r = await row(id);
      await close(id);
      for (const k of await secrets.listKeys(`${SECRET_PREFIX}${id}:`)) await secrets.delete(k);
      await db.delete(schema.mcpServers).where(eq(schema.mcpServers.id, id));
      await deps.audit.record({ action: "agent.mcp.delete", target: r.slug });
    },

    setEnabled: async (id, enabled) => {
      const r = await row(id);
      if (!enabled) await close(id);
      await setStatus(id, { enabled });
      await deps.audit.record({ action: "agent.mcp.enable", target: r.slug, meta: { enabled } });
    },

    refresh: async (id) => {
      const r = await row(id);
      await sync(r).catch(() => undefined);
      return info(await row(id));
    },

    approveTools: async (id) => {
      const r = await row(id);
      if (r.pendingSnapshot === null)
        throw new AppError(
          ErrorCode.Conflict,
          "승인할 도구 목록이 없습니다. 먼저 연결을 확인하세요",
        );
      await setStatus(id, {
        toolsSnapshot: r.pendingSnapshot,
        toolsHash: toolsHash(r.pendingSnapshot),
        pendingSnapshot: null,
        status: "ok",
      });
      await deps.audit.record({
        action: "agent.mcp.approve_tools",
        target: r.slug,
        meta: { tools: r.pendingSnapshot.map((t) => t.name) },
      });
    },

    setToolPolicy: async (id, tool, policy) => {
      const r = await row(id);
      if (!(r.toolsSnapshot ?? []).some((t) => t.name === tool))
        throw new AppError(ErrorCode.NotFound, "승인된 도구가 아닙니다");
      await setStatus(id, { toolPolicy: { ...r.toolPolicy, [tool]: policy } });
      await deps.audit.record({
        action: "agent.mcp.tool_policy",
        target: `${r.slug}/${tool}`,
        meta: policy,
      });
    },

    tools: async () => {
      const rows = (await db.select().from(schema.mcpServers)).filter(
        (r) => r.enabled && r.toolsSnapshot !== null,
      );
      const entries: AgentToolEntry[] = [];
      const errors: string[] = [];
      for (const r of rows) {
        let live: McpToolDef[];
        try {
          live = await sync(r);
        } catch (err) {
          errors.push(`${r.name}: ${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
        const approved = new Map((r.toolsSnapshot ?? []).map((t) => [t.name, toolHash(t)]));
        for (const t of live) {
          // 승인한 정의와 똑같은 도구만 (새 도구, 바뀐 도구는 재승인 전까지 끈다)
          if (approved.get(t.name) !== toolHash(t)) continue;
          const pol = r.toolPolicy[t.name];
          if (pol?.enabled === false) continue;
          const name = mcpToolName(r.slug, t.name);
          if (name === null || entries.some((e) => e.name === name)) continue;
          const serverId = r.id;
          entries.push({
            name,
            description: `[MCP: ${r.name}] ${t.description}`.slice(0, 2000),
            risk: pol?.risk ?? "external",
            baseRisk: "external",
            untrusted: true,
            mcp: true,
            inputSchema: { jsonSchema: t.inputSchema },
            source: `mcp:${r.slug}`,
            moduleId: null,
            execute: async (input, ctx) => {
              const current = await row(serverId);
              const conn = await connection(current);
              const args = z.record(z.string(), z.unknown()).catch({}).parse(input);
              try {
                return await conn.callTool(
                  t.name,
                  args,
                  AbortSignal.any([ctx.signal, AbortSignal.timeout(CALL_TIMEOUT_MS)]),
                );
              } catch (err) {
                // oxlint-disable-next-line preserve-caught-error
                throw new Error(scrubMcpError(err));
              }
            },
          });
        }
      }
      return { entries, errors };
    },

    health: async () => {
      const rows = (await db.select().from(schema.mcpServers)).filter((r) => r.enabled);
      if (rows.length === 0) return null;
      const bad = rows.filter((r) => r.status === "error" || r.status === "changed");
      return bad.length === 0
        ? { status: "ok" }
        : {
            status: "degraded",
            message: `MCP 서버 ${bad.length}개 확인 필요 (${bad.map((b) => b.name).join(", ")})`,
          };
    },

    closeAll: async () => {
      for (const id of Array.from(pool.keys())) await close(id);
    },

    stdioSpec: async (id) => {
      const r = await db.query.mcpServers.findFirst({ where: eq(schema.mcpServers.id, id) });
      if (r === undefined || !r.enabled || r.transport !== "stdio" || r.command === null)
        return null;
      const env: Record<string, string> = {};
      for (const n of r.secretNames) {
        const v = await secrets.get(`${SECRET_PREFIX}${r.id}:${n}`);
        if (v !== null) env[n] = v;
      }
      return { command: r.command, args: r.args, env };
    },
  };
}
