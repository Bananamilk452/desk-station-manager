import { existsSync } from "node:fs";
import { relative } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import type { MiddlewareHandler } from "hono";

/**
 * 정적 파일 캐시 정책 (T9.1, T9.2).
 * - /assets/*: 파일 이름에 내용 해시가 있어 1년 immutable
 * - index.html, sw.js, manifest: 매번 서버에 확인 (새 배포가 바로 보이고, Service Worker 업데이트가 감지되게)
 * - 그 밖의 public 파일(아이콘 등): 하루
 */
export function cacheControlFor(path: string): string {
  if (path.startsWith("/assets/")) return "public, max-age=31536000, immutable";
  if (
    path === "/sw.js" ||
    path === "/manifest.webmanifest" ||
    path === "/index.html" ||
    !hasExtension(path)
  ) {
    return "no-cache";
  }
  return "public, max-age=86400";
}

function hasExtension(path: string): boolean {
  return /\.[a-z0-9]+$/i.test(path);
}

/**
 * 빌드된 웹(apps/web/dist)을 서빙하는 미들웨어. /api 이외에 파일이 없는 경로는 SPA index.html로 보낸다.
 * 빌드 때 만든 .br/.gz가 있으면 Accept-Encoding에 맞춰 보낸다. dist가 없으면 null.
 */
export function webStatic(distDir: string): MiddlewareHandler | null {
  if (!existsSync(distDir)) return null;
  const root = relative(process.cwd(), distDir) || ".";
  const files = serveStatic({ root, precompressed: true });
  const index = serveStatic({ root, path: "index.html", precompressed: true });

  return async (c, next) => {
    if (c.req.path.startsWith("/api/") || (c.req.method !== "GET" && c.req.method !== "HEAD")) {
      return next();
    }
    let fallback = false;
    const res = await files(c, async () => {
      // 없는 파일(/assets/old-hash.js 등)에 HTML을 주면 Service Worker가 JS 자리에 HTML을 캐시하므로 404로 둔다
      if (hasExtension(c.req.path)) return next();
      fallback = true;
      const r = await index(c, next);
      if (r) c.res = r;
    });
    const out = res ?? c.res;
    // SPA 경로(/login, /app/mail 등)는 index.html이므로 매번 확인한다
    out.headers.set("Cache-Control", fallback ? "no-cache" : cacheControlFor(c.req.path));
    if (!out.headers.has("Vary")) out.headers.set("Vary", "Accept-Encoding");
    return out;
  };
}
