import { randomUUID } from "node:crypto";
import { chmod, copyFile, mkdir, rename, stat, writeFile } from "node:fs/promises";
import type { AgentToolRisk, ToolPreview } from "@desk/module-sdk";
import {
  aiBlockedResult,
  type AgentToolContext,
  type AgentToolDef,
  type ModuleContext,
} from "@desk/module-sdk/server";
import { z } from "zod";
import { checkAiPath } from "./ai-policy.ts";
import { extName, numberedName, parentPath, baseName } from "../shared/paths.ts";
import contractJson from "./docrunner-tools.json" with { type: "json" };
import { markdownToSpecs, MAX_DOC_MARKDOWN } from "./docspec.ts";
import { resolveSafePath } from "./safe-path.ts";
import type { Trash } from "./trash.ts";

// docrunner 문서 도구 (T6.34, T6.35, T6.60, ADR 033, 037) 🔒
// - 실행기 계약(docrunner-tools.json = services/docrunner/tools.json 사본)의 JSON Schema를 zod로 바꿔 입력을 검증한다.
// - 에이전트는 파일 볼륨 가상 경로(`/Docs/a.pdf`)를 준다. gateway가 resolveSafePath로 검증해 상대 경로로 넘기고,
//   출력은 scratch에서 받아 파일 볼륨에 반영한다 (이름 충돌 시 `이름 (2)`, 보호 폴더 금지, 원본 교체는 휴지통 + destructive).
// - 읽기 결과는 외부 콘텐츠(untrusted). 비밀번호는 에이전트 입력으로 받지 않는다(pdf_secure는 승인 카드 입력).

const toolDef = z
  .object({
    summary: z.string(),
    risk: z.string(),
    libreoffice: z.boolean().optional(),
    args: z.record(z.string(), z.unknown()),
    stdout: z.string().optional(),
    outputs: z.string().optional(),
  })
  .loose();
export const DOCRUNNER_CONTRACT = z
  .object({ hermesCommit: z.string(), tools: z.record(z.string(), toolDef) })
  .loose()
  .parse(contractJson);

type JsonSchema = Record<string, unknown>;
const isObj = (v: unknown): v is JsonSchema =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const rec = (v: unknown): JsonSchema => (isObj(v) ? v : {});

const MAX_RESULT_CHARS = 60_000;
const show = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v));
/** 비밀번호 필드는 에이전트에게 보이지 않는다 */
const SECRET_KEYS = new Set(["password", "userPassword", "ownerPassword"]);

interface ToolShape {
  /** 최상위 inputPath 필드 */
  inputKeys: string[];
  /** 최상위 outputName 파일 (확장자 있음) */
  outputKey: string | null;
  outputExts: string[];
  /** 최상위 outputName 폴더 (확장자 없음) */
  dirKeys: string[];
  editable: boolean;
}

function shapeOf(args: JsonSchema): ToolShape {
  const props = rec(args["properties"]);
  const s: ToolShape = {
    inputKeys: [],
    outputKey: null,
    outputExts: [],
    dirKeys: [],
    editable: false,
  };
  for (const [k, raw] of Object.entries(props)) {
    const p = rec(raw);
    const items = rec(p["items"]);
    if (p["x-kind"] === "inputPath" || items["x-kind"] === "inputPath") s.inputKeys.push(k);
    if (p["x-kind"] === "outputName") {
      const exts = Array.isArray(p["x-extensions"])
        ? p["x-extensions"].filter((e): e is string => typeof e === "string")
        : [];
      if (k === "output") {
        s.outputKey = k;
        s.outputExts = exts;
      } else s.dirKeys.push(k);
    }
  }
  s.editable = s.inputKeys.includes("input") && s.outputKey !== null;
  return s;
}

