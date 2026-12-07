import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { eq, schema, sql } from "@desk/db";
import { TEST_DATABASE_URL } from "@desk/db/testing";
import { serverModule as filesModule } from "@desk/module-files/server";
import { resolveSafePath } from "@desk/module-files/safe-path";
import { serverModule as notesModule } from "@desk/module-notes/server";
import type { FileVersion, VersionList } from "@desk/shared";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAuditService } from "../core/audit.ts";
import { createVersionService } from "../versions/service.ts";
import { completeSetup, createHarness, type Client, type Harness } from "../test/harness.ts";

// 11단계 통합 테스트: 버전 히스토리 (T11.2~T11.12) 🔒 T11.3, T11.5

describe.skipIf(TEST_DATABASE_URL === undefined)("version history", () => {
  let h: Harness;
  let client: Client;
  let files: string;

  const list = async (p: string) =>
    (await client.json<VersionList>("GET", `/api/versions?path=${encodeURIComponent(p)}`)).body;
  const text = async (id: string) =>
    (await client.json<{ text: string }>("GET", `/api/versions/${id}/text`)).body.text;
  const saveNote = async (rel: string, content: string, baseEtag: string | null) => {
    const r = await client.json<{ etag: string }>("PUT", "/api/modules/notes/note", {
      path: rel,
      content,
      baseEtag,
    });
    if (r.status !== 200) throw new Error(`save failed ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.etag;
  };
  const tool = (name: string) => {
    const t = h.core.modules.agentTools().find((x) => x.name === name);
    if (t === undefined) throw new Error(`no tool ${name}`);
    return t;
  };
  const signal = new AbortController().signal;

  beforeEach(async () => {
    h = await createHarness({ modules: [filesModule, notesModule] });
    ({ client } = await completeSetup(h));
    files = path.join(h.core.config.dataDir, "files");
    mkdirSync(path.join(files, "Notes"), { recursive: true });
  });
  afterEach(async () => {
    h.core.versions.stop();
    await h.close();
  });

  it("note web saves create versions; saves within the bundle window update the same version", async () => {
    const e1 = await saveNote("일지.md", "# 첫 줄\n", null);
    const e2 = await saveNote("일지.md", "# 첫 줄\n둘째 줄\n", e1);
    let l = await list("/Notes/일지.md");
    expect(l.items).toHaveLength(1);
    expect(l.items[0]).toMatchObject({ source: "web", phase: "after" });
    expect(await text(l.items[0]?.id ?? "")).toBe("# 첫 줄\n둘째 줄\n");
    expect(l.current).toMatchObject({ exists: true, etag: e2 });
    expect(l.tracked.ok).toBe(true);
    // 묶음 간격을 0으로 하면 저장마다 새 버전
    await client.json("PUT", "/api/settings/versions", { values: { noteBundleMinutes: 0 } });
    await saveNote("일지.md", "# 셋째\n", e2);
    l = await list("/Notes/일지.md");
    expect(l.items).toHaveLength(2);
    expect(await text(l.items[0]?.id ?? "")).toBe("# 셋째\n");
  });

  it("external (SMB) changes are captured after a debounce and can be restored with an etag check", async () => {
    const p = path.join(files, "Notes", "smb.md");
    writeFileSync(p, "v1");
    h.core.versions.changed([{ path: "/Notes/smb.md", event: "add" }]);
    await h.core.versions.flush();
    writeFileSync(p, "v2 from SMB");
    h.core.versions.changed([{ path: "/Notes/smb.md", event: "change" }]);
    await h.core.versions.flush();
    const l = await list("/Notes/smb.md");
    expect(l.items.map((i) => i.source)).toEqual(["external", "external"]);
    const v1 = l.items[1] as FileVersion;
    // 오래된 etag로는 복원하지 않는다
    const stale = await client.json("POST", `/api/versions/${v1.id}/restore`, { etag: "deadbeef" });
    expect(stale.status).toBe(409);
    const ok = await client.json<{ path: string; etag: string }>(
      "POST",
      `/api/versions/${v1.id}/restore`,
      { etag: l.current.etag },
    );
    expect(ok.status).toBe(200);
    expect(readFileSync(p, "utf8")).toBe("v1");
    const after = await list("/Notes/smb.md");
    // 복원도 새 버전으로 남는다 (복원 전 내용은 이미 마지막 버전과 같아 따로 남지 않는다)
    expect(after.items[0]).toMatchObject({ source: "restore", phase: "after" });
    expect(after.current.etag).toBe(ok.body.etag);
    // 사본으로 복원
    const copy = await client.json<{ path: string }>(
      "POST",
      `/api/versions/${after.items[1]?.id}/restore`,
      {
        etag: null,
        asCopy: true,
      },
    );
    expect(copy.body.path).toMatch(/^\/Notes\/smb \(복원 .+\)\.md$/);
    expect(readFileSync(path.join(files, copy.body.path), "utf8")).toBe("v2 from SMB");
  });

  it("🔒 agent update_note snapshots the content right before writing, and refuses to write if that fails", async () => {
    const p = path.join(files, "Notes", "plan.md");
    writeFileSync(p, "사람이 쓴 원본");
    const read = await tool("read_note").execute({ path: "plan.md" }, { signal });
    const etag = (read as { etag: string }).etag;
    await tool("update_note").execute(
      { path: "plan.md", etag, content: "에이전트가 바꿈" },
      { signal },
    );
    const l = await list("/Notes/plan.md");
    expect(l.items.map((i) => `${i.source}/${i.phase}`)).toEqual(["agent/after", "agent/before"]);
    expect(await text(l.items[1]?.id ?? "")).toBe("사람이 쓴 원본");

    // 버전 저장소에 쓸 수 없으면 (tmp 자리에 파일) 쓰기 전 스냅샷이 실패하고 메모는 그대로다
    writeFileSync(p, "SMB에서 다시 고침");
    const vdir = path.join(h.core.config.dataDir, "versions");
    rmSync(path.join(vdir, "tmp"), { recursive: true, force: true });
    writeFileSync(path.join(vdir, "tmp"), "not a dir");
    const read2 = (await tool("read_note").execute({ path: "plan.md" }, { signal })) as {
      etag: string;
    };
    await expect(
      tool("update_note").execute({ path: "plan.md", etag: read2.etag, content: "x" }, { signal }),
    ).rejects.toThrow(/ENOTDIR|EEXIST|ENOENT|not a directory/i);
    expect(readFileSync(p, "utf8")).toBe("SMB에서 다시 고침");
  });

  it("gateway rename/move carries history; deleted files keep their versions and can be restored", async () => {
    mkdirSync(path.join(files, "Docs"), { recursive: true });
    writeFileSync(path.join(files, "Docs", "a.txt"), "hello");
    await h.core.versions.capture("/Docs/a.txt", { source: "web", phase: "after" });
    const r = await client.json("POST", "/api/modules/files/rename", {
      path: "/Docs",
      name: "Papers",
    });
    expect(r.status).toBe(200);
    expect((await list("/Docs/a.txt")).items).toHaveLength(0);
    const moved = await list("/Papers/a.txt");
    expect(moved.items).toHaveLength(1);

    // SMB 삭제: 감지 이벤트 → 삭제된 파일의 버전
    rmSync(path.join(files, "Papers", "a.txt"));
    h.core.versions.changed([{ path: "/Papers/a.txt", event: "unlink" }]);
    await h.core.versions.flush();
    const del = await client.json<{ items: Array<{ path: string; latestId: string }> }>(
      "GET",
      "/api/versions/deleted",
    );
    expect(del.body.items.map((d) => d.path)).toEqual(["/Papers/a.txt"]);
    const back = await client.json("POST", `/api/versions/${del.body.items[0]?.latestId}/restore`, {
      etag: null,
    });
    expect(back.status).toBe(200);
    expect(readFileSync(path.join(files, "Papers", "a.txt"), "utf8")).toBe("hello");
    expect(
      (await client.json<{ items: unknown[] }>("GET", "/api/versions/deleted")).body.items,
    ).toEqual([]);
  });

  it("upload overwrite keeps the replaced content", async () => {
    mkdirSync(path.join(files, "In"), { recursive: true });
    writeFileSync(path.join(files, "In", "x.txt"), "old upload");
    const up = await client.json<{ id: string }>("POST", "/api/modules/files/uploads", {
      dir: "/In",
      name: "x.txt",
      size: 3,
      conflict: "overwrite",
    });
    const res = await h.app.request(
      `http://localhost:8080/api/modules/files/uploads/${up.body.id}?offset=0`,
      {
        method: "PUT",
        headers: {
          host: "localhost:8080",
          origin: "http://localhost:8080",
          cookie: [...client.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
          "content-type": "application/octet-stream",
        },
        body: "new",
      },
    );
    expect(res.status).toBe(200);
    await client.json("POST", `/api/modules/files/uploads/${up.body.id}/complete`);
    const l = await list("/In/x.txt");
    expect(l.items.map((i) => `${i.source}/${i.phase}`)).toEqual(["upload/after", "upload/before"]);
    expect(await text(l.items[1]?.id ?? "")).toBe("old upload");
  });

  it("baseline, folder off, exclusions and size limits decide what is tracked", async () => {
    writeFileSync(path.join(files, "Notes", "old.md"), "기존 메모");
    await h.core.versions.baseline();
    expect((await list("/Notes/old.md")).items[0]).toMatchObject({ source: "baseline" });
    mkdirSync(path.join(files, "Scratch"), { recursive: true });
    writeFileSync(path.join(files, "Scratch", "t.txt"), "t");
    const off = await client.json("PUT", "/api/versions/folder", {
      path: "/Scratch",
      disabled: true,
    });
    expect(off.status).toBe(200);
    const res = await h.core.versions.capture("/Scratch/t.txt", { source: "web", phase: "after" });
    expect(res).toMatchObject({ captured: false });
    expect((await list("/Scratch/t.txt")).tracked).toMatchObject({ ok: false });
    writeFileSync(path.join(files, "clip.mp4"), "video");
    expect(
      (await h.core.versions.capture("/clip.mp4", { source: "web", phase: "after" })).captured,
    ).toBe(false);
  });

  it("prune drops old versions by policy and garbage-collects unreferenced blobs", async () => {
    // 기동 때 만든 기준 버전 (노트 볼트의 시작하기.md)
    const base = (await h.core.versions.usage()).versions;
    const p = path.join(files, "Notes", "p.md");
    for (const v of ["a", "b", "c"]) {
      writeFileSync(p, v);
      await h.core.versions.capture("/Notes/p.md", { source: "external", phase: "after" });
    }
    // 앞의 두 개를 2년 전으로 옮긴다
    const rows = await h.core.db
      .select()
      .from(schema.fileVersions)
      .where(eq(schema.fileVersions.path, "/Notes/p.md"));
    const oldIds = rows
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .slice(0, 2)
      .map((r) => r.id);
    await h.core.db
      .update(schema.fileVersions)
      .set({ createdAt: sql`now() - interval '800 days'` })
      .where(
        sql`${schema.fileVersions.id} in (${sql.join(
          oldIds.map((i) => sql`${i}`),
          sql`, `,
        )})`,
      );
    // GC는 1시간 지난 디스크 파일만 지우므로 DB에서 지운 blob 행만 확인한다
    const r = await client.json<{ removed: number; blobs: number }>("POST", "/api/versions/prune");
    expect(r.body.removed).toBe(2);
    expect(r.body.blobs).toBeGreaterThanOrEqual(2);
    expect((await list("/Notes/p.md")).items).toHaveLength(1);
    const usage = await client.json<{
      versions: number;
      blobs: number;
      lastPrunedAt: string | null;
    }>("GET", "/api/versions/usage");
    expect(usage.body).toMatchObject({ versions: base + 1, blobs: base + 1 });
    expect(usage.body.lastPrunedAt).not.toBeNull();
    const overview = await client.json<{ versions: { versions: number } | null }>(
      "GET",
      "/api/monitor/overview",
    );
    expect(overview.body.versions?.versions).toBe(base + 1);
  });

  it("🔒 purging the store requires a recent re-authentication", async () => {
    writeFileSync(path.join(files, "Notes", "z.md"), "z");
    await h.core.versions.capture("/Notes/z.md", { source: "web", phase: "after" });
    await h.core.db.update(schema.sessions).set({ reauthAt: null });
    expect((await client.json("DELETE", "/api/versions")).status).toBe(403);
    await h.core.db.update(schema.sessions).set({ reauthAt: new Date() });
    const r = await client.json<{ versions: number }>("DELETE", "/api/versions");
    expect(r.body.versions).toBeGreaterThanOrEqual(1);
    expect((await h.core.versions.usage()).versions).toBe(0);
    const blobs = path.join(h.core.config.dataDir, "versions", "blobs");
    expect(readdirSync(blobs)).toEqual([]);
  });

  it("🔒 T11.3: the version store is unreachable through path validation, files API and agent tools", async () => {
    const vdir = path.join(h.core.config.dataDir, "versions");
    writeFileSync(path.join(files, "Notes", "s.md"), "secret");
    await h.core.versions.capture("/Notes/s.md", { source: "web", phase: "after" });
    expect(existsSync(path.join(vdir, "blobs"))).toBe(true);
    // 파일 볼륨 밖이라 경로 검증으로 닿지 않는다
    await expect(resolveSafePath(files, "/../versions")).rejects.toThrow(/상위 디렉터리/);
    for (const p of ["/../versions/blobs", "/..%2fversions", "../versions"]) {
      const res = await client.json("GET", `/api/modules/files/list?path=${encodeURIComponent(p)}`);
      expect(res.status).not.toBe(200);
    }
    // 에이전트 도구 중 버전 저장소를 읽거나 쓰는 것은 없다
    expect(h.core.modules.agentTools().some((t) => /version/i.test(t.name))).toBe(false);
    // 파일 볼륨 안에 버전 저장소를 두면 시작을 거부한다
    expect(() =>
      createVersionService({
        db: h.core.db,
        logger: pino({ level: "silent" }),
        audit: createAuditService(h.core.db, pino({ level: "silent" })),
        filesRoot: files,
        versionsDir: path.join(files, ".versions"),
        getSettings: () => Promise.resolve({}),
        saveSettings: () => Promise.resolve(),
        notesVault: () => Promise.resolve(null),
      }),
    ).toThrow(/파일 볼륨 밖/);
  });
});
