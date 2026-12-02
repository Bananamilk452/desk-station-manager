import { existsSync } from "node:fs";
import { relative } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import type { MiddlewareHandler } from "hono";

/**
 * 빌드된 웹(apps/web/dist)을 서빙하는 미들웨어. /api 이외에 파일이 없는 경로는 SPA index.html로 보낸다.
 * dist가 없으면 null.
 */
export function webStatic(distDir: string): MiddlewareHandler | null {
  if (!existsSync(distDir)) return null;
  const root = relative(process.cwd(), distDir) || ".";
  const files = serveStatic({ root });
  const index = serveStatic({ root, path: "index.html" });

  return async (c, next) => {
    if (c.req.path.startsWith("/api/") || c.req.method !== "GET") return next();
    return files(c, async () => {
      const res = await index(c, next);
      if (res) c.res = res;
    });
  };
}
