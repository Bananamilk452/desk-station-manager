import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createFakeCtx, type FakeCtx } from "@desk/module-files/test-ctx";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { noteIndexSchema, noteSchema } from "../shared/types.ts";
import { createNotesApp } from "./index.ts";
import { Vault, vaultVirtual } from "./vault.ts";

// notes API (T2.24~T2.32)

let ctx: FakeCtx;
let app: ReturnType<typeof createNotesApp>;
let vaultDir: string;

beforeEach(async () => {
  ctx = await createFakeCtx("notes");
  const root = path.join(ctx.paths.data, "files");
  vaultDir = path.join(root, "Notes");
  await mkdir(path.join(vaultDir, "work"), { recursive: true });
  await writeFile(
    path.join(vaultDir, "Inbox.md"),
    "---\ntags: [할일]\n---\n# 받은 메모\n[[회의록]] 참고 #중요\n",
  );
  await writeFile(path.join(vaultDir, "work", "회의록.md"), "# 회의록\n[[Inbox|처음]]\n");
  await writeFile(path.join(root, "outside.md"), "secret");
  app = createNotesApp(ctx, new Vault(root));
});
afterEach(async () => {
  await ctx.cleanup();
});

const call = async (method: string, url: string, body?: unknown) => {
  const res = await app.request(url, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

describe("vaultVirtual", () => {
  it("볼트 밖으로 나가는 상대 경로를 거부한다", () => {
    expect(vaultVirtual("/Notes", "a/b.md")).toBe("/Notes/a/b.md");
    expect(vaultVirtual("/", "a.md")).toBe("/a.md");
    // 절대 경로는 파일 볼륨 기준 (파일 관리자에서 볼트 밖 .md 열기)
    expect(vaultVirtual("/Notes", "/Docs/readme.md")).toBe("/Docs/readme.md");
    expect(vaultVirtual("/Notes", "")).toBe("/Notes");
    expect(() => vaultVirtual("/Notes", "../outside.md")).toThrow(/상위/);
    expect(() => vaultVirtual("/Notes", "a/../../outside.md")).toThrow(/상위/);
  });
});

describe("메모 읽기/쓰기 (T2.24, T2.29)", () => {
  it("읽기 → etag로 저장 → 오래된 etag는 409", async () => {
    const r = await call("GET", `/note?path=${encodeURIComponent("work/회의록.md")}`);
    const note = noteSchema.parse(r.body);
    expect(note.content).toContain("# 회의록");
    const saved = await call("PUT", "/note", {
      path: note.path,
      content: "# 바뀜\n",
      baseEtag: note.etag,
    });
    expect(saved.status).toBe(200);
    expect(await readFile(path.join(vaultDir, "work", "회의록.md"), "utf8")).toBe("# 바뀜\n");
    // 같은 etag로 다시 저장하면 충돌 (다른 곳에서 이미 바뀜)
    const stale = await call("PUT", "/note", {
      path: note.path,
      content: "x",
      baseEtag: note.etag,
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ error: { code: "CONFLICT" } });
  });

  it("외부(SMB) 수정 뒤 저장하면 충돌로 알린다", async () => {
    const note = noteSchema.parse((await call("GET", "/note?path=Inbox.md")).body);
    await writeFile(path.join(vaultDir, "Inbox.md"), "SMB에서 고침");
    expect(
      (
        await call("PUT", "/note", {
          path: "Inbox.md",
          content: "웹에서 고침",
          baseEtag: note.etag,
        })
      ).status,
    ).toBe(409);
    expect(await readFile(path.join(vaultDir, "Inbox.md"), "utf8")).toBe("SMB에서 고침");
  });

  it("새 메모: baseEtag=null, 이미 있으면 409, 하위 폴더 자동 생성", async () => {
    expect(
      (await call("PUT", "/note", { path: "new/deep/새 메모.md", content: "x", baseEtag: null }))
        .status,
    ).toBe(200);
    expect(await readFile(path.join(vaultDir, "new", "deep", "새 메모.md"), "utf8")).toBe("x");
    expect(
      (await call("PUT", "/note", { path: "Inbox.md", content: "x", baseEtag: null })).status,
    ).toBe(409);
  });

  it("파일 볼륨 절대 경로로 볼트 밖 .md도 연다 (내부 폴더는 거부)", async () => {
    const r = noteSchema.parse((await call("GET", "/note?path=/outside.md")).body);
    expect(r.content).toBe("secret");
    expect((await call("GET", "/note?path=/.desk/x.md")).status).toBe(403);
  });

  it("상대 경로 탈출, md 아닌 파일, 잘못된 이름은 거부", async () => {
    expect((await call("GET", "/note?path=../outside.md")).status).toBe(400);
    expect(
      (await call("GET", `/note?path=${encodeURIComponent("work/../../outside.md")}`)).status,
    ).toBe(400);
    expect(
      (await call("PUT", "/note", { path: "../outside.md", content: "x", baseEtag: null })).status,
    ).toBe(400);
    expect(
      (await call("PUT", "/note", { path: "a.txt", content: "x", baseEtag: null })).status,
    ).toBe(400);
    expect(
      (await call("PUT", "/note", { path: "bad:name.md", content: "x", baseEtag: null })).status,
    ).toBe(400);
    expect(await readFile(path.join(ctx.paths.data, "files", "outside.md"), "utf8")).toBe("secret");
  });
});

describe("색인 (T2.25, T2.31, T2.32)", () => {
  it("노트 제목/태그/링크와 폴더를 돌려준다", async () => {
    const idx = noteIndexSchema.parse((await call("GET", "/index")).body);
    expect(idx.vault).toBe("/Notes");
    expect(idx.folders).toEqual(["work"]);
    const inbox = idx.notes.find((n) => n.path === "Inbox.md");
    expect(inbox).toMatchObject({ title: "받은 메모", tags: ["중요", "할일"], links: ["회의록"] });
    expect(idx.notes.find((n) => n.path === "work/회의록.md")?.links).toEqual(["Inbox"]);
  });
});

describe("이미지 붙여넣기 (T2.28)", () => {
  it("첨부 폴더에 겹치지 않는 이름으로 저장하고 임베드 마크다운을 돌려준다", async () => {
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    const post = (name?: string) =>
      app.request(`/attachments${name === undefined ? "" : `?name=${encodeURIComponent(name)}`}`, {
        method: "POST",
        headers: { "content-type": "image/png" },
        body: png,
      });
    const a = (await (await post("shot.png")).json()) as { path: string; markdown: string };
    expect(a).toEqual({ path: "attachments/shot.png", markdown: "![[shot.png]]" });
    const b = (await (await post("shot.png")).json()) as { path: string };
    expect(b.path).toBe("attachments/shot 2.png");
    expect((await readdir(path.join(vaultDir, "attachments"))).toSorted()).toEqual([
      "shot 2.png",
      "shot.png",
    ]);
    expect((await post("../evil.png")).status).toBe(400);
    const text = await app.request("/attachments", {
      method: "POST",
      headers: { "content-type": "text/html" },
      body: "<b>",
    });
    expect(text.status).toBe(400);
  });
});
