import { AppError, ErrorCode } from "@desk/shared";
import { indexSourceSchema, normalizeQuery } from "@desk/search";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { validate } from "../http/validate.ts";

// 통합 검색 API (SPEC 7.7/7.8, T5.15). 브라우저는 Meilisearch에 직접 접근하지 않는다.

/** 소스 하나가 이보다 늦으면 그 소스는 오류로 끝낸다 */
const SOURCE_TIMEOUT_MS = 5000;

const queryParams = z.object({
  q: z.string().max(500),
  /** 쉼표로 구분한 소스 ID. 없으면 전체 */
  sources: z
    .string()
    .max(500)
    .regex(/^[a-z0-9,-]*$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(20).default(5),
});

function pickSources(core: Core, sources: string | undefined) {
  const all = core.search.sources();
  if (sources === undefined || sources === "") return all;
  const wanted = new Set(sources.split(","));
  return all.filter((s) => wanted.has(s.id));
}

function timeout<T>(p: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    signal.addEventListener("abort", () => clearTimeout(t), { once: true });
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

export function searchRoutes(core: Core) {
  return (
    new Hono<AppEnv>()
      .get("/sources", (c) => c.json({ items: core.search.sources() }))
      // SSE (T5.15): 소스별 결과를 도착 순서대로 `results` → `done`, 마지막에 `end`.
      // 클라이언트가 연결을 끊으면(AbortController) 진행 중인 검색도 취소한다.
      .get("/stream", validate("query", queryParams), (c) => {
        const { q, sources, limit } = c.req.valid("query");
        const query = normalizeQuery(q);
        const list = pickSources(core, sources);
        return streamSSE(c, async (stream) => {
          const ac = new AbortController();
          stream.onAbort(() => ac.abort());
          let chain = Promise.resolve();
          const write = (event: string, data: unknown) => {
            chain = chain.then(async () => {
              if (!ac.signal.aborted) await stream.writeSSE({ event, data: JSON.stringify(data) });
            });
            return chain;
          };
          if (query !== "") {
            await Promise.all(
              list.map(async (s) => {
                const started = performance.now();
                try {
                  const res = await timeout(
                    core.search.searchSource(s.id, query, { limit, signal: ac.signal }),
                    SOURCE_TIMEOUT_MS,
                    ac.signal,
                  );
                  await write("results", { source: s.id, items: res.items });
                  await write("done", {
                    source: s.id,
                    tookMs: Math.round(performance.now() - started),
                    via: res.via,
                  });
                } catch (err) {
                  if (ac.signal.aborted) return;
                  core.logger.warn({ source: s.id, err: String(err) }, "search source failed");
                  await write("done", {
                    source: s.id,
                    tookMs: Math.round(performance.now() - started),
                    error: "검색하지 못했습니다",
                  });
                }
              }),
            );
          }
          await write("end", { sources: list.map((s) => s.id) });
        });
      })
      // 같은 결과를 한 번에 (에이전트 도구, 테스트)
      .get("/", validate("query", queryParams), async (c) => {
        const { q, sources, limit } = c.req.valid("query");
        const signal = c.req.raw.signal;
        const results = await Promise.all(
          pickSources(core, sources).map(async (s) => {
            try {
              const r = await core.search.searchSource(s.id, q, { limit, signal });
              return { source: s.id, ...r };
            } catch {
              return {
                source: s.id,
                items: [],
                via: "live" as const,
                error: "검색하지 못했습니다",
              };
            }
          }),
        );
        return c.json({ results });
      })
      .get("/status", async (c) => c.json(await core.search.status()))
      // 전체 재인덱싱 (T5.6): job ID를 돌려주고 진행은 SSE(`module` 이벤트, search/reindex)로 보낸다
      .post(
        "/reindex",
        validate(
          "json",
          z.object({ source: indexSourceSchema.optional(), force: z.boolean().default(true) }),
        ),
        async (c) => {
          if (!core.search.configured)
            throw new AppError(ErrorCode.Unavailable, "검색 엔진이 설정되지 않았습니다");
          const body = c.req.valid("json");
          const res = await core.search.reindex({
            force: body.force,
            ...(body.source === undefined ? {} : { source: body.source }),
          });
          await core.audit.record({
            action: "search.reindex",
            target: body.source ?? "all",
            req: c.var.req,
            sessionId: c.var.session?.id ?? null,
            meta: { force: body.force, jobId: res.jobId },
          });
          return c.json(res, 202);
        },
      )
  );
}
