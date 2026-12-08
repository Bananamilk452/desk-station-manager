import {
  archiveInspectResponse,
  backupEvent,
  checkResponse,
  errorResponse,
  exportResponse,
  forgetResponse,
  healthResponse,
  lsResponse,
  okResponse,
  repoStatusResponse,
  restoreFullResponse,
  restoreResponse,
  snapshotsResponse,
  type BackupEvent,
  type BackupRequest,
  type DbId,
  type RepoSpec,
} from "@desk/backup/contract";
import type { z } from "zod";

// backup 서비스 클라이언트 (ADR 054, docrunner와 같은 패턴). 내부 토큰으로만 부르고 응답은 계약 스키마로 검증한다.

export class BackupServiceError extends Error {
  override name = "BackupServiceError";
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface BackupClient {
  health: () => Promise<{ ok: boolean; restic: string | null; pgDump: string | null } | null>;
  status: (repo: RepoSpec, password: string) => Promise<z.infer<typeof repoStatusResponse>>;
  init: (repo: RepoSpec, password: string) => Promise<void>;
  backup: (
    req: BackupRequest,
    onEvent: (e: BackupEvent) => void,
    signal?: AbortSignal,
  ) => Promise<void>;
  snapshots: (repo: RepoSpec, password: string) => Promise<z.infer<typeof snapshotsResponse>>;
  ls: (
    repo: RepoSpec,
    password: string,
    q: { snapshot: string; source: string; path: string },
  ) => Promise<z.infer<typeof lsResponse>>;
  restore: (
    repo: RepoSpec,
    password: string,
    q: { snapshot: string; source: string; paths: string[]; jobId: string },
  ) => Promise<z.infer<typeof restoreResponse>>;
  restoreFull: (
    repo: RepoSpec,
    password: string,
    q: { snapshot: string; jobId: string },
  ) => Promise<z.infer<typeof restoreFullResponse>>;
  forget: (
    repo: RepoSpec,
    password: string,
    keep: { daily: number; weekly: number; monthly: number },
  ) => Promise<z.infer<typeof forgetResponse>>;
  check: (
    repo: RepoSpec,
    password: string,
    readDataPercent: number,
  ) => Promise<z.infer<typeof checkResponse>>;
  keyPasswd: (repo: RepoSpec, password: string, newPassword: string) => Promise<void>;
  exportArchive: (
    repo: RepoSpec,
    password: string,
    q: { snapshot: string; jobId: string },
  ) => Promise<z.infer<typeof exportResponse>>;
  archiveInspect: (jobId: string) => Promise<z.infer<typeof archiveInspectResponse>>;
  archiveOpen: (jobId: string, password: string) => Promise<z.infer<typeof snapshotsResponse>>;
  dbRestore: (jobId: string, db: DbId) => Promise<void>;
  stagingDelete: (jobId: string) => Promise<void>;
}

export function createBackupClient(cfg: {
  url: string;
  token: () => string | null;
  fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
}): BackupClient {
  const f = cfg.fetchFn ?? fetch;
  const base = cfg.url.replace(/\/+$/, "");

  const post = async (p: string, body: unknown, timeoutMs: number): Promise<Response> => {
    const token = cfg.token();
    if (token === null) throw new BackupServiceError("NO_TOKEN", "backup 토큰이 없습니다", 503);
    try {
      return await f(`${base}${p}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new BackupServiceError("UNAVAILABLE", "backup 서비스에 연결할 수 없습니다", 503);
    }
  };

  const call = async <T extends z.ZodType>(
    p: string,
    body: unknown,
    schema: T,
    timeoutMs = 60 * 60_000,
  ): Promise<z.output<T>> => {
    const res = await post(p, body, timeoutMs);
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new BackupServiceError("BAD_RESPONSE", `backup 서비스 응답 오류 (${res.status})`, 502);
    }
    if (!res.ok) {
      const e = errorResponse.safeParse(json);
      throw new BackupServiceError(
        e.success ? e.data.error.code : `HTTP_${res.status}`,
        e.success ? e.data.error.message : `backup 서비스 오류 (${res.status})`,
        res.status,
      );
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success)
      throw new BackupServiceError("BAD_RESPONSE", "backup 서비스 응답 형식 오류", 502);
    return parsed.data;
  };

  const LONG = 24 * 60 * 60_000;

  return {
    health: async () => {
      try {
        const res = await f(`${base}/health`, { signal: AbortSignal.timeout(3000) });
        if (!res.ok) return null;
        const p = healthResponse.safeParse(await res.json());
        return p.success ? p.data : null;
      } catch {
        return null;
      }
    },
    status: (repo, password) =>
      call("/v1/repo/status", { repo, password }, repoStatusResponse, 120_000),
    init: async (repo, password) => {
      await call("/v1/repo/init", { repo, password }, okResponse, 300_000);
    },
    backup: async (req, onEvent, signal) => {
      const token = cfg.token();
      if (token === null) throw new BackupServiceError("NO_TOKEN", "backup 토큰이 없습니다", 503);
      let res: Response;
      try {
        res = await f(`${base}/v1/backup`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(req),
          redirect: "error",
          signal: AbortSignal.any([
            AbortSignal.timeout(LONG),
            ...(signal === undefined ? [] : [signal]),
          ]),
        });
      } catch {
        throw new BackupServiceError("UNAVAILABLE", "backup 서비스에 연결할 수 없습니다", 503);
      }
      if (!res.ok || res.body === null) {
        const e = errorResponse.safeParse(await res.json().catch(() => null));
        throw new BackupServiceError(
          e.success ? e.data.error.code : `HTTP_${res.status}`,
          e.success ? e.data.error.message : `backup 서비스 오류 (${res.status})`,
          res.status,
        );
      }
      const decoder = new TextDecoder();
      let buf = "";
      let finished = false;
      const handle = (line: string) => {
        if (line.trim() === "") return;
        let json: unknown;
        try {
          json = JSON.parse(line);
        } catch {
          return;
        }
        const e = backupEvent.safeParse(json);
        if (!e.success) return;
        if (e.data.type === "done" || e.data.type === "error") finished = true;
        onEvent(e.data);
      };
      for await (const chunk of res.body) {
        buf += decoder.decode(chunk, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          handle(buf.slice(0, i));
          buf = buf.slice(i + 1);
        }
      }
      handle(buf);
      if (!finished) onEvent({ type: "error", message: "backup 서비스 연결이 끊겼습니다" });
    },
    snapshots: (repo, password) =>
      call("/v1/snapshots", { repo, password }, snapshotsResponse, 300_000),
    ls: (repo, password, q) => call("/v1/ls", { repo, password, ...q }, lsResponse, 300_000),
    restore: (repo, password, q) =>
      call("/v1/restore", { repo, password, ...q }, restoreResponse, LONG),
    restoreFull: (repo, password, q) =>
      call("/v1/restore-full", { repo, password, ...q }, restoreFullResponse, LONG),
    forget: (repo, password, keep) =>
      call("/v1/forget", { repo, password, keep }, forgetResponse, LONG),
    check: (repo, password, readDataPercent) =>
      call("/v1/check", { repo, password, readDataPercent }, checkResponse, LONG),
    keyPasswd: async (repo, password, newPassword) => {
      await call("/v1/key-passwd", { repo, password, newPassword }, okResponse, 300_000);
    },
    exportArchive: (repo, password, q) =>
      call(
        "/v1/export",
        { repo, password, ...q, exportedAt: new Date().toISOString() },
        exportResponse,
        LONG,
      ),
    archiveInspect: (jobId) =>
      call("/v1/archive/inspect", { jobId }, archiveInspectResponse, 600_000),
    archiveOpen: (jobId, password) =>
      call("/v1/archive/open", { jobId, password }, snapshotsResponse, LONG),
    dbRestore: async (jobId, db) => {
      await call("/v1/db/restore", { jobId, db }, okResponse, LONG);
    },
    stagingDelete: async (jobId) => {
      await call("/v1/staging/delete", { jobId }, okResponse, 600_000);
    },
  };
}
