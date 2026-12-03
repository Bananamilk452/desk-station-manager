import { Hono, type Context } from "hono";
import { bearerMatches } from "../core/internal-token.ts";
import type { Logger } from "../logger.ts";

// terminal → gateway 내부 콜백 (T7.13, ADR 038) 🔒
// MCP stdio 브리지가 서버 ID로 실행 정보(명령/인자/환경변수)를 묻는다. 요청에서 명령을 받지 않기 위한 장치다.
// 별도 포트(:8091)로 terminal 네트워크에서만 닿게 하고, 내부 토큰 + (설정 시) 요청한 컨테이너 IP를 확인한다.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** @hono/node-server 소켓의 원격 주소 */
export function remoteAddress(c: Context): string | null {
  const env: unknown = c.env;
  if (env !== null && typeof env === "object" && "incoming" in env) {
    const incoming: unknown = env.incoming;
    if (incoming !== null && typeof incoming === "object" && "socket" in incoming) {
      const socket: unknown = incoming.socket;
      if (socket !== null && typeof socket === "object" && "remoteAddress" in socket)
        return typeof socket.remoteAddress === "string"
          ? socket.remoteAddress.replace(/^::ffff:/, "")
          : null;
    }
  }
  return null;
}

export function createTerminalCallback(deps: {
  token: () => string | null;
  stdioSpec: (
    id: string,
  ) => Promise<{ command: string; args: string[]; env: Record<string, string> } | null>;
  logger: Logger;
  allowRemote?: (ip: string | null) => Promise<boolean>;
}) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    if (deps.allowRemote !== undefined && !(await deps.allowRemote(remoteAddress(c))))
      return c.json({ error: "forbidden" }, 403);
    const token = deps.token();
    if (token === null || !bearerMatches(c.req.header("authorization"), token))
      return c.json({ error: "unauthorized" }, 401);
    c.header("cache-control", "no-store");
    return next();
  });
  app.get("/internal/terminal/mcp/:id", async (c) => {
    const id = c.req.param("id");
    if (!UUID.test(id)) return c.json({ error: "not found" }, 404);
    const spec = await deps.stdioSpec(id);
    if (spec === null) return c.json({ error: "not found" }, 404);
    deps.logger.info({ server: id, env: Object.keys(spec.env) }, "stdio mcp spec served");
    return c.json(spec);
  });
  app.notFound((c) => c.json({ error: "not found" }, 404));
  return app;
}
