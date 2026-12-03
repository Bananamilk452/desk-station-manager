import { createAlibaba } from "@ai-sdk/alibaba";
import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createAzure } from "@ai-sdk/azure";
import { createBaseten } from "@ai-sdk/baseten";
import { createCerebras } from "@ai-sdk/cerebras";
import { createCohere } from "@ai-sdk/cohere";
import { createDeepInfra } from "@ai-sdk/deepinfra";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createFireworks } from "@ai-sdk/fireworks";
import { createGoogle } from "@ai-sdk/google";
import { createGoogleVertex } from "@ai-sdk/google-vertex";
import { createGroq } from "@ai-sdk/groq";
import { createHuggingFace } from "@ai-sdk/huggingface";
import { createMiniMax } from "@ai-sdk/minimax";
import { createMistral } from "@ai-sdk/mistral";
import { createMoonshotAI } from "@ai-sdk/moonshotai";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createPerplexity } from "@ai-sdk/perplexity";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { createTogetherAI } from "@ai-sdk/togetherai";
import { createXai } from "@ai-sdk/xai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { createOllama } from "ollama-ai-provider-v2";
import { z } from "zod";
import { checkExternalUrl } from "./url.ts";

// provider 레지스트리 (T6.1, T6.2, ADR 034). 새 provider는 의존성 + 아래 항목 하나로 끝난다.
// 팩토리에는 apiKey/baseURL을 항상 명시해 넘긴다 — 빠뜨리면 SDK가 환경변수(OPENAI_API_KEY 등)로 대체하기 때문이다.

export type FieldKind = "text" | "url" | "headers" | "multiline";

export interface ProviderField {
  name: string;
  label: string;
  /** true면 secrets에 암호화 저장하고 응답에 값을 넣지 않는다 */
  secret: boolean;
  required: boolean;
  kind: FieldKind;
  placeholder?: string;
  help?: string;
}

export type ListModelsMethod =
  | { type: "openai"; path: string }
  | { type: "anthropic" }
  | { type: "google" }
  | { type: "ollama" }
  | { type: "openrouter" }
  | { type: "manual" };

export type ProviderValues = Record<string, string>;

export interface ProviderEntry {
  id: string;
  label: string;
  package: string;
  kind: "official" | "community" | "compatible";
  fields: ProviderField[];
  /** 기본 API 주소 (baseURL 필드가 비었을 때) */
  defaultBaseURL?: string;
  listModels: ListModelsMethod;
  docs: string;
  /** 검증된 값으로 모델 객체를 만드는 함수를 돌려준다 */
  create: (v: ProviderValues) => (modelId: string) => LanguageModelV4;
}

export class ProviderConfigError extends Error {
  override name = "ProviderConfigError";
}

const apiKeyField: ProviderField = {
  name: "apiKey",
  label: "API 키",
  secret: true,
  required: true,
  kind: "text",
};
const baseUrlField = (placeholder: string): ProviderField => ({
  name: "baseURL",
  label: "API 주소 (선택)",
  secret: false,
  required: false,
  kind: "url",
  placeholder,
});
const headersField: ProviderField = {
  name: "headers",
  label: "커스텀 헤더 (선택)",
  secret: true,
  required: false,
  kind: "headers",
  help: '{"X-Header": "값"} 형식의 JSON. 값은 암호화해 저장한다',
};

/** 헤더 JSON 검증: 이름은 토큰 문자, 값은 줄바꿈 없는 문자열 */
export const headersSchema = z
  .record(
    z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/, "헤더 이름 형식 오류"),
    z
      .string()
      .max(4096)
      .refine((v) => !/[\r\n\0]/.test(v), "헤더 값에 줄바꿈을 쓸 수 없습니다"),
  )
  .refine((o) => Object.keys(o).length <= 20, "헤더는 20개까지");

export function parseHeaders(raw: string | undefined): Record<string, string> | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new ProviderConfigError("커스텀 헤더는 JSON 객체여야 합니다");
  }
  const parsed = headersSchema.safeParse(json);
  if (!parsed.success) throw new ProviderConfigError("커스텀 헤더 형식이 올바르지 않습니다");
  return parsed.data;
}