/** 에이전트에게 보여 줄 스키마: 경로 설명을 바꾸고 비밀번호를 뺀다. 원본 교체 옵션을 더한다 */
function agentSchema(args: JsonSchema, shape: ToolShape, replaceable: boolean): JsonSchema {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (node === null || typeof node !== "object") return node;
    const o: JsonSchema = {};
    for (const [k, v] of Object.entries(node)) o[k] = walk(v);
    if (o["x-kind"] === "inputPath") {
      const exts = o["x-extensions"];
      const first = Array.isArray(exts) && typeof exts[0] === "string" ? exts[0] : "";
      o["maxLength"] = 4096;
      o["description"] = `파일 볼륨 경로 (예: /Docs/a${first})`;
    }
    return o;
  };
  const out = rec(walk(args));
  const props = { ...rec(out["properties"]) };
  for (const k of SECRET_KEYS) delete props[k];
  if (shape.outputKey !== null)
    props[shape.outputKey] = {
      type: "string",
      maxLength: 4096,
      description: `저장할 파일 경로 (예: /Docs/결과${shape.outputExts[0] ?? ""}). 같은 이름이 있으면 '이름 (2)'로 저장한다`,
    };
  for (const k of shape.dirKeys)
    props[k] = {
      type: "string",
      maxLength: 4096,
      description: "결과 파일을 넣을 폴더 경로 (예: /Docs/이미지)",
    };
  if (replaceable)
    props["replaceOriginal"] = {
      type: "boolean",
      description:
        "true면 output 대신 원본 파일을 바꾼다 (원본은 휴지통으로, 승인 + 본인 확인 필요)",
    };
  const required = (Array.isArray(out["required"]) ? out["required"] : []).filter(
    (r): r is string =>
      typeof r === "string" && !SECRET_KEYS.has(r) && !(replaceable && r === shape.outputKey),
  );
  return { ...out, properties: props, required };
}

function riskOf(def: z.infer<typeof toolDef>): {
  base: AgentToolRisk;
  modeWrite?: string[];
  replaceable: boolean;
} {
  const r = def.risk;
  if (r === "read") return { base: "read", replaceable: false };
  if (r === "write") return { base: "write", replaceable: false };
  if (r === "write-or-destructive") return { base: "write", replaceable: true };
  // "read (list) | write-or-destructive (add/delete)" 처럼 mode/op에 따라 다른 것
  if (r.startsWith("read")) {
    const writes =
      /\(([^)]*)\)\s*$/
        .exec(r)?.[1]
        ?.split("/")
        .map((x) => x.trim()) ?? [];
    return {
      base: "read",
      modeWrite: writes.length > 0 ? writes : ["*"],
      replaceable: r.includes("destructive"),
    };
  }
  return { base: "write", replaceable: false };
}

export interface DocsToolsDeps {
  root: string;
  trash: Pick<Trash, "put">;
}

function jobId(): string {
  return `doc-${randomUUID()}`;
}

/** 파일 볼륨 가상 경로 → 실행기용 상대 경로 (존재하는 일반 파일) */
async function inputRel(root: string, p: unknown, exts: string[]): Promise<string> {
  const r = await resolveSafePath(root, p, { mustExist: true });
  const s = await stat(r.real);
  if (!s.isFile()) throw new Error(`파일이 아닙니다: ${r.virtual}`);
  if (exts.length > 0 && !exts.includes(`.${extName(r.virtual)}`))
    throw new Error(`지원하지 않는 형식입니다: ${r.virtual}`);
  return r.virtual.slice(1);
}

