import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentToolDef } from "@desk/module-sdk/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { etagOf, filesAgentTools } from "./agent-tools.ts";
import { applyEdits, filesEditTools } from "./edit-tools.ts";
import { createFakeCtx, type FakeCtx } from "./test-ctx.ts";
import { Trash } from "./trash.ts";

// T6.62~T6.64 🔒 files 편집 도구: 보호 폴더, 경로 탈출, etag 충돌, 직전 스냅샷, AI 금지 폴더, 휴지통

const signal = new AbortController().signal;

let ctx: FakeCtx;
let root: string;
let tools: AgentToolDef[];

const tool = (n: string) => {
  const t = [...tools, ...filesAgentTools(ctx, root)].find((x) => x.name === n);
  if (t === undefined) throw new Error(`no tool ${n}`);
  return t;
};
const run = (n: string, raw: unknown) => {
  const t = tool(n);
  return t.execute(t.input.parse(raw), { signal });
};
const preview = (n: string, raw: unknown) => {
  const t = tool(n);
  if (t.preview === undefined) throw new Error(`no preview ${n}`);
  return t.preview(t.input.parse(raw), { signal });
};
const disk = (p: string) => path.join(root, ...p.split("/").filter(Boolean));
const read = (p: string) => readFile(disk(p), "utf8");
const exists = (p: string) =>
  readFile(disk(p)).then(
    () => true,
    () => false,
  );
const readEtag = async (p: string) => {
  const r = (await run("read_file", { path: p })) as { etag: string };
  return r.etag;
};

beforeEach(async () => {
  ctx = await createFakeCtx();
  root = path.join(ctx.paths.data, "files");
  await mkdir(disk("/Docs/sub"), { recursive: true });
  await mkdir(disk("/.agent/skills/s"), { recursive: true });
  await mkdir(disk("/Secret"), { recursive: true });
  await writeFile(disk("/Docs/todo.txt"), "하나\n둘\n셋\n");
  await writeFile(disk("/Docs/sub/a.md"), "# a\n");
  await writeFile(disk("/.agent/skills/s/SKILL.md"), "skill");
  await writeFile(disk("/Secret/s.txt"), "secret");
  ctx.aiPolicy = {
    check: (t) => Promise.resolve({ allowed: !JSON.stringify(t).includes("/Secret") }),
  };
  tools = filesEditTools(ctx, { root, trash: new Trash(root) });
});
afterEach(async () => {
  await ctx.cleanup();
});

describe("도구 목록", () => {
  it("위험도: 쓰기는 write, 삭제는 destructive. 결과는 외부 콘텐츠가 아니다", () => {
    expect(tools.map((t) => [t.name, t.risk])).toEqual([
      ["write_file", "write"],
      ["edit_file", "write"],
      ["create_folder", "write"],
      ["move_file", "write"],
      ["delete_file", "destructive"],
    ]);
    expect(tools.every((t) => t.untrusted !== true && t.preview !== undefined)).toBe(true);
  });

  it("read_file은 edit_file에 쓸 etag를 돌려준다", async () => {
    expect(await readEtag("/Docs/todo.txt")).toBe(etagOf("하나\n둘\n셋\n"));
  });
});

describe("applyEdits", () => {
  it("한 번만 나오는 부분만 바꾼다", () => {
    expect(applyEdits("a b c", [{ find: "b", replace: "B" }])).toBe("a B c");
    expect(() => applyEdits("a a", [{ find: "a", replace: "b" }])).toThrow(/여러 번/);
    expect(() => applyEdits("a", [{ find: "x", replace: "b" }])).toThrow(/찾지 못/);
  });
});

