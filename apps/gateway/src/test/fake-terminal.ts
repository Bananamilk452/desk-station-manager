import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { createTerminalClient, type TerminalClient } from "../terminal/client.ts";

// 테스트용 가짜 terminal 서비스: /pty(입력 에코), /mcp(최소 MCP 서버, JSON-RPC 한 프레임씩), /exec(받은 요청 기록)

export interface FakeTerminal {
  client: TerminalClient;
  url: string;
  token: string;
  execs: unknown[];
  ptyInputs: string[];
  mcpServers: string[];
  close: () => Promise<void>;
}

type Json = Record<string, unknown>;

export function mcpReply(msg: Json, serverId: string): Json | null {
  const id = msg["id"];
  if (id === undefined || id === null) return null;
  const method = String(msg["method"]);
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  if (method === "initialize")
    return ok({
      protocolVersion: (msg["params"] as Json | undefined)?.["protocolVersion"] ?? "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "fake-stdio", version: "1" },
    });
  if (method === "tools/list")
    return ok({
      tools: [
        {
          name: "echo",
          description: "받은 글을 돌려준다",
          inputSchema: { type: "object", properties: { text: { type: "string" } } },
        },
      ],
    });
  if (method === "tools/call") {
    const args = ((msg["params"] as Json)["arguments"] as Json | undefined) ?? {};
    return ok({
      content: [
        {
          type: "text",
          text: `stdio echo(${serverId}): ${typeof args["text"] === "string" ? args["text"] : ""}`,
        },
      ],
    });
  }
  if (method === "ping") return ok({});
  return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
}

export async function startFakeTerminal(token = "f".repeat(43)): Promise<FakeTerminal> {
  const execs: unknown[] = [];
  const ptyInputs: string[] = [];
  const mcpServers: string[] = [];
  const wss = new WebSocketServer({ noServer: true });
  const server = createServer((req, res) => {
    void (async () => {
      if (req.url === "/health") {
        res.writeHead(200).end("{}");
        return;
      }
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401).end("{}");
        return;
      }
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      execs.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          exitCode: 0,
          signal: null,
          stdout: "Linux\ndesk\n",
          stderr: "",
          timedOut: false,
          truncated: false,
          durationMs: 5,
        }),
      );
    })();
  });
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (req.headers.authorization !== `Bearer ${token}`) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      if (url.pathname === "/pty") {
        ws.send(JSON.stringify({ type: "output", data: "fake$ " }));
        ws.on("message", (d: Buffer) => {
          const m = JSON.parse(d.toString("utf8")) as Json;
          if (m["type"] === "input") {
            const data = String(m["data"]);
            ptyInputs.push(data);
            if (data === "exit\r") {
              ws.send(JSON.stringify({ type: "exit", code: 0 }));
              ws.close();
            } else ws.send(JSON.stringify({ type: "output", data: `echo:${data}` }));
          }
        });
        return;
      }
      const sid = url.searchParams.get("server") ?? "";
      mcpServers.push(sid);
      ws.on("message", (d: Buffer) => {
        const reply = mcpReply(JSON.parse(d.toString("utf8")) as Json, sid);
        if (reply !== null) ws.send(JSON.stringify(reply));
      });
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    client: createTerminalClient({ url, token: () => token }),
    url,
    token,
    execs,
    ptyInputs,
    mcpServers,
    close: async () => {
      for (const c of wss.clients) c.terminate();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
