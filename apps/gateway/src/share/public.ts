import { createReadStream } from "node:fs";
import { PassThrough } from "node:stream";
import { writeZip } from "@desk/module-files/archive";
import { contentHeaders, parseRange } from "@desk/module-files/download";
import { toWebStream } from "@desk/module-files/streams";
import { baseName } from "@desk/module-files/shared/paths";
import { formatBytes } from "@desk/module-files/shared/kinds";
import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { verifyPassword } from "../auth/password.ts";
import { LoginLimiter } from "../auth/rate-limit.ts";
import type { LinkRow } from "./service.ts";
import { GRANT_COOKIE, GRANT_TTL_MS, signGrant, statusOf, verifyGrant } from "./tokens.ts";

// 공개 공유 경로 `/s/:token` (T11.15~T11.17, ADR 048). 인증 미들웨어 밖이고 앱 셸을 싣지 않는다.
// 없음/만료/횟수 초과/폐기/대상 없음은 모두 같은 404 페이지다.

const PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

export interface SharePublicOptions {
  /** IP당 분당 요청 수 (기본 120) */
  requestsPerMinute?: number;
  now?: () => number;
}

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch,
  );

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title>
<style>
:root{color-scheme:light dark;--bg:#fbf6f8;--fg:#2a1f26;--muted:#7d6a75;--card:#fff;--line:#eadde3;--accent:#d9487e}
@media (prefers-color-scheme:dark){:root{--bg:#191317;--fg:#f3e8ee;--muted:#b19fa9;--card:#231b20;--line:#3a2d34;--accent:#f06b9b}}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--fg);display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}
main{width:100%;max-width:560px;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px}
h1{font-size:18px;margin:0 0 4px;word-break:break-all}p{margin:6px 0}.muted{color:var(--muted);font-size:13px}
.btn{display:inline-block;background:var(--accent);color:#fff;text-decoration:none;border:0;border-radius:8px;padding:9px 16px;font:inherit;cursor:pointer}
.btn.secondary{background:transparent;color:var(--accent);border:1px solid var(--accent)}
input{font:inherit;padding:8px 10px;border-radius:8px;border:1px solid var(--line);background:transparent;color:inherit;width:100%;margin:8px 0}
ul{list-style:none;padding:0;margin:14px 0;max-height:50vh;overflow:auto;border:1px solid var(--line);border-radius:8px}
li{display:flex;gap:8px;align-items:center;padding:6px 10px;border-bottom:1px solid var(--line)}li:last-child{border-bottom:0}
li a{flex:1;color:inherit;word-break:break-all}.err{color:#d33}.row{display:flex;gap:8px;flex-wrap:wrap;margin-top:16px}
footer{margin-top:18px;font-size:12px;color:var(--muted)}
</style></head><body><main>${body}<footer>Desk Station 공유 링크</footer></main></body></html>`;
}

const fmtDate = (d: Date, timeZone: string) =>
  d.toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short", timeZone });

function html(c: Context<AppEnv>, status: 200 | 401 | 404 | 429, title: string, body: string) {
  return c.html(page(title, body), status, {
    "Content-Security-Policy": PAGE_CSP,
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
    "Cache-Control": "no-store",
  });
}

function notFound(c: Context<AppEnv>) {
  return html(
    c,
    404,
    "링크를 열 수 없습니다",
    `<h1>링크를 열 수 없습니다</h1><p class="muted">없거나 만료되었거나 더 이상 쓸 수 없는 링크입니다.</p>`,
  );
}

function passwordForm(c: Context<AppEnv>, token: string, error: string | null) {
  return html(
    c,
    401,
    "비밀번호가 필요합니다",
    `<h1>비밀번호가 필요합니다</h1><p class="muted">이 공유 링크는 비밀번호로 보호되어 있습니다.</p>
<form method="post" action="/s/${esc(token)}">
<input type="password" name="password" autocomplete="off" aria-label="비밀번호" required maxlength="256" autofocus>
${error === null ? "" : `<p class="err">${esc(error)}</p>`}
<button class="btn" type="submit">확인</button></form>`,
  );
}

function who(c: Context<AppEnv>) {
  return { ip: c.var.req.ip, userAgent: c.var.req.userAgent };
}

export function sharePublicRoutes(core: Core, opts: SharePublicOptions = {}) {
  const now = opts.now ?? Date.now;
  // IP당 요청 수 (T11.17)
  const rate = new LoginLimiter(
    {
      freeFailures: Number.MAX_SAFE_INTEGER,
      baseDelayMs: 0,
      maxDelayMs: 0,
      maxAttemptsPerWindow: opts.requestsPerMinute ?? 120,
      windowMs: 60_000,
      forgetAfterMs: 60_000,
    },
    now,
  );
  // 🔒 비밀번호 실패: 토큰 + IP 지수 백오프, 링크 전체도 센다 (분산 추측 방지)
  const pwByIp = new LoginLimiter(
    {
      freeFailures: 4,
      baseDelayMs: 2_000,
      maxDelayMs: 15 * 60_000,
      maxAttemptsPerWindow: 30,
      windowMs: 60_000,
      forgetAfterMs: 24 * 60 * 60_000,
    },
    now,
  );
  const pwByLink = new LoginLimiter(
    {
      freeFailures: 20,
      baseDelayMs: 2_000,
      maxDelayMs: 15 * 60_000,
      maxAttemptsPerWindow: 120,
      windowMs: 60_000,
      forgetAfterMs: 24 * 60 * 60_000,
    },
    now,
  );
  const sweeper = setInterval(() => {
    rate.prune();
    pwByIp.prune();
    pwByLink.prune();
  }, 5 * 60_000);
  sweeper.unref();

  /** 공통 확인: 기능 켜짐, rate limit, 링크 상태, 대상. 실패하면 응답을 돌려준다 */
  const open = async (
    c: Context<AppEnv>,
  ): Promise<{ link: LinkRow; token: string } | { res: Response }> => {
    const s = await core.share.settings();
    if (!s.enabled) return { res: notFound(c) };
    const limited = rate.check([`ip:${c.var.req.ip ?? "?"}`]);
    if (!limited.allowed)
      return {
        res: html(
          c,
          429,
          "잠시 후 다시 시도하세요",
          `<h1>요청이 너무 많습니다</h1><p class="muted">잠시 후 다시 시도하세요.</p>`,
        ),
      };
    const token = c.req.param("token") ?? "";
    const link = await core.share.find(token);
    if (link === null) return { res: notFound(c) };
    if (statusOf(link, new Date(now())) !== "active") {
      await core.share.log(link.id, "denied", who(c));
      return { res: notFound(c) };
    }
    return { link, token };
  };

  const granted = (c: Context<AppEnv>, link: LinkRow) =>
    link.passwordHash === null ||
    verifyGrant(
      core.keys.sessionKey,
      getCookie(c, GRANT_COOKIE),
      link.id,
      link.passwordHash,
      now(),
    );

  const notifyDownload = async (c: Context<AppEnv>, link: LinkRow, what: string) => {
    if (!link.notify) return;
    await core.notifications
      .notify({
        category: "share.accessed",
        title: "공유 링크로 파일을 받았습니다",
        body: `${what} · ${c.var.req.ip ?? "알 수 없는 IP"}`,
        link: "/app/files?path=share:",
        tag: `share:${link.id}`,
        severity: "info",
      })
      .catch(() => undefined);
  };

  /** 파일 하나 보내기 (Range 지원). 0부터 시작하는 요청만 1회로 센다 */
  const sendFile = async (
    c: Context<AppEnv>,
    link: LinkRow,
    target: { real: string; size: number; virtual: string },
    detail: string,
  ) => {
    const range = parseRange(c.req.header("range"), target.size);
    if (range.type === "unsatisfiable")
      return c.body(null, 416, { "Content-Range": `bytes */${target.size}` });
    const counted = range.type === "full" || range.start === 0;
    if (counted && c.req.method === "GET") {
      if (!(await core.share.consume(link))) {
        await core.share.log(link.id, "denied", who(c));
        return notFound(c);
      }
      await core.share.log(link.id, "download", { ...who(c), detail });
      await notifyDownload(c, link, detail);
    }
    const headers: Record<string, string> = {
      ...contentHeaders(baseName(target.virtual), { download: true, textLike: false }),
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    };
    if (range.type === "partial") {
      const { start, end } = range;
      return c.body(toWebStream(createReadStream(target.real, { start, end })), 206, {
        ...headers,
        "Content-Length": String(end - start + 1),
        "Content-Range": `bytes ${start}-${end}/${target.size}`,
      });
    }
    if (c.req.method === "HEAD")
      return c.body(null, 200, { ...headers, "Content-Length": String(target.size) });
    return c.body(toWebStream(createReadStream(target.real)), 200, {
      ...headers,
      "Content-Length": String(target.size),
    });
  };

  return new Hono<AppEnv>()
    .get("/:token", async (c) => {
      const o = await open(c);
      if ("res" in o) return o.res;
      const { link, token } = o;
      const target = await core.share.target(link);
      if (target === null) {
        await core.share.log(link.id, "denied", who(c));
        return notFound(c);
      }
      if (!granted(c, link)) return passwordForm(c, token, null);
      await core.share.log(link.id, "view", who(c));
      const name = baseName(target.virtual);
      const remain =
        link.maxDownloads === null
          ? ""
          : ` · 남은 다운로드 ${link.maxDownloads - link.downloadCount}회`;
      const tz = (await core.owner.get())?.timezone ?? "UTC";
      const meta = `<p class="muted">만료 ${esc(fmtDate(link.expiresAt, tz))}${esc(remain)}</p>`;
      if (target.kind === "file") {
        return html(
          c,
          200,
          name,
          `<h1>${esc(name)}</h1><p>${esc(formatBytes(target.size))}</p>${meta}
<div class="row"><a class="btn" href="/s/${esc(token)}/download">다운로드</a></div>`,
        );
      }
      const list = await core.share.listFolder(link);
      const items = list.items
        .map(
          (i) =>
            `<li><a href="/s/${esc(token)}/download?path=${esc(encodeURIComponent(i.rel))}">${esc(i.rel)}</a><span class="muted">${esc(formatBytes(i.size))}</span></li>`,
        )
        .join("");
      return html(
        c,
        200,
        name,
        `<h1>📁 ${esc(name)}</h1><p class="muted">파일 ${list.items.length}개${list.partial ? " (일부만 표시)" : ""}</p>${meta}
${list.items.length === 0 ? `<p class="muted">비어 있는 폴더입니다.</p>` : `<ul>${items}</ul>`}
<div class="row"><a class="btn" href="/s/${esc(token)}/zip">ZIP으로 모두 받기</a></div>`,
      );
    })
    .post("/:token", async (c) => {
      const o = await open(c);
      if ("res" in o) return o.res;
      const { link, token } = o;
      if (link.passwordHash === null) return c.redirect(`/s/${token}`, 303);
      const ip = c.var.req.ip ?? "?";
      const keysIp = [`${link.id}|${ip}`];
      const keysLink = [link.id];
      const a = pwByIp.check(keysIp);
      const b = pwByLink.check(keysLink);
      if (!a.allowed || !b.allowed) {
        await core.share.log(link.id, "denied", { ...who(c), detail: "비밀번호 시도 제한" });
        const wait = Math.ceil(
          Math.max(a.allowed ? 0 : a.retryAfterMs, b.allowed ? 0 : b.retryAfterMs) / 1000,
        );
        return html(
          c,
          429,
          "잠시 후 다시 시도하세요",
          `<h1>비밀번호를 여러 번 틀렸습니다</h1><p class="muted">${wait}초 뒤에 다시 시도하세요.</p>`,
        );
      }
      const body: Record<string, unknown> = await c.req.parseBody().catch(() => ({}));
      const pw = typeof body["password"] === "string" ? body["password"].slice(0, 256) : "";
      if (pw !== "" && (await verifyPassword(link.passwordHash, pw))) {
        pwByIp.succeed(keysIp);
        setCookie(
          c,
          GRANT_COOKIE,
          signGrant(core.keys.sessionKey, link.id, link.passwordHash, now()),
          {
            path: `/s/${token}`,
            httpOnly: true,
            sameSite: "Lax",
            secure: c.var.req.https,
            maxAge: Math.floor(GRANT_TTL_MS / 1000),
          },
        );
        return c.redirect(`/s/${token}`, 303);
      }
      pwByIp.fail(keysIp);
      pwByLink.fail(keysLink);
      await core.share.log(link.id, "password_failed", who(c));
      return passwordForm(c, token, "비밀번호가 맞지 않습니다");
    })
    .get("/:token/download", async (c) => {
      const o = await open(c);
      if ("res" in o) return o.res;
      const { link, token } = o;
      if (!granted(c, link)) return c.redirect(`/s/${token}`, 303);
      const rel = c.req.query("path");
      if (link.kind === "dir" && (rel === undefined || rel === ""))
        return c.redirect(`/s/${token}`, 303);
      // 🔒 매 요청 경로를 다시 검증한다 (링크 범위, 루트 밖 링크, 보호 폴더)
      const target = await core.share.target(link, link.kind === "dir" ? (rel ?? null) : null);
      if (target === null || target.kind !== "file") {
        await core.share.log(link.id, "denied", { ...who(c), detail: rel ?? null });
        return notFound(c);
      }
      return sendFile(
        c,
        link,
        target,
        link.kind === "dir" ? (rel ?? "") : baseName(target.virtual),
      );
    })
    .get("/:token/zip", async (c) => {
      const o = await open(c);
      if ("res" in o) return o.res;
      const { link, token } = o;
      if (!granted(c, link)) return c.redirect(`/s/${token}`, 303);
      const target = link.kind === "dir" ? await core.share.target(link) : null;
      if (target === null) {
        await core.share.log(link.id, "denied", who(c));
        return notFound(c);
      }
      if (!(await core.share.consume(link))) {
        await core.share.log(link.id, "denied", who(c));
        return notFound(c);
      }
      const name = baseName(target.virtual) || "files";
      await core.share.log(link.id, "download", { ...who(c), detail: `${name}.zip` });
      await notifyDownload(c, link, `${name}.zip`);
      const pass = new PassThrough();
      const ctrl = new AbortController();
      c.req.raw.signal.addEventListener("abort", () => ctrl.abort());
      // writeZip은 심볼릭 링크를 넣지 않는다 (일반 파일과 폴더만)
      writeZip(core.share.filesRoot, [{ real: target.real, name }], pass, {
        signal: ctrl.signal,
      }).catch((err: unknown) => {
        core.logger.warn({ err: String(err) }, "share zip failed");
        pass.destroy(err instanceof Error ? err : new Error(String(err)));
      });
      return c.body(toWebStream(pass), 200, {
        ...contentHeaders(`${name}.zip`, { download: true, textLike: false }),
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      });
    });
}