describe("write_file", () => {
  it("새 파일과 없는 상위 폴더를 만든다. 미리보기는 diff, 버전/검색/감사를 남긴다", async () => {
    const pv = await preview("write_file", { path: "/Docs/new/x.md", content: "hello\n" });
    expect(pv.title).toBe("파일 만들기");
    expect(pv.fields).toContainEqual({ label: "새 폴더", value: "/Docs/new" });
    expect(pv.diff).toContain("+hello");
    expect(await exists("/Docs/new/x.md")).toBe(false);

    const res = await run("write_file", { path: "/Docs/new/x.md", content: "hello\n" });
    expect(res).toMatchObject({ path: "/Docs/new/x.md", created: true, etag: etagOf("hello\n") });
    expect(await read("/Docs/new/x.md")).toBe("hello\n");
    expect(ctx.versionCalls).toContainEqual(
      expect.objectContaining({ op: "capture", path: "/Docs/new/x.md", phase: "after" }),
    );
    expect(ctx.searchCalls).toContainEqual({
      op: "changed",
      source: "file",
      ids: ["/Docs/new/x.md"],
    });
    expect(ctx.audits).toContainEqual({ action: "agent.file.create", target: "/Docs/new/x.md" });
  });

  it("이미 있으면 overwrite와 맞는 etag가 있어야 바꾼다", async () => {
    await expect(run("write_file", { path: "/Docs/todo.txt", content: "x" })).rejects.toThrow(
      /이미 있습니다/,
    );
    await expect(
      run("write_file", { path: "/Docs/todo.txt", content: "x", overwrite: true }),
    ).rejects.toThrow(/etag/);
    await expect(
      run("write_file", { path: "/Docs/todo.txt", content: "x", overwrite: true, etag: "nope" }),
    ).rejects.toThrow(/바뀌었습니다/);
    expect(await read("/Docs/todo.txt")).toBe("하나\n둘\n셋\n");

    const etag = await readEtag("/Docs/todo.txt");
    const input = { path: "/Docs/todo.txt", content: "새 내용\n", overwrite: true, etag };
    expect((await preview("write_file", input)).diff).toContain("-하나");
    await run("write_file", input);
    expect(await read("/Docs/todo.txt")).toBe("새 내용\n");
    const caps = ctx.versionCalls.filter((c) => c.op === "capture").map((c) => c.phase);
    expect(caps).toEqual(["before", "after"]);
  });

  it("🔒 직전 스냅샷이 실패하면 쓰지 않는다", async () => {
    ctx.versions.capture = () => Promise.reject(new Error("store down"));
    const etag = await readEtag("/Docs/todo.txt");
    await expect(
      run("write_file", { path: "/Docs/todo.txt", content: "x", overwrite: true, etag }),
    ).rejects.toThrow(/store down/);
    expect(await read("/Docs/todo.txt")).toBe("하나\n둘\n셋\n");
  });

  it("텍스트 형식만, NUL 문자 거부", async () => {
    for (const p of ["/Docs/a.exe", "/Docs/a.docx", "/Docs/a.png"])
      await expect(run("write_file", { path: p, content: "x" })).rejects.toThrow(/텍스트 파일/);
    await expect(run("write_file", { path: "/Docs/a.txt", content: "a\u0000b" })).rejects.toThrow(
      /NUL/,
    );
    await expect(run("write_file", { path: "/Docs/bad.txt.", content: "x" })).rejects.toMatchObject(
      { code: "INVALID" },
    );
  });
});

describe("edit_file", () => {
  it("etag가 맞으면 부분 교체하고 diff를 보여 준다", async () => {
    const etag = await readEtag("/Docs/todo.txt");
    const input = { path: "/Docs/todo.txt", etag, edits: [{ find: "둘", replace: "TWO" }] };
    const pv = await preview("edit_file", input);
    expect(pv.diff).toContain("-둘");
    expect(pv.diff).toContain("+TWO");
    const res = await run("edit_file", input);
    expect(await read("/Docs/todo.txt")).toBe("하나\nTWO\n셋\n");
    expect(res).toMatchObject({ etag: etagOf("하나\nTWO\n셋\n") });
    expect(ctx.audits).toContainEqual({ action: "agent.file.edit", target: "/Docs/todo.txt" });
  });

  it("그사이 바뀌었거나 교체 대상이 모호하면 실패한다", async () => {
    const etag = await readEtag("/Docs/todo.txt");
    await writeFile(disk("/Docs/todo.txt"), "하나\n둘\n셋\n넷\n");
    await expect(
      run("edit_file", { path: "/Docs/todo.txt", etag, edits: [{ find: "둘", replace: "2" }] }),
    ).rejects.toThrow(/바뀌었습니다/);
    await writeFile(disk("/Docs/todo.txt"), "a a");
    await expect(
      run("edit_file", {
        path: "/Docs/todo.txt",
        etag: etagOf("a a"),
        edits: [{ find: "a", replace: "b" }],
      }),
    ).rejects.toThrow(/여러 번/);
  });

  it("UTF-8이 아닌 파일은 고치지 않는다 (다시 쓰면 깨진다)", async () => {
    const euckr = Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]); // "한글" EUC-KR
    await writeFile(disk("/Docs/old.txt"), euckr);
    await expect(
      run("edit_file", {
        path: "/Docs/old.txt",
        etag: etagOf(euckr),
        edits: [{ find: "x", replace: "y" }],
      }),
    ).rejects.toThrow(/UTF-8/);
  });
});

