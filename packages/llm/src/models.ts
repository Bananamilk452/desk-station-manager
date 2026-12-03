import { z } from "zod";
import {
  parseHeaders,
  ProviderConfigError,
  type ProviderEntry,
  type ProviderValues,
} from "./registry.ts";

// 모델 목록 조회 (T6.11, ADR 034). 응답은 zod로 검증하고, 오류 메시지에 응답 본문/키를 넣지 않는다.

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

const openaiList = z.object({ data: z.array(z.object({ id: z.string().max(256) })) });
const anthropicList = z.object({
  data: z.array(z.object({ id: z.string().max(256) })),
  has_more: z.boolean().optional(),
  last_id: z.string().nullable().optional(),
});
const googleList = z.object({
  models: z
    .array(
      z.object({
        name: z.string().max(256),
        supportedGenerationMethods: z.array(z.string()).optional(),
      }),
    )
    .default([]),
  nextPageToken: z.string().optional(),
});
const ollamaList = z.object({ models: z.array(z.object({ name: z.string().max(256) })) });

const MAX_MODELS = 2000;

async function getJson(
  fetchFn: FetchFn,
  url: string,
  headers: Record<string, string>,
  signal?: AbortSignal,
) {
  let res: Response;
  try {
    res = await fetchFn(url, {
      headers,
      redirect: "error",
      ...(signal === undefined ? {} : { signal }),
    });
  } catch {
    throw new ProviderConfigError("모델 목록 서버에 연결할 수 없습니다");
  }
  if (res.status === 401 || res.status === 403)
    throw new ProviderConfigError(`인증 실패 (${res.status}): API 키를 확인하세요`);
  if (!res.ok) throw new ProviderConfigError(`모델 목록 조회 실패 (${res.status})`);
  try {
    const json: unknown = await res.json();
    return json;
  } catch {
    throw new ProviderConfigError("모델 목록 응답이 JSON이 아닙니다");
  }
}

function parse<T>(schema: z.ZodType<T>, json: unknown): T {
  const r = schema.safeParse(json);
  if (!r.success) throw new ProviderConfigError("모델 목록 응답 형식이 예상과 다릅니다");
  return r.data;
}

export async function listProviderModels(
  entry: ProviderEntry,
  values: ProviderValues,
  fetchFn: FetchFn = fetch,
  signal?: AbortSignal,
): Promise<string[]> {
  const m = entry.listModels;
  const extra = parseHeaders(values["headers"]) ?? {};
  const base = (values["baseURL"]?.trim() || entry.defaultBaseURL || "").replace(/\/+$/, "");
  const key = values["apiKey"]?.trim() ?? "";
  const ids: string[] = [];
  switch (m.type) {
    case "manual":
      throw new ProviderConfigError(
        "이 provider는 모델 목록 조회를 지원하지 않습니다. 직접 입력하세요",
      );
    case "openai": {
      const json = await getJson(
        fetchFn,
        `${base}${m.path}`,
        { ...extra, ...(key === "" ? {} : { authorization: `Bearer ${key}` }) },
        signal,
      );
      ids.push(...parse(openaiList, json).data.map((d) => d.id));
      break;
    }
    case "openrouter": {
      const json = await getJson(fetchFn, `${base}/models`, extra, signal);
      ids.push(...parse(openaiList, json).data.map((d) => d.id));
      break;
    }
    case "anthropic": {
      let after: string | null = null;
      for (let i = 0; i < 10; i++) {
        const q: string =
          after === null ? "?limit=1000" : `?limit=1000&after_id=${encodeURIComponent(after)}`;
        const page = parse(
          anthropicList,
          await getJson(
            fetchFn,
            `${base}/models${q}`,
            { ...extra, "x-api-key": key, "anthropic-version": "2023-06-01" },
            signal,
          ),
        );
        ids.push(...page.data.map((d) => d.id));
        if (page.has_more !== true || page.last_id == null) break;
        after = page.last_id;
      }
      break;
    }
    case "google": {
      let token: string | undefined;
      for (let i = 0; i < 10; i++) {
        const q = `?pageSize=1000${token === undefined ? "" : `&pageToken=${encodeURIComponent(token)}`}`;
        const page = parse(
          googleList,
          await getJson(fetchFn, `${base}/models${q}`, { ...extra, "x-goog-api-key": key }, signal),
        );
        for (const md of page.models) {
          if (md.supportedGenerationMethods?.includes("generateContent") === false) continue;
          ids.push(md.name.replace(/^models\//, ""));
        }
        if (page.nextPageToken === undefined || page.nextPageToken === "") break;
        token = page.nextPageToken;
      }
      break;
    }
    case "ollama": {
      // baseURL은 `/api`로 끝난다 (ollama-ai-provider-v2 규칙)
      const json = await getJson(fetchFn, `${base.replace(/\/api$/, "")}/api/tags`, extra, signal);
      ids.push(...parse(ollamaList, json).models.map((d) => d.name));
      break;
    }
  }
  return [...new Set(ids)].toSorted().slice(0, MAX_MODELS);
}
