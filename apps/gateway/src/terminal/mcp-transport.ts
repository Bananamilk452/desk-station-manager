import type { McpJsonRpcMessage, McpTransport } from "@desk/llm/mcp";
import type { WebSocket } from "ws";

// stdio MCP용 사용자 정의 transport (T7.13, ADR 031/038). JSON-RPC 메시지 하나를 WS 텍스트 프레임 하나로
// terminal 컨테이너의 브리지에 보낸다. 브리지가 stdio 서버의 stdin/stdout(줄 단위)과 잇는다.

export function createWsMcpTransport(open: () => WebSocket): McpTransport {
  let ws: WebSocket | null = null;
  const t: McpTransport = {
    start: () =>
      new Promise<void>((resolve, reject) => {
        const sock = open();
        ws = sock;
        let opened = false;
        sock.once("open", () => {
          opened = true;
          resolve();
        });
        sock.on("unexpected-response", (_req, res) => {
          reject(
            new Error(
              res.statusCode === 404
                ? "terminal 브리지가 서버를 찾지 못했습니다 (꺼져 있거나 stdio가 아님)"
                : res.statusCode === 429
                  ? "terminal의 MCP 프로세스 수 제한에 걸렸습니다"
                  : `terminal 브리지 연결 실패 (${res.statusCode})`,
            ),
          );
          sock.terminate();
        });
        sock.on("error", (err) => {
          if (!opened) reject(new Error("터미널 서비스에 연결할 수 없습니다"));
          else t.onerror?.(err);
        });
        sock.on("message", (data: Buffer, isBinary: boolean) => {
          if (isBinary) return;
          let msg: unknown;
          try {
            msg = JSON.parse(data.toString("utf8"));
          } catch {
            t.onerror?.(new Error("MCP 서버가 JSON이 아닌 줄을 보냈습니다"));
            return;
          }
          if (msg === null || typeof msg !== "object" || Array.isArray(msg)) return;
          // 형식 검증은 MCP 클라이언트가 한다
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion
          t.onmessage?.(msg as McpJsonRpcMessage);
        });
        sock.on("close", (code, reason) => {
          if (!opened) reject(new Error("터미널 브리지가 연결을 닫았습니다"));
          else {
            if (code === 4000) t.onerror?.(new Error(reason.toString("utf8") || "MCP 서버 종료"));
            t.onclose?.();
          }
        });
      }),
    send: (message) => {
      if (ws === null || ws.readyState !== ws.OPEN)
        return Promise.reject(new Error("MCP 브리지 연결이 닫혔습니다"));
      ws.send(JSON.stringify(message));
      return Promise.resolve();
    },
    close: () => {
      ws?.close();
      return Promise.resolve();
    },
  };
  return t;
}