describe("create_folder", () => {
  it("상위 폴더까지 만들고, 이미 있으면 그대로 둔다", async () => {
    expect(await run("create_folder", { path: "/Archive/2026/12" })).toMatchObject({
      created: ["/Archive", "/Archive/2026", "/Archive/2026/12"],
    });
    expect(await readdir(disk("/Archive/2026"))).toEqual(["12"]);
    expect(await run("create_folder", { path: "/Archive/2026" })).toMatchObject({ created: [] });
    await expect(run("create_folder", { path: "/Docs/todo.txt/x" })).rejects.toThrow(/폴더가 아닙/);
  });
});

describe("move_file", () => {
  it("이름 바꾸기, 기존 폴더 안으로 옮기기, 히스토리 이동", async () => {
    expect((await preview("move_file", { from: "/Docs/todo.txt", to: "/Docs/t.txt" })).title).toBe(
      "파일 이름 바꾸기",
    );
    await run("move_file", { from: "/Docs/todo.txt", to: "/Docs/t.txt" });
    expect(await read("/Docs/t.txt")).toBe("하나\n둘\n셋\n");
    expect(ctx.versionCalls).toContainEqual({
      op: "moved",
      from: "/Docs/todo.txt",
      to: "/Docs/t.txt",
    });

    const res = await run("move_file", { from: "/Docs/t.txt", to: "/Docs/sub" });
    expect(res).toMatchObject({ to: "/Docs/sub/t.txt" });
    expect(await exists("/Docs/sub/t.txt")).toBe(true);

    await run("move_file", { from: "/Docs/sub", to: "/Archive/old/sub" });
    expect(await read("/Archive/old/sub/a.md")).toBe("# a\n");
  });

  it("대상이 있거나 자기 안으로 옮기면 실패한다 (덮어쓰지 않는다)", async () => {
    await writeFile(disk("/Docs/sub/todo.txt"), "other");
    await writeFile(disk("/Docs/b.txt"), "b");
    await expect(run("move_file", { from: "/Docs/todo.txt", to: "/Docs/b.txt" })).rejects.toThrow(
      /이미 있는/,
    );
    await expect(run("move_file", { from: "/Docs/todo.txt", to: "/Docs/sub" })).rejects.toThrow(
      /이미 있는/,
    );
    await expect(run("move_file", { from: "/Docs", to: "/Docs/sub/x" })).rejects.toThrow(/자기 안/);
    await expect(run("move_file", { from: "/", to: "/x" })).rejects.toThrow(/루트/);
    expect(await read("/Docs/b.txt")).toBe("b");
  });
});