/** 실행기에 넘길 출력 이름 (실행기 규칙에 맞게 정리) */
function runnerName(virtual: string, fallbackExt: string): string {
  const base = baseName(virtual);
  const ext = extName(base);
  const stem = base.slice(0, base.length - (ext === "" ? 0 : ext.length + 1));
  // 파일 이름 검증(validateNewName)을 통과한 가상 경로라 제어 문자는 없다. 실행기 규칙에 맞게 한 번 더 정리한다
  const safe =
    stem
      .replace(/[\\/<>:"|?*]/g, "_")
      .replace(/^[.-]+/, "")
      .replace(/[. ]+$/, "")
      .slice(0, 100) || "output";
  return `${safe}${ext === "" ? fallbackExt : `.${ext}`}`;
}

/** 새 파일 저장 위치 (이미 있으면 번호를 붙인다) */
async function freeTarget(
  root: string,
  virtual: string,
): Promise<{ virtual: string; real: string }> {
  const dir = parentPath(virtual);
  const name = baseName(virtual);
  for (let n = 1; n < 1000; n++) {
    const v = n === 1 ? virtual : `${dir === "/" ? "" : dir}/${numberedName(name, n)}`;
    const r = await resolveSafePath(root, v, { agentWrite: true, follow: false });
    if (!r.exists) return { virtual: r.virtual, real: r.real };
  }
  throw new Error("저장할 이름을 찾지 못했습니다");
}

async function moveInto(src: string, dest: string) {
  try {
    await rename(src, dest);
  } catch {
    // scratch와 파일 볼륨은 다른 볼륨이다
    await copyFile(src, dest);
  }
  // 결과 파일은 docrunner 그룹 전용 권한(0660)으로 만들어진다. 파일 볼륨의 다른 파일처럼 읽을 수 있게 맞춘다
  // (SMB, docrunner가 다시 읽기)
  await chmod(dest, 0o644).catch(() => undefined);
}

function formatOf(p: string): "md" | "docx" | "pdf" {
  const e = extName(p);
  if (e === "md" || e === "docx" || e === "pdf") return e;
  throw new Error("경로는 .md, .docx, .pdf 중 하나로 끝나야 합니다");
}

const parseCreate = (raw: unknown) =>
  z
    .object({
      path: z.string(),
      markdown: z.string(),
      title: z.string().optional(),
      author: z.string().optional(),
      pageSize: z.enum(["A4", "letter"]).default("A4"),
      overwrite: z.boolean().default(false),
    })
    .parse(raw);

export function docsAgentTools(ctx: ModuleContext, deps: DocsToolsDeps): AgentToolDef[] {
  const docs = ctx.docs;
  if (docs === null) return [];
  const { root } = deps;
  const tools: AgentToolDef[] = [];

  const checkOutputPath = async (p: unknown, exts: string[]) => {
    const r = await resolveSafePath(root, p, { agentWrite: true, follow: false });
    if (exts.length > 0 && !exts.includes(`.${extName(r.virtual)}`))
      throw new Error(`출력 확장자는 ${exts.join(", ")} 중 하나여야 합니다`);
    const parent = await resolveSafePath(root, parentPath(r.virtual), {
      mustExist: true,
      agentWrite: true,
    });
    if (!(await stat(parent.real)).isDirectory()) throw new Error("저장할 폴더가 없습니다");
    return r;
  };

  for (const [name, def] of Object.entries(DOCRUNNER_CONTRACT.tools)) {
    const shape = shapeOf(def.args);
    const risk = riskOf(def);
    const schemaJson = agentSchema(def.args, shape, risk.replaceable);
    const input = z.fromJSONSchema(schemaJson);
    const contract = z.fromJSONSchema(def.args);
    const isWrite = (args: Record<string, unknown>) => {
      if (risk.base !== "read") return true;
      if (risk.modeWrite === undefined) return false;
      const mode = args["mode"] ?? args["op"];
      return risk.modeWrite.includes("*")
        ? mode !== "list"
        : typeof mode === "string" && risk.modeWrite.some((m) => m.split(/\s+/)[0] === mode);
    };
    const replacing = (args: Record<string, unknown>) =>
      risk.replaceable && args["replaceOriginal"] === true;
    const argsOf = (raw: unknown) => rec(raw);

    /** 에이전트 입력 → 실행기 args, 결과 반영 계획 */
    const plan = async (raw: unknown, userInput: Record<string, string> | undefined) => {
      const a = { ...argsOf(raw) };
      const run: Record<string, unknown> = {};
      const props = rec(def.args["properties"]);
      const moves: Array<
        | { kind: "file"; name: string; dest: string; replace: string | null }
        | { kind: "dir"; name: string; dest: string }
      > = [];
      for (const [k, v] of Object.entries(a)) {
        if (k === "replaceOriginal" || SECRET_KEYS.has(k)) continue;
        if (shape.inputKeys.includes(k)) {
          const exts = rec(props[k])["x-extensions"] ?? rec(rec(props[k])["items"])["x-extensions"];
          const list = Array.isArray(exts)
            ? exts.filter((e): e is string => typeof e === "string")
            : [];
          run[k] = Array.isArray(v)
            ? await Promise.all(v.map((x) => inputRel(root, x, list)))
            : await inputRel(root, v, list);
        } else if (k === shape.outputKey) {
          continue;
        } else if (shape.dirKeys.includes(k)) {
          const dir = await resolveSafePath(root, v, { agentWrite: true });
          run[k] = "out";
          moves.push({ kind: "dir", name: "out", dest: dir.virtual });
        } else {
          run[k] = await convertNested(root, v, props[k]);
        }
      }
      if (shape.outputKey !== null) {
        if (replacing(a)) {
          const src = await resolveSafePath(root, a["input"], {
            mustExist: true,
            agentWrite: true,
            follow: false,
          });
          const nm = runnerName(src.virtual, shape.outputExts[0] ?? "");
          run[shape.outputKey] = nm;
          moves.push({ kind: "file", name: nm, dest: src.virtual, replace: src.virtual });
        } else if (a[shape.outputKey] !== undefined) {
          const out = await checkOutputPath(a[shape.outputKey], shape.outputExts);
          const nm = runnerName(out.virtual, shape.outputExts[0] ?? "");
          run[shape.outputKey] = nm;
          moves.push({ kind: "file", name: nm, dest: out.virtual, replace: null });
        }
      }
      if (name === "pdf_secure") {
        const mode = a["mode"];
        if (mode === "encrypt") {
          const up = userInput?.["userPassword"];
          if (up === undefined || up === "")
            throw new Error("승인 카드에서 열기 비밀번호를 입력해야 합니다");
          run["userPassword"] = up;
          if (userInput?.["ownerPassword"] !== undefined && userInput["ownerPassword"] !== "")
            run["ownerPassword"] = userInput["ownerPassword"];
        } else {
          const pw = userInput?.["password"];
          if (pw === undefined || pw === "")
            throw new Error("승인 카드에서 현재 비밀번호를 입력해야 합니다");
          run["password"] = pw;
        }
      }
      const checked = contract.safeParse(run);
      if (!checked.success)
        throw new Error(
          `입력 형식 오류: ${checked.error.issues[0]?.path.join(".") ?? ""} ${checked.error.issues[0]?.message ?? ""}`,
        );
      return { run, moves };
    };

    const summarizeSpec = (a: Record<string, unknown>): Array<{ label: string; value: string }> => {
      const spec = rec(a["spec"]);
      const f: Array<{ label: string; value: string }> = [];
      if (typeof spec["title"] === "string") f.push({ label: "제목", value: spec["title"] });
      for (const k of ["elements", "blocks", "slides", "sheets", "fields"])
        if (Array.isArray(spec[k])) f.push({ label: k, value: `${spec[k].length}개` });
      return f;
    };

    tools.push({
      name,
      description: `${def.summary} (Office/PDF 문서 도구${def.libreoffice === true ? ", LibreOffice" : ""})`,
      risk: risk.base,
      untrusted: risk.base === "read",
      input,
      riskFor: (raw: unknown) => {
        const a = argsOf(raw);
        if (replacing(a)) return "destructive";
        return isWrite(a) ? "write" : "read";
      },
      ...(name === "pdf_secure"
        ? {
            userFields: [
              { name: "userPassword", label: "열기 비밀번호 (암호화할 때)", secret: true },
              { name: "ownerPassword", label: "권한 비밀번호 (선택)", secret: true },
              { name: "password", label: "현재 비밀번호 (해제할 때)", secret: true },
            ],
          }
        : {}),
      preview: async (raw: unknown): Promise<ToolPreview> => {
        const a = argsOf(raw);
        const fields: Array<{ label: string; value: string }> = [];
        for (const k of shape.inputKeys)
          if (a[k] !== undefined)
            fields.push({
              label: "입력",
              value: Array.isArray(a[k]) ? a[k].map(show).join(", ") : show(a[k]),
            });
        if (replacing(a)) fields.push({ label: "저장", value: `${show(a["input"])} (원본 교체)` });
        else if (shape.outputKey !== null && a[shape.outputKey] !== undefined) {
          const out = await checkOutputPath(a[shape.outputKey], shape.outputExts);
          fields.push({
            label: "저장",
            value: out.exists ? `${out.virtual} → 이미 있어 번호를 붙여 새 파일로` : out.virtual,
          });
        }
        for (const k of shape.dirKeys)
          if (a[k] !== undefined) fields.push({ label: "결과 폴더", value: show(a[k]) });
        for (const k of ["mode", "op", "pages", "format"])
          if (typeof a[k] === "string") fields.push({ label: k, value: a[k] });
        fields.push(...summarizeSpec(a));
        const rest = Object.fromEntries(
          Object.entries(a).filter(([k]) => k !== "spec" && !shape.inputKeys.includes(k)),
        );
        return {
          title: `${name}${replacing(a) ? " (원본 교체)" : ""}`,
          summary: replacing(a)
            ? "원본 파일을 바꿉니다. 원본은 휴지통으로 옮깁니다."
            : name === "pdf_secure"
              ? "비밀번호는 아래 칸에 직접 입력합니다. 에이전트에게는 보이지 않습니다."
              : def.summary,
          fields,
          diff: JSON.stringify(a["spec"] ?? rest, null, 1).slice(0, 8000),
        };
      },
      execute: async (raw: unknown, tctx: AgentToolContext) => {
        // 🔒 T10.18: 읽기 동작은 AI 금지 폴더의 문서를 열지 않는다 (내용이 결과로 LLM에 들어간다)
        const a0 = argsOf(raw);
        if (!isWrite(a0))
          for (const k of shape.inputKeys) {
            const v = a0[k];
            for (const p of Array.isArray(v) ? v : v === undefined ? [] : [v])
              if (typeof p === "string" && !(await checkAiPath(ctx, root, p)).allowed)
                return aiBlockedResult("문서");
          }
        const { run, moves } = await plan(raw, tctx.userInput);
        const id = jobId();
        try {
          const res = await docs.run(name, run, { jobId: id, signal: tctx.signal });
          if (!res.ok)
            throw new Error(`${name} 실패: ${res.error?.message ?? res.stderr.slice(0, 500)}`);
          const saved: string[] = [];
          for (const m of moves) {
            if (m.kind === "file") {
              const out = res.outputs.find((o) => o.name === m.name);
              if (out === undefined) throw new Error("결과 파일이 없습니다");
              if (m.replace !== null) {
                // 원본 교체: 원본을 휴지통으로 옮긴 뒤 같은 자리에 쓴다
                const target = await resolveSafePath(root, m.replace, {
                  agentWrite: true,
                  follow: false,
                });
                // 🔒 T11.5: 원본 교체 직전 스냅샷. 실패하면 바꾸지 않는다 (ADR 047)
                await ctx.versions.capture(target.virtual, {
                  source: actorSource(tctx),
                  phase: "before",
                });
                await deps.trash.put(m.replace);
                await moveInto(out.path, target.real);
                await afterAgentWrite(ctx, target.virtual, tctx);
                saved.push(target.virtual);
                await ctx.audit({
                  action: "agent.doc.replace",
                  target: target.virtual,
                  meta: { tool: name },
                });
              } else {
                const t = await freeTarget(root, m.dest);
                await moveInto(out.path, t.real);
                await afterAgentWrite(ctx, t.virtual, tctx);
                saved.push(t.virtual);
                await ctx.audit({
                  action: "agent.doc.create",
                  target: t.virtual,
                  meta: { tool: name },
                });
              }
            } else {
              const dir = await resolveSafePath(root, m.dest, { agentWrite: true });
              await mkdir(dir.real, { recursive: true });
              for (const o of res.outputs.filter((x) => x.name.startsWith(`${m.name}/`))) {
                const t = await freeTarget(
                  root,
                  `${dir.virtual === "/" ? "" : dir.virtual}/${o.name.slice(m.name.length + 1)}`,
                );
                await moveInto(o.path, t.real);
                saved.push(t.virtual);
              }
            }
          }
          if (saved.length > 0) await ctx.search.changed("file", saved).catch(() => undefined);
          const result = res.json ?? res.stdout;
          const text = typeof result === "string" ? result : JSON.stringify(result);
          return {
            ...(saved.length === 0
              ? {}
              : {
                  files: saved,
                  link: `/app/files?path=${encodeURIComponent(parentPath(saved[0] ?? "/"))}`,
                }),
            result:
              text.length > MAX_RESULT_CHARS
                ? `${text.slice(0, MAX_RESULT_CHARS)}…(잘림)`
                : (result ?? null),
          };
        } finally {
          await docs.cleanup(id).catch(() => undefined);
        }
      },
    });
  }

  // ── create_document (ADR 029): 마크다운 → md/docx/pdf ──
  const createInput = z.object({
    path: z
      .string()
      .min(1)
      .max(4096)
      .describe("저장할 경로. 확장자로 형식을 정한다 (.md, .docx, .pdf)"),
    markdown: z
      .string()
      .max(MAX_DOC_MARKDOWN)
      .describe("문서 내용 (마크다운. 표/목록/제목 지원, HTML은 무시, 이미지는 파일 볼륨 경로만)"),
    title: z.string().max(500).optional(),
    author: z.string().max(500).optional(),
    pageSize: z.enum(["A4", "letter"]).default("A4"),
    overwrite: z
      .boolean()
      .default(false)
      .describe("true면 같은 경로의 파일을 바꾼다 (원본은 휴지통, 승인 + 본인 확인)"),
  });
  tools.push(createDocumentTool(ctx, deps, createInput, checkOutputPath, docs));
  return tools;
}

/** JSON 스펙 안의 이미지 `path`(inputPath)를 실행기 상대 경로로 바꾼다 */
async function convertNested(root: string, value: unknown, schema: unknown): Promise<unknown> {
  const s = rec(schema);
  if (s["x-kind"] === "inputPath")
    return inputRel(
      root,
      value,
      Array.isArray(s["x-extensions"])
        ? s["x-extensions"].filter((e): e is string => typeof e === "string")
        : [],
    );
  if (Array.isArray(value))
    return Promise.all(value.map((v) => convertNested(root, v, s["items"])));
  if (value !== null && typeof value === "object") {
    let props = rec(s["properties"]);
    if (Array.isArray(s["anyOf"])) {
      // 요소 종류(type)로 분기를 고른다
      const t = rec(value)["type"];
      const branch = s["anyOf"].map(rec).find((b) => {
        const en = rec(rec(b["properties"])["type"])["enum"];
        return Array.isArray(en) && en.includes(t);
      });
      props = rec(branch?.["properties"]);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = await convertNested(root, v, props[k]);
    return out;
  }
  return value;
}

function createDocumentTool(
  ctx: ModuleContext,
  deps: DocsToolsDeps,
  input: z.ZodObject,
  checkOutputPath: (
    p: unknown,
    exts: string[],
  ) => Promise<{ virtual: string; real: string; exists: boolean }>,
  docs: NonNullable<ModuleContext["docs"]>,
): AgentToolDef {
  return {
    name: "create_document",
    description:
      "마크다운으로 문서 파일을 만든다. 경로 확장자에 따라 .md(메모), .docx(Word), .pdf. 기존 파일 덮어쓰기는 overwrite (삭제급 승인)",
    risk: "write",
    input,
    riskFor: (raw: unknown) => (rec(raw)["overwrite"] === true ? "destructive" : "write"),
    preview: async (raw: unknown) => {
      const a = parseCreate(raw);
      const fmt = formatOf(a.path);
      const out = await checkOutputPath(a.path, [`.${fmt}`]);
      return {
        title: `문서 만들기 (${fmt.toUpperCase()})`,
        summary:
          a.overwrite && out.exists
            ? "기존 파일을 바꿉니다. 원본은 휴지통으로 옮깁니다."
            : "새 파일을 만듭니다.",
        fields: [
          {
            label: "저장",
            value:
              out.exists && !a.overwrite
                ? `${out.virtual} → 이미 있어 번호를 붙여 새 파일로`
                : out.virtual,
          },
          ...(a.title === undefined ? [] : [{ label: "제목", value: a.title }]),
        ],
        diff: a.markdown.slice(0, 20_000),
      };
    },
    execute: async (raw: unknown, tctx: AgentToolContext) => {
      const a = parseCreate(raw);
      const fmt = formatOf(a.path);
      const out = await checkOutputPath(a.path, [`.${fmt}`]);
      const target =
        a.overwrite && out.exists
          ? await (async () => {
              // 🔒 T11.5: 덮어쓰기 직전 스냅샷. 실패하면 바꾸지 않는다
              await ctx.versions.capture(out.virtual, {
                source: actorSource(tctx),
                phase: "before",
              });
              await deps.trash.put(out.virtual);
              return { virtual: out.virtual, real: out.real };
            })()
          : await freeTarget(deps.root, out.virtual);
      if (fmt === "md") {
        await writeFile(target.real, a.markdown, { flag: "wx" });
      } else {
        const specs = await markdownToSpecs(a.markdown, {
          ...(a.title === undefined ? {} : { title: a.title }),
          ...(a.author === undefined ? {} : { author: a.author }),
          pageSize: a.pageSize,
          resolveImage: async (src) => {
            const v = src.startsWith("/") ? src : `${parentPath(out.virtual)}/${src}`;
            try {
              return await inputRel(deps.root, v, [".png", ".jpg", ".jpeg", ".gif", ".bmp"]);
            } catch {
              return null;
            }
          },
        });
        const id = jobId();
        try {
          const name = `document.${fmt}`;
          const res = await docs.run(
            fmt === "pdf" ? "pdf_create" : "docx_create",
            { output: name, spec: fmt === "pdf" ? specs.pdf : specs.docx },
            { jobId: id, signal: tctx.signal },
          );
          if (!res.ok)
            throw new Error(
              `문서를 만들지 못했습니다: ${res.error?.message ?? res.stderr.slice(0, 300)}`,
            );
          const file = res.outputs.find((o) => o.name === name);
          if (file === undefined) throw new Error("결과 파일이 없습니다");
          await moveInto(file.path, target.real);
        } finally {
          await docs.cleanup(id).catch(() => undefined);
        }
      }
      await afterAgentWrite(ctx, target.virtual, tctx);
      await ctx.audit({
        action: "agent.doc.create",
        target: target.virtual,
        meta: { format: fmt, overwrite: a.overwrite },
      });
      await ctx.search.changed("file", [target.virtual]).catch(() => undefined);
      return {
        path: target.virtual,
        link: `/app/files?path=${encodeURIComponent(parentPath(target.virtual))}`,
      };
    },
  };
}

/** 에이전트가 쓴 결과를 버전으로 남긴다. 쓰기는 이미 끝났으므로 실패는 로그만 (ADR 047) */
/** 자동화가 부른 도구면 버전 출처를 automation으로 남긴다 (API v9) */
function actorSource(tctx: AgentToolContext): "agent" | "automation" {
  return tctx.actor === "automation" ? "automation" : "agent";
}

async function afterAgentWrite(
  ctx: ModuleContext,
  virtual: string,
  tctx: AgentToolContext,
): Promise<void> {
  await ctx.versions
    .capture(virtual, { source: actorSource(tctx), phase: "after" })
    .catch((err: unknown) => ctx.logger.warn({ err: String(err) }, "version capture failed"));
}

/** notes 내보내기 (T6.35): 같은 변환기로 파일을 만든다. 사용자 동작이라 승인 없이 실행한다 */
export async function exportMarkdown(
  ctx: ModuleContext,
  deps: { root: string },
  opts: { markdown: string; dest: string; format: "docx" | "pdf"; title?: string },
): Promise<string> {
  const docs = ctx.docs;
  if (docs === null) throw new Error("문서 실행기(docrunner)가 설치되어 있지 않습니다");
  const out = await resolveSafePath(deps.root, opts.dest, { follow: false });
  const target = await freeTarget(deps.root, out.virtual);
  const specs = await markdownToSpecs(opts.markdown, {
    ...(opts.title === undefined ? {} : { title: opts.title }),
    resolveImage: async (src) => {
      const v = src.startsWith("/") ? src : `${parentPath(out.virtual)}/${src}`;
      try {
        return await inputRel(deps.root, v, [".png", ".jpg", ".jpeg", ".gif", ".bmp"]);
      } catch {
        return null;
      }
    },
  });
  const id = jobId();
  try {
    const name = `document.${opts.format}`;
    const res = await docs.run(
      opts.format === "pdf" ? "pdf_create" : "docx_create",
      { output: name, spec: opts.format === "pdf" ? specs.pdf : specs.docx },
      { jobId: id },
    );
    if (!res.ok) throw new Error(`문서를 만들지 못했습니다: ${res.error?.message ?? ""}`);
    const file = res.outputs.find((o) => o.name === name);
    if (file === undefined) throw new Error("결과 파일이 없습니다");
    await moveInto(file.path, target.real);
  } finally {
    await docs.cleanup(id).catch(() => undefined);
  }
  await ctx.search.changed("file", [target.virtual]).catch(() => undefined);
  return target.virtual;
}
