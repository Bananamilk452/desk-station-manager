import { mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REAUTH_HEADER } from "@desk/module-sdk/server";
import { listResponseSchema, taskSchema, trashItemSchema, type TaskInfo } from "../shared/types.ts";
import { createFilesApp } from "./routes.ts";
import { createFilesServices } from "./index.ts";
import { createFakeCtx, type FakeCtx } from "./test-ctx.ts";
import { buildZip } from "./test-zip.ts";

// files API 통합 테스트 (T2.2~T2.8, T2.10, T2.12, T2.35): 실제 임시 디렉터리에 대고 Hono 앱을 호출한다.

let ctx: FakeCtx;
let root: string;
let app: ReturnType<typeof createFilesApp>;

beforeEach(async () => {
  ctx = await createFakeCtx();
  const svc = createFilesServices(ctx);
  root = svc.root;
  app = createFilesApp(ctx, svc);
  await mkdir(path.join(root, "Docs", "sub"), { recursive: true });
  await writeFile(path.join(root, "Docs", "a.txt"), "hello world");
  await writeFile(path.join(root, ".hidden"), "h");
});

afterEach(async () => {
  await ctx.cleanup();
});

const json = async (
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
) => {
  const res = await app.request(url, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return {
    status: res.status,
    body: (text === "" ? null : JSON.parse(text)) as Record<string, unknown>,
  };
};

async function waitTask(task: unknown): Promise<TaskInfo> {
  const t = taskSchema.parse(task);
  for (let i = 0; i < 200; i++) {
    const res = await json("GET", "/tasks");
    const items = taskSchema.array().parse(res.body["items"]);
    const cur = items.find((x) => x.id === t.id);
    if (cur !== undefined && cur.state !== "running") return cur;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("task timeout");
}

describe("목록/메타", () => {
  it("폴더 목록: 폴더 먼저, 숨김 파일과 내부 폴더 제외", async () => {
    await mkdir(path.join(root, ".desk"), { recursive: true });
    const res = await json("GET", "/list?path=/");
    expect(res.status).toBe(200);
    const list = listResponseSchema.parse(res.body);
    expect(list.entries.map((e) => e.name)).toEqual(["Docs"]);
    const hidden = listResponseSchema.parse((await json("GET", "/list?path=/&hidden=1")).body);
    expect(hidden.entries.map((e) => e.name).toSorted()).toEqual([".hidden", "Docs"]);
  });

  it("경로 탈출과 내부 폴더는 API에서도 막힌다", async () => {
    for (const p of ["/../", "..", "/Docs/../../x", "/.desk", "/.DESK/trash", "/a\\..\\b"]) {
      const res = await json("GET", `/list?path=${encodeURIComponent(p)}`);
      expect([400, 403]).toContain(res.status);
      expect(res.body).toMatchObject({ error: { code: expect.any(String) } });
    }
    expect((await json("GET", "/list?path=/nope")).status).toBe(404);
    expect((await json("GET", "/raw?path=/Docs/../../../etc/passwd")).status).toBe(400);
  });

  it("루트 밖 링크는 목록에 broken으로 보이고 열 수 없다", async () => {
    const outside = path.join(ctx.base, "outside");
    await mkdir(outside);
    await writeFile(path.join(outside, "secret.txt"), "s");
    await symlink(outside, path.join(root, "escape"), "junction");
    const list = listResponseSchema.parse((await json("GET", "/list?path=/")).body);
    expect(list.entries.find((e) => e.name === "escape")?.broken).toBe(true);
    expect((await json("GET", "/list?path=/escape")).status).toBe(403);
    expect((await json("GET", "/raw?path=/escape/secret.txt")).status).toBe(403);
  });

  it("stat + 폴더 크기, 이름 검색", async () => {
    const st = await json("GET", "/stat?path=/Docs&measure=1");
    expect(st.body).toMatchObject({ type: "dir", contents: { files: 1, dirs: 1, bytes: 11 } });
    const found = await json("GET", "/search?path=/&q=A.TX");
    expect((found.body["entries"] as Array<{ path: string }>).map((e) => e.path)).toEqual([
      "/Docs/a.txt",
    ]);
  });
});

describe("다운로드", () => {
  it("전체, Range, 304, 416", async () => {
    const full = await app.request("/raw?path=/Docs/a.txt");
    expect(full.status).toBe(200);
    expect(full.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(full.headers.get("content-security-policy")).toMatch(/^sandbox/);
    expect(await full.text()).toBe("hello world");
    const part = await app.request("/raw?path=/Docs/a.txt", { headers: { range: "bytes=6-" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 6-10/11");
    expect(await part.text()).toBe("world");
    const etag = full.headers.get("etag") ?? "";
    expect(
      (await app.request("/raw?path=/Docs/a.txt", { headers: { "if-none-match": etag } })).status,
    ).toBe(304);
    expect(
      (await app.request("/raw?path=/Docs/a.txt", { headers: { range: "bytes=50-" } })).status,
    ).toBe(416);
    const dl = await app.request("/raw?path=/Docs/a.txt&download=1");
    expect(dl.headers.get("content-disposition")).toMatch(/^attachment/);
  });

  it("업로드된 HTML은 실행되지 않는 형식으로 보낸다", async () => {
    await writeFile(path.join(root, "x.html"), "<script>alert(1)</script>");
    const res = await app.request("/raw?path=/x.html");
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
  });

  it("폴더 ZIP 다운로드", async () => {
    const res = await app.request("/zip?path=/Docs");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("Docs.zip");
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.subarray(0, 2).toString()).toBe("PK");
  });
});

describe("폴더 생성/이름 변경", () => {
  it("mkdir, 중복 409, 잘못된 이름 400", async () => {
    expect((await json("POST", "/mkdir", { dir: "/", name: "새 폴더" })).status).toBe(200);
    expect((await json("POST", "/mkdir", { dir: "/", name: "새 폴더" })).status).toBe(409);
    for (const name of ["..", "a/b", "a\\b", "x:y", ""]) {
      expect((await json("POST", "/mkdir", { dir: "/", name })).status).toBe(400);
    }
    expect((await json("POST", "/mkdir", { dir: "/", name: ".desk" })).status).toBe(403);
    expect((await json("POST", "/mkdir", { dir: "/a/b", name: "c", parents: true })).status).toBe(
      200,
    );
  });

  it("rename: 충돌 409, 성공 시 이동", async () => {
    await writeFile(path.join(root, "Docs", "b.txt"), "b");
    expect((await json("POST", "/rename", { path: "/Docs/a.txt", name: "b.txt" })).status).toBe(
      409,
    );
    const ok = await json("POST", "/rename", { path: "/Docs/a.txt", name: "c.txt" });
    expect(ok.status).toBe(200);
    expect(await readFile(path.join(root, "Docs", "c.txt"), "utf8")).toBe("hello world");
    expect(ctx.audits.some((a) => a.action === "rename")).toBe(true);
  });
});

describe("복사/이동 (백그라운드 작업)", () => {
  it("copy: 충돌 확인 → rename 정책으로 복사", async () => {
    await mkdir(path.join(root, "Dest"));
    await writeFile(path.join(root, "Dest", "a.txt"), "old");
    const conflicts = await json("POST", "/conflicts", { sources: ["/Docs/a.txt"], dest: "/Dest" });
    expect(conflicts.body).toEqual({ conflicts: ["a.txt"] });
    const res = await json("POST", "/copy", {
      sources: ["/Docs/a.txt", "/Docs/sub"],
      dest: "/Dest",
      conflict: "rename",
    });
    const task = await waitTask(res.body["task"]);
    expect(task.state).toBe("done");
    expect((await readdir(path.join(root, "Dest"))).toSorted()).toEqual([
      "a (2).txt",
      "a.txt",
      "sub",
    ]);
    expect(ctx.events.some((e) => e.type === "task")).toBe(true);
    expect(ctx.events.some((e) => e.type === "changed")).toBe(true);
  });

  it("copy: skip / overwrite", async () => {
    await mkdir(path.join(root, "Dest"));
    await writeFile(path.join(root, "Dest", "a.txt"), "old");
    await waitTask(
      (await json("POST", "/copy", { sources: ["/Docs/a.txt"], dest: "/Dest", conflict: "skip" }))
        .body["task"],
    );
    expect(await readFile(path.join(root, "Dest", "a.txt"), "utf8")).toBe("old");
    const t = await waitTask(
      (
        await json("POST", "/copy", {
          sources: ["/Docs/a.txt"],
          dest: "/Dest",
          conflict: "overwrite",
        })
      ).body["task"],
    );
    expect(t.state).toBe("done");
    expect(await readFile(path.join(root, "Dest", "a.txt"), "utf8")).toBe("hello world");
  });

  it("move, 자기 안으로 이동 거부", async () => {
    expect((await json("POST", "/move", { sources: ["/Docs"], dest: "/Docs/sub" })).status).toBe(
      400,
    );
    const t = await waitTask(
      (await json("POST", "/move", { sources: ["/Docs/a.txt"], dest: "/Docs/sub" })).body["task"],
    );
    expect(t.state).toBe("done");
    expect(await readdir(path.join(root, "Docs", "sub"))).toEqual(["a.txt"]);
  });

  it("move overwrite는 폴더를 합친다", async () => {
    await mkdir(path.join(root, "B", "Docs"), { recursive: true });
    await writeFile(path.join(root, "B", "Docs", "keep.txt"), "k");
    await writeFile(path.join(root, "B", "Docs", "a.txt"), "old");
    const t = await waitTask(
      (await json("POST", "/move", { sources: ["/Docs"], dest: "/B", conflict: "overwrite" })).body[
        "task"
      ],
    );
    expect(t.state).toBe("done");
    expect((await readdir(path.join(root, "B", "Docs"))).toSorted()).toEqual([
      "a.txt",
      "keep.txt",
      "sub",
    ]);
    expect(await readFile(path.join(root, "B", "Docs", "a.txt"), "utf8")).toBe("hello world");
  });
});

describe("휴지통", () => {
  it("삭제 → 휴지통 목록 → 복원 → 다시 삭제 → 비우기", async () => {
    const del = await waitTask(
      (await json("POST", "/delete", { paths: ["/Docs/a.txt"] })).body["task"],
    );
    expect(del.state).toBe("done");
    expect(await readdir(path.join(root, "Docs"))).toEqual(["sub"]);
    const items = trashItemSchema.array().parse((await json("GET", "/trash")).body["items"]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ name: "a.txt", originalPath: "/Docs/a.txt", size: 11 });
    // 휴지통 폴더는 일반 API로 보이지 않는다
    expect((await json("GET", "/list?path=/.desk/trash")).status).toBe(403);

    await writeFile(path.join(root, "Docs", "a.txt"), "new one");
    await waitTask(
      (await json("POST", "/trash/restore", { ids: [items[0]?.id], conflict: "rename" })).body[
        "task"
      ],
    );
    expect((await readdir(path.join(root, "Docs"))).toSorted()).toEqual([
      "a (2).txt",
      "a.txt",
      "sub",
    ]);

    await waitTask(
      (await json("POST", "/delete", { paths: ["/Docs/sub", "/Docs/a.txt"] })).body["task"],
    );
    expect(trashItemSchema.array().parse((await json("GET", "/trash")).body["items"])).toHaveLength(
      2,
    );
    await waitTask((await json("POST", "/trash/empty")).body["task"]);
    expect((await json("GET", "/trash")).body["items"]).toEqual([]);
  });

  it("루트는 삭제할 수 없다", async () => {
    expect((await json("POST", "/delete", { paths: ["/"] })).status).toBe(400);
  });
});

describe("업로드 (청크)", () => {
  it("두 청크로 올리고 충돌 시 이름을 바꾼다", async () => {
    const created = await json("POST", "/uploads", {
      dir: "/Docs",
      name: "a.txt",
      size: 10,
      conflict: "rename",
    });
    expect(created.status).toBe(200);
    const id = String(created.body["id"]);
    const put = (offset: number, data: string) =>
      app.request(`/uploads/${id}?offset=${offset}`, { method: "PUT", body: data });
    expect((await put(0, "01234")).status).toBe(200);
    // 잘못된 offset은 409
    expect((await put(0, "xxxxx")).status).toBe(409);
    expect((await put(5, "56789")).status).toBe(200);
    const done = await json("POST", `/uploads/${id}/complete`);
    expect(done.body).toEqual({ path: "/Docs/a (2).txt" });
    expect(await readFile(path.join(root, "Docs", "a (2).txt"), "utf8")).toBe("0123456789");
  });

  it("선언 크기를 넘으면 거부, 취소하면 세션이 사라진다", async () => {
    const created = await json("POST", "/uploads", { dir: "/", name: "big.bin", size: 3 });
    const id = String(created.body["id"]);
    expect(
      (await app.request(`/uploads/${id}?offset=0`, { method: "PUT", body: "too long" })).status,
    ).toBe(400);
    expect((await json("DELETE", `/uploads/${id}`)).status).toBe(200);
    expect((await json("GET", `/uploads/${id}`)).status).toBe(404);
  });

  it("업로드 이름도 검증한다", async () => {
    expect((await json("POST", "/uploads", { dir: "/", name: "../x", size: 1 })).status).toBe(400);
    expect((await json("POST", "/uploads", { dir: "/../", name: "x", size: 1 })).status).toBe(400);
  });
});

describe("압축", () => {
  it("compress 후 extract(folder)", async () => {
    const t = await waitTask((await json("POST", "/compress", { paths: ["/Docs"] })).body["task"]);
    expect(t.state).toBe("done");
    const ex = await waitTask((await json("POST", "/extract", { path: "/Docs.zip" })).body["task"]);
    expect(ex.state).toBe("done");
    expect(await readFile(path.join(root, "Docs (2)", "Docs", "a.txt"), "utf8")).toBe(
      "hello world",
    );
  });

  it("악성 ZIP을 풀어도 볼륨 밖에 쓰지 않는다", async () => {
    await writeFile(
      path.join(root, "evil.zip"),
      buildZip([
        { name: "../../pwned.txt", data: "x" },
        { name: "ok.txt", data: "o" },
      ]),
    );
    const ex = await waitTask(
      (await json("POST", "/extract", { path: "/evil.zip", mode: "here" })).body["task"],
    );
    expect(ex.state).toBe("done");
    expect(ex.skipped).toBe(1);
    expect(await readdir(ctx.base)).not.toContain("pwned.txt");
    expect(await readdir(path.join(ctx.base, "data"))).not.toContain("pwned.txt");
  });
});

describe("즐겨찾기", () => {
  it("정규화해서 저장하고 존재 여부를 알려 준다", async () => {
    const put = await json("PUT", "/favorites", { paths: ["/Docs/", "/Docs", "/gone"] });
    expect(put.body).toEqual({ paths: ["/Docs", "/gone"] });
    const get = await json("GET", "/favorites");
    expect(get.body["items"]).toEqual([
      { path: "/Docs", name: "Docs", exists: true },
      { path: "/gone", name: "gone", exists: false },
    ]);
    expect((await json("PUT", "/favorites", { paths: ["/../x"] })).status).toBe(400);
  });
});

describe("SMB 자격증명", () => {
  it("변경은 재인증이 필요하고 비밀번호는 응답/감사 로그에 남지 않는다", async () => {
    const body = { username: "desk", password: "smb-password-123" };
    const denied = await json("PUT", "/smb", body);
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ error: { code: "REAUTH_REQUIRED" } });
    const ok = await json("PUT", "/smb", body, { [REAUTH_HEADER]: "1" });
    expect(ok.status).toBe(200);
    const st = await json("GET", "/smb");
    expect(st.body).toMatchObject({
      configured: true,
      username: "desk",
      share: "files",
      port: 445,
    });
    expect(JSON.stringify(st.body)).not.toContain("smb-password");
    expect(JSON.stringify(ctx.audits)).not.toContain("smb-password");
    expect(
      (
        await json(
          "PUT",
          "/smb",
          { username: "Bad Name", password: "x".repeat(12) },
          { [REAUTH_HEADER]: "1" },
        )
      ).status,
    ).toBe(400);
    expect(
      (await json("PUT", "/smb", { username: "desk", password: "short" }, { [REAUTH_HEADER]: "1" }))
        .status,
    ).toBe(400);
    expect((await json("DELETE", "/smb")).status).toBe(403);
    expect((await json("DELETE", "/smb", undefined, { [REAUTH_HEADER]: "1" })).status).toBe(200);
  });
});