describe("delete_file", () => {
  it("휴지통으로 옮기고, 겹치는 항목은 한 번만 옮긴다", async () => {
    const input = { paths: ["/Docs/sub/a.md", "/Docs/sub", "/Docs/todo.txt"] };
    const pv = await preview("delete_file", input);
    expect(pv.title).toBe("2개 항목을 휴지통으로");
    expect(pv.fields?.map((f) => f.value)).toEqual([
      "/Docs/sub (폴더, 파일 1개, 4 B)",
      "/Docs/todo.txt (파일, 15 B)",
    ]);
    expect(await run("delete_file", input)).toMatchObject({
      trashed: ["/Docs/sub", "/Docs/todo.txt"],
    });
    expect(await readdir(disk("/Docs"))).toEqual([]);
    const trash = await new Trash(root).list();
    expect(trash.map((t) => t.originalPath).toSorted()).toEqual(["/Docs/sub", "/Docs/todo.txt"]);
  });

  it("루트와 없는 경로는 거부한다", async () => {
    await expect(run("delete_file", { paths: ["/"] })).rejects.toThrow(/루트/);
    await expect(run("delete_file", { paths: ["/nope.txt"] })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

describe("🔒 보호 폴더와 경로 탈출", () => {
  const cases: Array<[string, unknown]> = [
    [
      "write_file",
      {
        path: "/.agent/skills/s/SKILL.md",
        content: "evil",
        overwrite: true,
        etag: etagOf("skill"),
      },
    ],
    ["write_file", { path: "/.AGENT/skills/new/SKILL.md", content: "evil" }],
    [
      "edit_file",
      {
        path: "/.agent/skills/s/SKILL.md",
        etag: etagOf("skill"),
        edits: [{ find: "skill", replace: "x" }],
      },
    ],
    ["create_folder", { path: "/.agent/skills/evil" }],
    ["move_file", { from: "/Docs/todo.txt", to: "/.agent/skills/s/SKILL2.md" }],
    ["move_file", { from: "/.agent/skills/s", to: "/Docs/s" }],
    ["move_file", { from: "/Docs/sub", to: "/.agent" }],
    ["delete_file", { paths: ["/.agent/skills/s"] }],
    ["delete_file", { paths: ["/Docs/todo.txt", "/.agent"] }],
  ];
  it.each(cases)("%s %j → PROTECTED", async (name, raw) => {
    await expect(run(name, raw)).rejects.toMatchObject({ code: "PROTECTED" });
    expect(await read("/.agent/skills/s/SKILL.md")).toBe("skill");
    expect(await exists("/Docs/todo.txt")).toBe(true);
  });

  it.each([
    ["write_file", { path: "/.desk/trash/x.txt", content: "x" }],
    ["delete_file", { paths: ["/.desk"] }],
    ["move_file", { from: "/Docs/todo.txt", to: "/.desk/x.txt" }],
  ])("%s 내부 폴더 → 거부", async (name, raw) => {
    await expect(run(name, raw)).rejects.toMatchObject({
      code: expect.stringMatching(/RESERVED|PROTECTED/),
    });
  });

  it.each([
    ["write_file", { path: "../escape.txt", content: "x" }],
    ["move_file", { from: "/Docs/todo.txt", to: "/Docs/../../escape.txt" }],
    ["delete_file", { paths: ["/Docs/../.."] }],
  ])("%s `..` → INVALID", async (name, raw) => {
    await expect(run(name, raw)).rejects.toMatchObject({ code: "INVALID" });
  });

  it("파일 볼륨 밖을 가리키는 링크로 쓰지 못한다", async () => {
    const outside = await mkdtemp(path.join(tmpdir(), "desk-outside-"));
    try {
      await writeFile(path.join(outside, "victim.txt"), "safe");
      try {
        await symlink(outside, disk("/Docs/out"), "dir");
      } catch {
        return; // Windows에서 링크 권한이 없으면 건너뛴다
      }
      await expect(
        run("write_file", { path: "/Docs/out/new.txt", content: "x" }),
      ).rejects.toMatchObject({ code: "OUTSIDE" });
      await expect(
        run("edit_file", {
          path: "/Docs/out/victim.txt",
          etag: etagOf("safe"),
          edits: [{ find: "safe", replace: "pwned" }],
        }),
      ).rejects.toMatchObject({ code: "OUTSIDE" });
      await expect(
        run("move_file", { from: "/Docs/todo.txt", to: "/Docs/out/todo.txt" }),
      ).rejects.toMatchObject({ code: "OUTSIDE" });
      expect(await readFile(path.join(outside, "victim.txt"), "utf8")).toBe("safe");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("🔒 AI 금지 폴더", () => {
  it("원본이나 대상이 금지 폴더면 aiBlocked를 돌려주고 아무것도 바꾸지 않는다", async () => {
    const blocked = { aiBlocked: true };
    expect(await run("write_file", { path: "/Secret/new.txt", content: "x" })).toMatchObject(
      blocked,
    );
    expect(
      await run("edit_file", {
        path: "/Secret/s.txt",
        etag: etagOf("secret"),
        edits: [{ find: "secret", replace: "x" }],
      }),
    ).toMatchObject(blocked);
    expect(await run("create_folder", { path: "/Secret/x" })).toMatchObject(blocked);
    expect(await run("move_file", { from: "/Secret/s.txt", to: "/Docs/s.txt" })).toMatchObject(
      blocked,
    );
    expect(await run("move_file", { from: "/Docs/todo.txt", to: "/Secret" })).toMatchObject(
      blocked,
    );
    expect(await run("delete_file", { paths: ["/Docs/todo.txt", "/Secret/s.txt"] })).toMatchObject(
      blocked,
    );
    expect(await readdir(disk("/Secret"))).toEqual(["s.txt"]);
    expect(await read("/Secret/s.txt")).toBe("secret");
    expect(await exists("/Docs/todo.txt")).toBe(true);
    expect(ctx.audits).toEqual([]);
  });
});
