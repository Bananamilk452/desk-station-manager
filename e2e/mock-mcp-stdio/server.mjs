// E2E용 stdio MCP 서버 (7단계, T7.13). terminal 컨테이너에서 MCP stdio 브리지가 실행한다.
// 줄 하나 = JSON-RPC 메시지 하나. 환경변수 시크릿이 실행 시 주입됐는지(MOCK_STDIO_SECRET)도 돌려준다.
import { createInterface } from "node:readline";

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.id === undefined || msg.id === null) return;
  const ok = (result) => send({ jsonrpc: "2.0", id: msg.id, result });
  switch (msg.method) {
    case "initialize":
      ok({
        protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "mock-stdio", version: "1.0.0" },
      });
      break;
    case "tools/list":
      ok({
        tools: [
          {
            name: "greet",
            description: "터미널 컨테이너에서 인사한다",
            inputSchema: {
              type: "object",
              properties: { name: { type: "string" } },
              required: ["name"],
            },
          },
        ],
      });
      break;
    case "tools/call": {
      const name = msg.params?.arguments?.name ?? "";
      const secret = process.env.MOCK_STDIO_SECRET === "stdio-e2e-secret" ? "set" : "unset";
      ok({
        content: [
          {
            type: "text",
            text: `stdio greet: 안녕 ${name} (user=${process.env.USER ?? "?"}, secret=${secret})`,
          },
        ],
      });
      break;
    }
    case "ping":
      ok({});
      break;
    default:
      send({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: "Method not found" },
      });
  }
});
