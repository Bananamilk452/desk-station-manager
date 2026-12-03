import { rm } from "node:fs/promises";
import path from "node:path";
import type { DocRunnerResult, ModuleDocRunner } from "@desk/module-sdk/server";
import { z } from "zod";

// docrunner 클라이언트 (ADR 033, 037, T6.58~T6.60). 내부 토큰으로 `POST /run`을 부르고, 결과 파일은 공유 scratch 볼륨에서 읽는다.
// 실행기 쪽에서도 도구 허용 목록/경로/크기를 다시 검사한다 (심층 방어).

export const JOB_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

const runResponse = z
  .object({
    ok: z.boolean(),
    stdout: z.string().default(""),
    stderr: z.string().default(""),
    json: z.unknown().optional(),
    outputs: z
      .array(
        z.object({
          // `name.ext` 또는 출력 폴더 안의 `dir/file`
          name: z
            .string()
            .regex(/^[^/\\\0]{1,128}(\/[^/\\\0]{1,128})?$/)
            .refine((n) => !n.split("/").some((s) => s === "." || s === "..")),
          size: z.number().int().min(0),
        }),
      )
      .default([]),
    error: z.object({ code: z.string(), message: z.string() }).optional(),
  })
  .loose();

export interface DocRunnerConfig {
  url: string;
  token: () => string | null;
  /** gateway에서 본 scratch 볼륨 경로 */
  scratchDir: string;
  fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
}

export function createDocRunnerClient(cfg: DocRunnerConfig): ModuleDocRunner {
  const f = cfg.fetchFn ?? fetch;
  const base = cfg.url.replace(/\/+$/, "");
  return {
    run: async (tool, args, opts) => {
      if (!JOB_ID_PATTERN.test(opts.jobId)) throw new Error("jobId 형식 오류");
      if (!/^[a-z][a-z0-9_]{1,40}$/.test(tool)) throw new Error("도구 이름 형식 오류");
      const token = cfg.token();
      if (token === null) throw new Error("docrunner 토큰이 없습니다");
      let res: Response;
      try {
        res = await f(`${base}/run`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ tool, args, jobId: opts.jobId }),
          redirect: "error",
          signal: AbortSignal.any([
            ...(opts.signal === undefined ? [] : [opts.signal]),
            AbortSignal.timeout(180_000),
          ]),
        });
      } catch {
        throw new Error("문서 실행기(docrunner)에 연결할 수 없습니다");
      }
      let json: unknown;
      try {
        json = await res.json();
      } catch {
        throw new Error(`문서 실행기 응답 오류 (${res.status})`);
      }
      const parsed = runResponse.safeParse(json);
      if (!parsed.success) throw new Error(`문서 실행기 응답 형식 오류 (${res.status})`);
      const r = parsed.data;
      const dir = path.join(cfg.scratchDir, opts.jobId);
      const out: DocRunnerResult = {
        ok: r.ok && res.ok,
        stdout: r.stdout,
        stderr: r.stderr,
        outputs: r.outputs.map((o) => ({
          name: o.name,
          size: o.size,
          path: path.join(dir, ...o.name.split("/")),
        })),
        ...(r.json === undefined ? {} : { json: r.json }),
        ...(r.error === undefined ? {} : { error: r.error }),
      };
      if (!res.ok && out.error === undefined)
        out.error = { code: `HTTP_${res.status}`, message: `문서 실행기 오류 (${res.status})` };
      return out;
    },
    cleanup: async (jobId) => {
      if (!JOB_ID_PATTERN.test(jobId)) return;
      await rm(path.join(cfg.scratchDir, jobId), { recursive: true, force: true });
    },
    health: async () => {
      try {
        const res = await f(`${base}/health`, { signal: AbortSignal.timeout(3000) });
        return res.ok;
      } catch {
        return false;
      }
    },
  };
}