function need(v: ProviderValues, key: string): string {
  const x = v[key];
  if (x === undefined || x.trim() === "")
    throw new ProviderConfigError(`설정 '${key}'가 비어 있습니다`);
  return x.trim();
}

function baseURL(v: ProviderValues, fallback: string): string {
  const x = v["baseURL"]?.trim();
  return x === undefined || x === "" ? fallback : x.replace(/\/+$/, "");
}

/** apiKey + baseURL + headers만 받는 provider */
function simple(
  id: string,
  label: string,
  pkg: string,
  defaultBaseURL: string,
  factory: (s: {
    apiKey: string;
    baseURL: string;
    headers?: Record<string, string>;
  }) => (modelId: string) => LanguageModelV4,
  listModels: ListModelsMethod,
  docs: string,
): ProviderEntry {
  return {
    id,
    label,
    package: pkg,
    kind: "official",
    fields: [apiKeyField, baseUrlField(defaultBaseURL), headersField],
    defaultBaseURL,
    listModels,
    docs,
    create: (v) => {
      const headers = parseHeaders(v["headers"]);
      return factory({
        apiKey: need(v, "apiKey"),
        baseURL: baseURL(v, defaultBaseURL),
        ...(headers === undefined ? {} : { headers }),
      });
    },
  };
}

const openaiList = (path: string): ListModelsMethod => ({ type: "openai", path });

