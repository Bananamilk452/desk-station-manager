import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// .oxlintrc.json의 no-restricted-imports가 packages/llm 밖의 LLM SDK import를 막는지 검증한다 (T0.4).
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const oxlintBin = join(repoRoot, "node_modules", "oxlint", "bin", "oxlint");

const files: Record<string, string> = {
  "packages/llm/src/ok.ts": 'import { openai } from "@ai-sdk/openai";\nexport const m = openai;\n',
  "apps/gateway/src/bad-ai-sdk.ts":
    'import { anthropic } from "@ai-sdk/anthropic";\nexport const m = anthropic;\n',
  "apps/gateway/src/bad-vendor.ts": 'import OpenAI from "openai";\nexport const c = OpenAI;\n',
  "modules/agent/server/bad-community.ts":
    'import { createOllama } from "ollama-ai-provider";\nexport const o = createOllama;\n',
  // ADR 034: v2 이름의 커뮤니티 provider와 AI SDK 본체도 packages/llm(@desk/llm 재노출)으로만
  "modules/agent/server/bad-community-v2.ts":
    'import { createOllama } from "ollama-ai-provider-v2";\nexport const o = createOllama;\n',
  "apps/gateway/src/bad-ai-core.ts":
    'import { streamText } from "ai";\nexport const s = streamText;\n',
  "packages/llm/src/ok-ai-core.ts":
    'import { streamText } from "ai";\nexport const s = streamText;\n',
  "apps/web/src/ok-react.ts":
    'import { useChat } from "@ai-sdk/react";\nexport const u = useChat;\n',
  // 모듈 SDK v4 (ADR 023): 모듈은 자기 테이블만
  "modules/mail/server/bad-db.ts": 'import { schema } from "@desk/db";\nexport const s = schema;\n',
  "modules/mail/server/bad-schema.ts":
    'import { owner } from "@desk/db/schema";\nexport const o = owner;\n',
  "modules/mail/server/ok-own.ts":
    'import { mailMessages } from "@desk/db/mail";\nexport const m = mailMessages;\n',
  "apps/gateway/src/ok-core-db.ts":
    'import { schema } from "@desk/db";\nexport const s = schema;\n',
};

interface Diagnostic {
  code: string;
  filename: string;
}

let dir = "";
let diagnostics: Diagnostic[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "desk-lint-"));
  const config: Record<string, unknown> = JSON.parse(
    readFileSync(join(repoRoot, ".oxlintrc.json"), "utf8"),
  );
  delete config["$schema"];
  writeFileSync(join(dir, ".oxlintrc.json"), JSON.stringify(config));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  let out = "";
  try {
    out = execFileSync(
      process.execPath,
      [oxlintBin, "--format", "json", "-c", ".oxlintrc.json", "."],
      {
        cwd: dir,
        encoding: "utf8",
      },
    );
  } catch (err) {
    // 진단이 있으면 oxlint가 0이 아닌 코드로 끝나므로 stdout을 그대로 쓴다.
    if (
      err !== null &&
      typeof err === "object" &&
      "stdout" in err &&
      typeof err.stdout === "string"
    ) {
      out = err.stdout;
    }
  }
  const parsed: unknown = JSON.parse(out);
  const list =
    parsed !== null && typeof parsed === "object" && "diagnostics" in parsed
      ? parsed.diagnostics
      : [];
  diagnostics = (Array.isArray(list) ? list : [])
    .filter(isDiagnostic)
    .filter((d) => d.code.includes("no-restricted-imports"));
});

function isDiagnostic(value: unknown): value is Diagnostic {
  return (
    value !== null &&
    typeof value === "object" &&
    "code" in value &&
    typeof value.code === "string" &&
    "filename" in value &&
    typeof value.filename === "string"
  );
}

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const flagged = (rel: string) =>
  diagnostics.some((d) => d.filename.replaceAll("\\", "/").endsWith(rel));

describe("LLM import 제한", () => {
  it("packages/llm 안에서는 provider import를 허용한다", () => {
    expect(flagged("packages/llm/src/ok.ts")).toBe(false);
  });

  it("밖에서 @ai-sdk provider를 막는다", () => {
    expect(flagged("apps/gateway/src/bad-ai-sdk.ts")).toBe(true);
  });

  it("밖에서 벤더 SDK를 막는다", () => {
    expect(flagged("apps/gateway/src/bad-vendor.ts")).toBe(true);
  });

  it("밖에서 커뮤니티 provider를 막는다", () => {
    expect(flagged("modules/agent/server/bad-community.ts")).toBe(true);
  });

  it("v2 커뮤니티 provider와 ai 본체도 밖에서 막는다 (ADR 034)", () => {
    expect(flagged("modules/agent/server/bad-community-v2.ts")).toBe(true);
    expect(flagged("apps/gateway/src/bad-ai-core.ts")).toBe(true);
    expect(flagged("packages/llm/src/ok-ai-core.ts")).toBe(false);
  });

  it("UI 훅(@ai-sdk/react)은 허용한다", () => {
    expect(flagged("apps/web/src/ok-react.ts")).toBe(false);
  });
});

describe("모듈 DB 접근 제한 (ADR 023)", () => {
  it("모듈에서 @desk/db 루트와 코어 스키마를 막는다", () => {
    expect(flagged("modules/mail/server/bad-db.ts")).toBe(true);
    expect(flagged("modules/mail/server/bad-schema.ts")).toBe(true);
  });

  it("모듈 자기 테이블과 gateway의 코어 접근은 허용한다", () => {
    expect(flagged("modules/mail/server/ok-own.ts")).toBe(false);
    expect(flagged("apps/gateway/src/ok-core-db.ts")).toBe(false);
  });

  it("모듈에서도 LLM SDK 제한은 그대로다", () => {
    expect(flagged("modules/agent/server/bad-community.ts")).toBe(true);
  });
});
