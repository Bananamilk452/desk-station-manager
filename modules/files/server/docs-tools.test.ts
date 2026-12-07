import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentToolDef, DocRunnerResult, ModuleDocRunner } from "@desk/module-sdk/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { docsAgentTools, DOCRUNNER_CONTRACT } from "./docs-tools.ts";
import { markdownToSpecs, toReportlab } from "./docspec.ts";
import { createFakeCtx, type FakeCtx } from "./test-ctx.ts";
import { Trash } from "./trash.ts";

// T6.34, T6.60 🔒 문서 도구: 경로 검증, 보호 폴더, 이름 충돌, 원본 교체(destructive + 휴지통), 원격 이미지/HTML 거부

describe("markdownToSpecs", () => {
  it("제목/문단/목록/표/코드를 pdf·docx 스펙으로 바꾼다", async () => {
    const md =
      "---\ntitle: 회의 요약\n---\n# 안건\n\n**검색** 기능과 _배포_\n\n- 하나\n- 둘\n  - 셋\n\n1. 첫째\n\n| 항목 | 담당 |\n| --- | --- |\n| 검색 | 김민준 |\n";
    const s = await markdownToSpecs(md, { resolveImage: () => Promise.resolve(null) });
    expect(s.pdf.title).toBe("회의 요약");
    expect(s.pdf.elements[0]).toEqual({ type: "heading", text: "안건", level: 1 });
    expect(s.pdf.elements[1]).toEqual({
      type: "paragraph",
      text: "<b>검색</b> 기능과 <i>배포</i>",
    });
    expect(s.docx.blocks).toContainEqual({ type: "bullet_list", items: ["하나", "둘", "  셋"] });
    expect(s.docx.blocks).toContainEqual({ type: "numbered_list", items: ["첫째"] });
    expect(s.docx.blocks).toContainEqual({
      type: "table",
      header: ["항목", "담당"],
      rows: [["검색", "김민준"]],
    });
    expect(s.pdf.elements).toContainEqual({
      type: "table",
      rows: [
        ["항목", "담당"],
        ["검색", "김민준"],
      ],
      header: true,
    });
  });

  it("raw HTML은 해석하지 않고 원격 이미지는 넣지 않는다", async () => {
    const s = await markdownToSpecs(
      "<script>alert(1)</script>\n\n![x](https://evil.example/t.png)\n\n![y](./a.png)",
      {
        resolveImage: (src) => Promise.resolve(src === "./a.png" ? "Docs/a.png" : null),
      },
    );
    const json = JSON.stringify({ pdf: s.pdf, docx: s.docx });
    expect(json).not.toContain("script");
    expect(json).not.toContain("evil.example");
    expect(s.pdf.elements).toContainEqual({ type: "image", path: "Docs/a.png", width: 400 });
    expect(s.skipped.join(" ")).toMatch(/원격 이미지/);
    expect(s.skipped.join(" ")).toMatch(/HTML/);
  });

  it("reportlab 마크업의 특수 문자를 이스케이프한다 (<img> 주입 방지)", () => {
    expect(toReportlab([{ text: '<img src="/etc/passwd"/> & 1 < 2' }])).toBe(
      '&lt;img src="/etc/passwd"/&gt; &amp; 1 &lt; 2',
    );
  });
});

describe("docrunner 계약", () => {
  it("modules/files 사본이 services/docrunner/tools.json과 같다", async () => {
    const src = fileURLToPath(new URL("../../../services/docrunner/tools.json", import.meta.url));
    const copy = fileURLToPath(new URL("./docrunner-tools.json", import.meta.url));
    expect(JSON.parse(await readFile(copy, "utf8"))).toEqual(
      JSON.parse(await readFile(src, "utf8")),
    );
    expect(Object.keys(DOCRUNNER_CONTRACT.tools)).toHaveLength(30);
  });
});