export const PROVIDERS: ProviderEntry[] = [
  simple(
    "openai",
    "OpenAI",
    "@ai-sdk/openai",
    "https://api.openai.com/v1",
    (s) => {
      const p = createOpenAI(s);
      return (m) => p(m);
    },
    openaiList("/models"),
    "https://ai-sdk.dev/providers/ai-sdk-providers/openai",
  ),
  simple(
    "anthropic",
    "Anthropic",
    "@ai-sdk/anthropic",
    "https://api.anthropic.com/v1",
    (s) => {
      const p = createAnthropic(s);
      return (m) => p(m);
    },
    { type: "anthropic" },
    "https://ai-sdk.dev/providers/ai-sdk-providers/anthropic",
  ),
  simple(
    "google",
    "Google Gemini",
    "@ai-sdk/google",
    "https://generativelanguage.googleapis.com/v1beta",
    (s) => {
      const p = createGoogle(s);
      return (m) => p(m);
    },
    { type: "google" },
    "https://ai-sdk.dev/providers/ai-sdk-providers/google-generative-ai",
  ),
  {
    id: "google-vertex",
    label: "Google Vertex AI",
    package: "@ai-sdk/google-vertex",
    kind: "official",
    fields: [
      { name: "project", label: "프로젝트 ID", secret: false, required: true, kind: "text" },
      {
        name: "location",
        label: "리전",
        secret: false,
        required: true,
        kind: "text",
        placeholder: "us-central1",
      },
      {
        name: "credentials",
        label: "서비스 계정 키 (JSON)",
        secret: true,
        required: false,
        kind: "multiline",
        help: "API 키(express 모드)를 쓰면 비워 둔다",
      },
      { ...apiKeyField, required: false, label: "API 키 (express 모드, 선택)" },
    ],
    listModels: { type: "manual" },
    docs: "https://ai-sdk.dev/providers/ai-sdk-providers/google-vertex",
    create: (v) => {
      const project = need(v, "project");
      const location = need(v, "location");
      const creds = v["credentials"]?.trim();
      const apiKey = v["apiKey"]?.trim();
      let credentials: Record<string, unknown> | undefined;
      if (creds !== undefined && creds !== "") {
        try {
          const parsed: unknown = JSON.parse(creds);
          credentials = z.record(z.string(), z.unknown()).parse(parsed);
        } catch {
          throw new ProviderConfigError("서비스 계정 키는 JSON이어야 합니다");
        }
      } else if (apiKey === undefined || apiKey === "") {
        throw new ProviderConfigError("서비스 계정 키나 API 키 중 하나가 필요합니다");
      }
      const p = createGoogleVertex({
        project,
        location,
        ...(credentials === undefined
          ? { apiKey: apiKey ?? "" }
          : { googleAuthOptions: { credentials } }),
      });
      return (m) => p(m);
    },
  },
  {
    id: "amazon-bedrock",
    label: "Amazon Bedrock",
    package: "@ai-sdk/amazon-bedrock",
    kind: "official",
    fields: [
      {
        name: "region",
        label: "리전",
        secret: false,
        required: true,
        kind: "text",
        placeholder: "us-east-1",
      },
      { name: "accessKeyId", label: "Access Key ID", secret: false, required: false, kind: "text" },
      {
        name: "secretAccessKey",
        label: "Secret Access Key",
        secret: true,
        required: false,
        kind: "text",
      },
      { ...apiKeyField, required: false, label: "Bedrock API 키 (선택, 액세스 키 대신)" },
    ],
    listModels: { type: "manual" },
    docs: "https://ai-sdk.dev/providers/ai-sdk-providers/amazon-bedrock",
    create: (v) => {
      const region = need(v, "region");
      const apiKey = v["apiKey"]?.trim();
      const p =
        apiKey !== undefined && apiKey !== ""
          ? createAmazonBedrock({ region, apiKey })
          : createAmazonBedrock({
              region,
              accessKeyId: need(v, "accessKeyId"),
              secretAccessKey: need(v, "secretAccessKey"),
            });
      return (m) => p(m);
    },
  },
  {
    id: "azure",
    label: "Azure OpenAI",
    package: "@ai-sdk/azure",
    kind: "official",
    fields: [
      { name: "resourceName", label: "리소스 이름", secret: false, required: false, kind: "text" },
      baseUrlField("https://<리소스>.openai.azure.com/openai"),
      apiKeyField,
      {
        name: "apiVersion",
        label: "API 버전 (선택)",
        secret: false,
        required: false,
        kind: "text",
      },
    ],
    listModels: { type: "manual" },
    docs: "https://ai-sdk.dev/providers/ai-sdk-providers/azure",
    create: (v) => {
      const apiKey = need(v, "apiKey");
      const base = v["baseURL"]?.trim();
      const apiVersion = v["apiVersion"]?.trim();
      const p = createAzure({
        apiKey,
        ...(base !== undefined && base !== ""
          ? { baseURL: base.replace(/\/+$/, "") }
          : { resourceName: need(v, "resourceName") }),
        ...(apiVersion === undefined || apiVersion === "" ? {} : { apiVersion }),
      });
      return (m) => p(m);
    },
  },
  simple(
    "mistral",
    "Mistral",
    "@ai-sdk/mistral",
    "https://api.mistral.ai/v1",
    (s) => {
      const p = createMistral(s);
      return (m) => p(m);
    },
    openaiList("/models"),
    "https://ai-sdk.dev/providers/ai-sdk-providers/mistral",
  ),
  simple(
    "groq",
    "Groq",
    "@ai-sdk/groq",
    "https://api.groq.com/openai/v1",
    (s) => {
      const p = createGroq(s);
      return (m) => p(m);
    },
    openaiList("/models"),
    "https://ai-sdk.dev/providers/ai-sdk-providers/groq",
  ),
  simple(
    "xai",
    "xAI Grok",
    "@ai-sdk/xai",
    "https://api.x.ai/v1",
    (s) => {
      const p = createXai(s);
      return (m) => p(m);
    },
    openaiList("/models"),
    "https://ai-sdk.dev/providers/ai-sdk-providers/xai",
  ),
  simple(
    "deepseek",
    "DeepSeek",
    "@ai-sdk/deepseek",
    "https://api.deepseek.com",
    (s) => {
      const p = createDeepSeek(s);
      return (m) => p(m);
    },
    openaiList("/models"),
    "https://ai-sdk.dev/providers/ai-sdk-providers/deepseek",
  ),
  simple(
    "cohere",
    "Cohere",
    "@ai-sdk/cohere",
    "https://api.cohere.com/v2",
    (s) => {
      const p = createCohere(s);
      return (m) => p(m);
    },
    { type: "manual" },
    "https://ai-sdk.dev/providers/ai-sdk-providers/cohere",
  ),
  simple(
    "togetherai",
    "Together AI",
    "@ai-sdk/togetherai",
    "https://api.together.xyz/v1",
    (s) => {
      const p = createTogetherAI(s);
      return (m) => p(m);
    },
    openaiList("/models"),
    "https://ai-sdk.dev/providers/ai-sdk-providers/togetherai",
  ),
  simple(
    "fireworks",
    "Fireworks",
    "@ai-sdk/fireworks",
    "https://api.fireworks.ai/inference/v1",
    (s) => {
      const p = createFireworks(s);
      return (m) => p(m);
    },
    openaiList("/models"),
    "https://ai-sdk.dev/providers/ai-sdk-providers/fireworks",
  ),
  simple(
    "cerebras",
    "Cerebras",
    "@ai-sdk/cerebras",
    "https://api.cerebras.ai/v1",
    (s) => {
      const p = createCerebras(s);
      return (m) => p(m);
    },
    openaiList("/models"),
    "https://ai-sdk.dev/providers/ai-sdk-providers/cerebras",
  ),
  simple(
    "perplexity",
    "Perplexity",
    "@ai-sdk/perplexity",
    "https://api.perplexity.ai",
    (s) => {
      const p = createPerplexity(s);
      return (m) => p(m);
    },
    { type: "manual" },
    "https://ai-sdk.dev/providers/ai-sdk-providers/perplexity",
  ),
  simple(
    "deepinfra",
    "DeepInfra",
    "@ai-sdk/deepinfra",
    "https://api.deepinfra.com/v1",
    (s) => {
      const p = createDeepInfra(s);
      return (m) => p(m);
    },
    openaiList("/openai/models"),
    "https://ai-sdk.dev/providers/ai-sdk-providers/deepinfra",
  ),
  simple(
    "moonshotai",
    "Moonshot AI (Kimi)",
    "@ai-sdk/moonshotai",
    "https://api.moonshot.ai/v1",
    (s) => {
      const p = createMoonshotAI(s);
      return (m) => p(m);
    },
    openaiList("/models"),
    "https://ai-sdk.dev/providers/ai-sdk-providers/moonshotai",
  ),
  simple(
    "alibaba",
    "Alibaba (Qwen)",
    "@ai-sdk/alibaba",
    "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    (s) => {
      const p = createAlibaba(s);
      return (m) => p(m);
    },
    { type: "manual" },
    "https://ai-sdk.dev/providers/ai-sdk-providers/alibaba",
  ),
  simple(
    "huggingface",
    "Hugging Face",
    "@ai-sdk/huggingface",
    "https://router.huggingface.co/v1",
    (s) => {
      const p = createHuggingFace(s);
      return (m) => p(m);
    },
    { type: "manual" },
    "https://ai-sdk.dev/providers/ai-sdk-providers/huggingface",
  ),
  simple(
    "baseten",
    "Baseten",
    "@ai-sdk/baseten",
    "https://inference.baseten.co/v1",
    (s) => {
      const p = createBaseten(s);
      return (m) => p(m);
    },
    { type: "manual" },
    "https://ai-sdk.dev/providers/ai-sdk-providers/baseten",
  ),
  simple(
    "minimax",
    "MiniMax",
    "@ai-sdk/minimax",
    "https://api.minimax.io/anthropic/v1",
    (s) => {
      const p = createMiniMax(s);
      return (m) => p(m);
    },
    { type: "manual" },
    "https://ai-sdk.dev/providers/ai-sdk-providers/minimax",
  ),
  {
    id: "openai-compatible",
    label: "OpenAI 호환 API",
    package: "@ai-sdk/openai-compatible",
    kind: "compatible",
    fields: [
      {
        name: "baseURL",
        label: "API 주소",
        secret: false,
        required: true,
        kind: "url",
        placeholder: "http://192.168.0.10:11434/v1",
        help: "Ollama, LM Studio, vLLM, 자체 게이트웨이 등의 /v1 주소",
      },
      { ...apiKeyField, required: false, label: "API 키 (선택)" },
      headersField,
    ],
    listModels: openaiList("/models"),
    docs: "https://ai-sdk.dev/providers/openai-compatible-providers",
    create: (v) => {
      const headers = parseHeaders(v["headers"]);
      const p = createOpenAICompatible({
        name: "openai-compatible",
        baseURL: need(v, "baseURL").replace(/\/+$/, ""),
        // 빈 문자열을 명시해 환경변수 대체를 막는다
        apiKey: v["apiKey"]?.trim() ?? "",
        includeUsage: true,
        ...(headers === undefined ? {} : { headers }),
      });
      return (m) => p.chatModel(m);
    },
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    package: "@openrouter/ai-sdk-provider",
    kind: "community",
    fields: [apiKeyField, baseUrlField("https://openrouter.ai/api/v1"), headersField],
    defaultBaseURL: "https://openrouter.ai/api/v1",
    listModels: { type: "openrouter" },
    docs: "https://ai-sdk.dev/providers/community-providers/openrouter",
    create: (v) => {
      const headers = parseHeaders(v["headers"]);
      const p = createOpenRouter({
        apiKey: need(v, "apiKey"),
        baseURL: baseURL(v, "https://openrouter.ai/api/v1"),
        ...(headers === undefined ? {} : { headers }),
      });
      return (m) => p.chat(m);
    },
  },
  {
    id: "ollama",
    label: "Ollama",
    package: "ollama-ai-provider-v2",
    kind: "community",
    fields: [
      {
        name: "baseURL",
        label: "Ollama 주소",
        secret: false,
        required: true,
        kind: "url",
        placeholder: "http://host.docker.internal:11434/api",
      },
      headersField,
    ],
    listModels: { type: "ollama" },
    docs: "https://ai-sdk.dev/providers/community-providers/ollama",
    create: (v) => {
      const headers = parseHeaders(v["headers"]);
      const p = createOllama({
        baseURL: need(v, "baseURL").replace(/\/+$/, ""),
        ...(headers === undefined ? {} : { headers }),
      });
      return (m) => p(m);
    },
  },
];

