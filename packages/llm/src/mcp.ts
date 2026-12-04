import {
  createMCPClient,
  type JSONRPCMessage,
  type MCPClient,
  type MCPTransport,
} from "@ai-sdk/mcp";
import { z } from "zod";

/** 사용자 정의 transport (stdio 브리지 등, ADR 038). `@ai-sdk/mcp`를 밖에서 import하지 않도록 다시 내보낸다 */
export type McpTransport = MCPTransport;
export type McpJsonRpcMessage = JSONRPCMessage;

// MCP 클라이언트 래퍼 (ADR 031, T6.41). `@ai-sdk/mcp`는 이 패키지 안에서만 import한다.
// 1차 범위는 도구만 (resources/prompts/sampling/elicitation 없음). 리디렉트는 항상 거부한다.

export interface McpRemoteConfig {
  transport: "http" | "sse";
  url: string;
  headers?: Record<string, string>;
}

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: unknown;
  annotations?: Record<string, unknown>;
}

export interface McpConnection {
  listTools: (signal?: AbortSignal) => Promise<McpToolDef[]>;
  callTool: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;
  close: () => Promise<void>;
}

const toolSchema = z.object({
  name: z.string().min(1).max(128),
  description: z.string().max(10_000).optional(),
  inputSchema: z.record(z.string(), z.unknown()).default({ type: "object" }),
  annotations: z.record(z.string(), z.unknown()).optional(),
});

/** 오류 메시지에서 URL 쿼리, 응답 본문, Bearer 값을 지운다 (ADR 031: MCPClientError의 url/responseBody는 남기지 않는다) */
export function scrubMcpError(err: unknown): string {
  let msg = err instanceof Error ? err.message : String(err);
  msg = msg.replace(/(https?:\/\/[^\s?#"']+)\?[^\s"']*/g, "$1?…");
  msg = msg.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer …");
  msg = msg.replace(/(responseBody|body)[:=]\s*[\s\S]*$/i, "$1: …");
  const status =
    err instanceof Error && "statusCode" in err && typeof err.statusCode === "number"
      ? err.statusCode
      : null;
  if (status === 401 || status === 403) return `인증 실패 (${status}): 헤더/토큰을 확인하세요`;
  if (status !== null) return `MCP 서버 오류 (${status})`;
  return msg.slice(0, 300);
}

export async function connectMcp(
  cfg: McpRemoteConfig | { transport: "custom"; impl: MCPTransport },
  opts: { fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<McpConnection> {
  const client: MCPClient = await createMCPClient({
    transport:
      cfg.transport === "custom"
        ? cfg.impl
        : {
            type: cfg.transport,
            url: cfg.url,
            ...(cfg.headers === undefined ? {} : { headers: cfg.headers }),
            redirect: "error",
            ...(opts.fetch === undefined ? {} : { fetch: opts.fetch }),
          },
    clientName: "desk-station",
    ...(opts.signal === undefined ? {} : { initializationOptions: { signal: opts.signal } }),
  });
  return {
    listTools: async (signal) => {
      const out: McpToolDef[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 20; i++) {
        const res = await client.listTools({
          ...(cursor === undefined ? {} : { params: { cursor } }),
          ...(signal === undefined ? {} : { options: { signal } }),
        });
        for (const t of res.tools) {
          const p = toolSchema.safeParse(t);
          if (!p.success) continue;
          out.push({
            name: p.data.name,
            description: p.data.description ?? "",
            inputSchema: p.data.inputSchema,
            ...(p.data.annotations === undefined ? {} : { annotations: p.data.annotations }),
          });
        }
        cursor = res.nextCursor;
        if (cursor === undefined) break;
      }
      return out;
    },
    callTool: async (name, args, signal) => {
      const res = await client.callTool({
        name,
        arguments: args,
        ...(signal === undefined ? {} : { options: { signal } }),
      });
      return res;
    },
    close: () => client.close(),
  };
}