describe("docsAgentTools", () => {
  let ctx: FakeCtx;
  let root: string;
  let scratch: string;
  const runs: Array<{ tool: string; args: Record<string, unknown> }> = [];
  let tools: AgentToolDef[];
  const tool = (n: string) => {
    const t = tools.find((x) => x.name === n);
    if (t === undefined) throw new Error(`no tool ${n}`);
    return t;
  };
  const signal = new AbortController().signal;

  beforeEach(async () => {
    runs.length = 0;
    ctx = await createFakeCtx();
    root = path.join(ctx.paths.data, "files");
    scratch = path.join(ctx.base, "scratch");
    await mkdir(path.join(root, "Docs"), { recursive: true });
    await mkdir(path.join(root, ".agent", "skills"), { recursive: true });
    await writeFile(path.join(root, "Docs", "a.pdf"), "%PDF-1.4 original");
    await writeFile(path.join(root, "Docs", "b.docx"), "docx original");
    const docs: ModuleDocRunner = {
      run: async (t, args, opts) => {
        runs.push({ tool: t, args });
        const dir = path.join(scratch, opts.jobId);
        await mkdir(dir, { recursive: true });
        const outputs: DocRunnerResult["outputs"] = [];
        if (typeof args["output"] === "string") {
          await writeFile(path.join(dir, args["output"]), `made by ${t}`);
          outputs.push({ name: args["output"], size: 10, path: path.join(dir, args["output"]) });
        }
        return {
          ok: true,
          stdout: '{"pages":["안녕"]}',
          stderr: "",
          json: { pages: ["안녕"] },
          outputs,
        };
      },
      cleanup: () => Promise.resolve(),
      health: () => Promise.resolve(true),
    };
    ctx.docs = docs;
    tools = docsAgentTools(ctx, { root, trash: new Trash(root) });
  });
  afterEach(async () => {
    await ctx.cleanup();
  });

  it("docrunner가 없으면 도구가 없다", async () => {
    ctx.docs = null;
    expect(docsAgentTools(ctx, { root, trash: new Trash(root) })).toEqual([]);
  });

  it("30개 도구 + create_document, 위험도와 untrusted 표시", () => {
    expect(tools).toHaveLength(31);
    expect(tool("pdf_read")).toMatchObject({ risk: "read", untrusted: true });
    expect(tool("pdf_create")).toMatchObject({ risk: "write", untrusted: false });
    expect(tool("docx_edit").risk).toBe("write");
  });

  it("읽기: 가상 경로를 상대 경로로 바꿔 넘긴다. 경로 탈출은 거부", async () => {
    const t = tool("pdf_read");
    const out = await t.execute(t.input.parse({ input: "/Docs/a.pdf" }), { signal });
    expect(runs[0]).toEqual({ tool: "pdf_read", args: { input: "Docs/a.pdf" } });
    expect(out).toMatchObject({ result: { pages: ["안녕"] } });
    await expect(t.execute({ input: "/../etc/passwd" }, { signal })).rejects.toThrow(/상위|경로/);
    await expect(t.execute({ input: "/Docs/b.docx" }, { signal })).rejects.toThrow(/형식/);
  });

  it("비밀번호 필드는 에이전트 입력에 없다", () => {
    expect(tool("pdf_read").input.safeParse({ input: "/Docs/a.pdf", password: "x" }).success).toBe(
      false,
    );
    expect(tool("pdf_secure").userFields?.map((f) => f.name)).toEqual([
      "userPassword",
      "ownerPassword",
      "password",
    ]);
  });

  it("새 파일: 같은 이름이 있으면 번호를 붙이고, 보호 폴더(/.agent)에는 쓰지 않는다", async () => {
    const t = tool("pdf_split");
    const res = await t.execute(
      t.input.parse({ input: "/Docs/a.pdf", output: "/Docs/a.pdf", pages: "1" }),
      { signal },
    );
    expect(res).toMatchObject({ files: ["/Docs/a (2).pdf"] });
    expect(await readFile(path.join(root, "Docs", "a.pdf"), "utf8")).toBe("%PDF-1.4 original");
    await expect(
      t.execute(
        t.input.parse({ input: "/Docs/a.pdf", output: "/.agent/skills/x.pdf", pages: "1" }),
        { signal },
      ),
    ).rejects.toThrow(/에이전트는/);
  });

  it("원본 교체는 destructive이고 원본을 휴지통에 옮긴다", async () => {
    const t = tool("docx_edit");
    const input = t.input.parse({ input: "/Docs/b.docx", replaceOriginal: true, op: "normalize" });
    expect(await t.riskFor?.(input)).toBe("destructive");
    expect(
      await t.riskFor?.(
        t.input.parse({ input: "/Docs/b.docx", output: "/Docs/c.docx", op: "normalize" }),
      ),
    ).toBe("write");
    const p = await t.preview?.(input, { signal });
    expect(p?.summary).toMatch(/휴지통/);
    await t.execute(input, { signal });
    expect(await readFile(path.join(root, "Docs", "b.docx"), "utf8")).toBe("made by docx_edit");
    expect(await new Trash(root).list()).toHaveLength(1);
    // 🔒 T11.5: 교체 직전 스냅샷(agent/before) → 교체 → 결과(agent/after)
    expect(ctx.versionCalls).toEqual([
      { op: "capture", path: "/Docs/b.docx", source: "agent", phase: "before", bundle: false },
      { op: "capture", path: "/Docs/b.docx", source: "agent", phase: "after", bundle: false },
    ]);
  });

  it("🔒 원본 교체/덮어쓰기는 쓰기 직전 스냅샷이 실패하면 원본을 건드리지 않는다", async () => {
    ctx.versions = {
      ...ctx.versions,
      capture: () => Promise.reject(new Error("version store unavailable")),
    };
    tools = docsAgentTools(ctx, { root, trash: new Trash(root) });
    const t = tool("docx_edit");
    await expect(
      t.execute(t.input.parse({ input: "/Docs/b.docx", replaceOriginal: true, op: "normalize" }), {
        signal,
      }),
    ).rejects.toThrow(/version store/);
    expect(await readFile(path.join(root, "Docs", "b.docx"), "utf8")).toBe("docx original");
    expect(await new Trash(root).list()).toHaveLength(0);
    const c = tool("create_document");
    await expect(
      c.execute(c.input.parse({ path: "/Docs/b.docx", markdown: "# x", overwrite: true }), {
        signal,
      }),
    ).rejects.toThrow(/version store/);
    expect(await readFile(path.join(root, "Docs", "b.docx"), "utf8")).toBe("docx original");
  });

  it("pdf_secure 비밀번호는 승인 카드 입력(userInput)으로만 들어간다", async () => {
    const t = tool("pdf_secure");
    const input = t.input.parse({ input: "/Docs/a.pdf", output: "/Docs/s.pdf", mode: "encrypt" });
    await expect(t.execute(input, { signal })).rejects.toThrow(/승인 카드/);
    await t.execute(input, { signal, userInput: { userPassword: "pw-123456" } });
    expect(runs.at(-1)?.args).toMatchObject({ userPassword: "pw-123456" });
  });

  it("create_document: md는 바로, pdf는 pdf_create 스펙으로 만든다. 덮어쓰기는 destructive", async () => {
    const t = tool("create_document");
    const md = await t.execute(t.input.parse({ path: "/Docs/메모.md", markdown: "# 안녕" }), {
      signal,
    });
    expect(md).toMatchObject({ path: "/Docs/메모.md" });
    const pdf = await t.execute(
      t.input.parse({ path: "/Docs/요약.pdf", markdown: "# 요약\n\n내용", title: "요약" }),
      { signal },
    );
    expect(pdf).toMatchObject({ path: "/Docs/요약.pdf" });
    expect(runs.at(-1)).toMatchObject({
      tool: "pdf_create",
      args: { output: "document.pdf", spec: { title: "요약", page_size: "A4" } },
    });
    expect(
      await t.riskFor?.(t.input.parse({ path: "/Docs/요약.pdf", markdown: "x", overwrite: true })),
    ).toBe("destructive");
    await expect(
      t.execute(t.input.parse({ path: "/Docs/x.txt", markdown: "x" }), { signal }),
    ).rejects.toThrow(/\.md, \.docx, \.pdf/);
  });
});
