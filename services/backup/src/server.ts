import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { z } from "zod";
import {
  archiveInspectRequest,
  archiveOpenRequest,
  backupRequest,
  checkRequest,
  dbRestoreRequest,
  exportRequest,
  forgetRequest,
  keyPasswdRequest,
  lsRequest,
  repoRequest,
  restoreFullRequest,
  restoreRequest,
  stagingDeleteRequest,
  type BackupEvent,
} from "./contract.ts";
import { OpError, toOpError, type Ops } from "./ops.ts";

// backup 서비스 HTTP API (ADR 054). 내부 토큰(Bearer)만 받는다. gateway만 닿는 backup 네트워크에서 돈다 🔒

const MAX_BODY = 1024 * 1024;

export function bearerOk(header: string | undefined, token: string): boolean {
  if (header === undefined) return false;
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (m === null) return false;
  const a = Buffer.from(m[1] ?? "");
  const b = Buffer.from(token);
  if (a.length !== b.length) {
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  });
  res.end(text);
}

function sendError(res: ServerResponse, err: OpError): void {
  send(res, err.status, { error: { code: err.code, message: err.message } });
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += b.length;
    if (size > MAX_BODY) throw new OpError("TOO_LARGE", "요청이 너무 큽니다", 413);
    chunks.push(b);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new OpError("BAD_REQUEST", "JSON 형식 오류", 400);
  }
}

function parse<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  const r = schema.safeParse(body);
  if (!r.success) {
    // 값은 쓰지 않고 경로만 (자격증명이 섞여 있다)
    const paths = r.error.issues.map((i) => i.path.join(".") || "(root)").slice(0, 5);
    throw new OpError("BAD_REQUEST", `요청 형식 오류: ${paths.join(", ")}`, 400);
  }
  return r.data;
}

type Handler = (body: unknown) => Promise<unknown>;

export function createBackupServer(deps: {
  token: string;
  ops: Ops;
  health: () => Promise<unknown>;
  log: (obj: Record<string, unknown>, msg: string) => void;
}): Server {
  const { ops } = deps;
  const routes: Record<string, Handler> = {
    "/v1/repo/status": (b) => ops.status(parse(repoRequest, b)),
    "/v1/repo/init": (b) => ops.init(parse(repoRequest, b)),
    "/v1/snapshots": async (b) => ({ items: await ops.snapshots(parse(repoRequest, b)) }),
    "/v1/ls": (b) => ops.ls(parse(lsRequest, b)),
    "/v1/restore": (b) => ops.restore(parse(restoreRequest, b)),
    "/v1/restore-full": (b) => ops.restoreFull(parse(restoreFullRequest, b)),
    "/v1/forget": (b) => ops.forget(parse(forgetRequest, b)),
    "/v1/check": (b) => ops.check(parse(checkRequest, b)),
    "/v1/key-passwd": (b) => ops.keyPasswd(parse(keyPasswdRequest, b)),
    "/v1/export": (b) => ops.export(parse(exportRequest, b)),
    "/v1/archive/inspect": (b) => ops.archiveInspect(parse(archiveInspectRequest, b)),
    "/v1/archive/open": (b) => ops.archiveOpen(parse(archiveOpenRequest, b)),
    "/v1/db/restore": (b) => ops.dbRestore(parse(dbRestoreRequest, b)),
    "/v1/staging/delete": (b) => ops.stagingDelete(parse(stagingDeleteRequest, b).jobId),
  };

  return createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://backup");
    void (async () => {
      try {
        if (req.method === "GET" && url.pathname === "/health") {
          send(res, 200, await deps.health());
          return;
        }
        if (!bearerOk(req.headers.authorization, deps.token))
          throw new OpError("UNAUTHORIZED", "인증 실패", 401);
        if (req.method !== "POST") throw new OpError("NOT_FOUND", "없는 경로", 404);

        if (url.pathname === "/v1/backup") {
          const body = parse(backupRequest, await readJson(req));
          // NDJSON 스트림: 진행 → done | error
          res.writeHead(200, {
            "content-type": "application/x-ndjson",
            "cache-control": "no-store",
          });
          const emit = (e: BackupEvent) => res.write(`${JSON.stringify(e)}\n`);
          try {
            await ops.backup(body, emit);
          } catch (err) {
            const e = toOpError(err);
            deps.log({ code: e.code, err: e.message }, "backup failed");
            emit({ type: "error", message: e.message });
          }
          res.end();
          return;
        }

        const handler = routes[url.pathname];
        if (handler === undefined) throw new OpError("NOT_FOUND", "없는 경로", 404);
        const started = Date.now();
        const result = await handler(await readJson(req));
        deps.log({ path: url.pathname, ms: Date.now() - started }, "ok");
        send(res, 200, result);
      } catch (err) {
        const e = toOpError(err);
        if (e.status >= 500 || e.code === "FAILED")
          deps.log({ path: url.pathname, code: e.code, err: e.message }, "request failed");
        if (!res.headersSent) sendError(res, e);
        else res.end();
      }
    })();
  });
}