export const PROVIDER_MAP = new Map(PROVIDERS.map((p) => [p.id, p]));

export function providerEntry(id: string): ProviderEntry {
  const p = PROVIDER_MAP.get(id);
  if (p === undefined) throw new ProviderConfigError(`등록되지 않은 provider: ${id}`);
  return p;
}

/**
 * 사용자 입력을 검사해 평문 설정과 시크릿으로 나눈다. URL 필드는 checkExternalUrl, 헤더는 JSON 검증.
 * 시크릿 값이 비어 있으면 "바꾸지 않음"으로 보고 결과에서 뺀다.
 */
export function splitProviderValues(
  entry: ProviderEntry,
  input: Record<string, string>,
  opts: { allowInternal?: string[] } = {},
): { config: ProviderValues; secrets: ProviderValues } {
  const config: ProviderValues = {};
  const secrets: ProviderValues = {};
  for (const f of entry.fields) {
    const raw = input[f.name]?.trim() ?? "";
    if (raw === "") continue;
    if (raw.length > 32_768) throw new ProviderConfigError(`'${f.label}' 값이 너무 깁니다`);
    if (f.kind === "url") {
      const c = checkExternalUrl(raw, opts);
      if (!c.ok) throw new ProviderConfigError(`${f.label}: ${c.reason}`);
    }
    if (f.kind === "headers") parseHeaders(raw);
    if (f.secret) secrets[f.name] = raw;
    else config[f.name] = raw;
  }
  for (const k of Object.keys(input)) {
    if (!entry.fields.some((f) => f.name === k))
      throw new ProviderConfigError(`알 수 없는 설정: ${k}`);
  }
  return { config, secrets };
}

/** 저장된 값에 필수 필드가 다 있는가 (없는 이름 목록) */
export function missingFields(entry: ProviderEntry, values: ProviderValues): string[] {
  return entry.fields
    .filter((f) => f.required && (values[f.name] ?? "").trim() === "")
    .map((f) => f.name);
}

/** 레지스트리를 직렬화 (설정 UI용) */
export function serializeRegistry() {
  return PROVIDERS.map((p) => ({
    id: p.id,
    label: p.label,
    package: p.package,
    kind: p.kind,
    fields: p.fields,
    canListModels: p.listModels.type !== "manual",
    docs: p.docs,
  }));
}
