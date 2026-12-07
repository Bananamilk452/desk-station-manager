import { describe, expect, it } from "vitest";
import { repoSchema } from "./contract.ts";
import { buildRepo, escapeGlob, normalizeVolumePath, resolveInside } from "./repo.ts";
import { scrub } from "./run.ts";

// 저장소 설정 → restic 호출 (T14.3) 🔒: 자격증명은 저장소 주소/옵션(명령줄)에 들어가지 않는다

const roots = {
  localRoot: "/backup-local",
  stagingRoot: "/staging",
  knownHostsFile: "/cache/known_hosts",
};

describe("buildRepo", () => {
  it("S3: 키는 환경변수로만, 주소에는 엔드포인트/버킷/접두사", () => {
    const spec = repoSchema.parse({
      kind: "s3",
      endpoint: "https://s3.us-west-004.backblazeb2.com/",
      bucket: "desk-bk",
      prefix: "/home/",
      region: "us-west-004",
      pathStyle: false,
      accessKeyId: "AKIA_TEST",
      secretAccessKey: "super-secret-value",
    });
    const r = buildRepo(spec, roots);
    expect(r.repository).toBe("s3:https://s3.us-west-004.backblazeb2.com/desk-bk/home");
    expect(r.env).toEqual({
      AWS_ACCESS_KEY_ID: "AKIA_TEST",
      AWS_SECRET_ACCESS_KEY: "super-secret-value",
      AWS_DEFAULT_REGION: "us-west-004",
    });
    expect(r.options).toEqual(["s3.bucket-lookup=dns", "s3.region=us-west-004"]);
    expect(JSON.stringify([r.repository, r.options])).not.toContain("super-secret-value");
  });

  it("S3: 엔드포인트에 사용자 정보가 있으면 거부", () => {
    const spec = repoSchema.parse({
      kind: "s3",
      endpoint: "https://user:pw@minio.local:9000",
      bucket: "desk",
      accessKeyId: "a",
      secretAccessKey: "b",
    });
    expect(() => buildRepo(spec, roots)).toThrow(/사용자 정보/);
  });

  it("REST: 사용자/암호는 RESTIC_REST_* 환경변수, URL에 넣으면 거부", () => {
    const r = buildRepo(
      repoSchema.parse({
        kind: "rest",
        url: "https://rest.example.com:8000/desk",
        username: "u",
        password: "p4ss",
      }),
      roots,
    );
    expect(r.repository).toBe("rest:https://rest.example.com:8000/desk/");
    expect(r.env).toEqual({ RESTIC_REST_USERNAME: "u", RESTIC_REST_PASSWORD: "p4ss" });
    expect(() =>
      buildRepo(repoSchema.parse({ kind: "rest", url: "https://u:p@rest.example.com/" }), roots),
    ).toThrow(/.+/);
  });

  it("SFTP: 개인 키는 임시 파일, 호스트 키는 known_hosts 또는 accept-new", () => {
    const base = {
      kind: "sftp",
      host: "nas.lan",
      port: 2222,
      user: "desk",
      path: "/volume1/backup",
      privateKey: "KEY",
    };
    const r = buildRepo(repoSchema.parse(base), roots);
    expect(r.repository).toBe("sftp://desk@nas.lan:2222//volume1/backup");
    expect(r.files["key"]).toBe("KEY\n");
    expect(r.options[0]).toContain("-i {{file:key}}");
    expect(r.options[0]).toContain("StrictHostKeyChecking=accept-new");
    expect(r.options[0]).toContain("BatchMode=yes");
    expect(r.options.join(" ")).not.toContain("KEY\n");
    const pinned = buildRepo(
      repoSchema.parse({ ...base, path: "rel/dir", knownHosts: "nas.lan ssh-ed25519 AAAA" }),
      roots,
    );
    expect(pinned.repository).toBe("sftp://desk@nas.lan:2222/rel/dir");
    expect(pinned.options[0]).toContain("StrictHostKeyChecking=yes");
    expect(pinned.files["known_hosts"]).toContain("ssh-ed25519");
  });

  it("SFTP 호스트/사용자 형식 검사 (옵션 주입 막기)", () => {
    expect(
      repoSchema.safeParse({
        kind: "sftp",
        host: "-oProxyCommand=x",
        user: "a",
        path: "p",
        privateKey: "k",
      }).success,
    ).toBe(false);
    expect(
      repoSchema.safeParse({ kind: "sftp", host: "nas", user: "a b", path: "p", privateKey: "k" })
        .success,
    ).toBe(false);
  });

  it("로컬: 루트 밖이나 루트 자체는 거부", () => {
    expect(
      buildRepo(repoSchema.parse({ kind: "local", path: "desk/main" }), roots).repository,
    ).toBe("/backup-local/desk/main");
    expect(repoSchema.safeParse({ kind: "local", path: "../etc" }).success).toBe(false);
    expect(() => buildRepo({ kind: "local", path: "/" }, roots)).toThrow(/.+/);
    expect(() => resolveInside("/backup-local", "a/../../x")).toThrow(/.+/);
  });

  it("staging: 작업 ID 형식만", () => {
    expect(
      buildRepo(repoSchema.parse({ kind: "staging", jobId: "job-12345678" }), roots).repository,
    ).toBe("/staging/job-12345678/repo");
    expect(repoSchema.safeParse({ kind: "staging", jobId: "../x" }).success).toBe(false);
  });
});

describe("경로/글롭", () => {
  it("restic --include 글롭 문자를 이스케이프한다", () => {
    expect(escapeGlob("b[1]*?.txt")).toBe("b\\[1\\]\\*\\?.txt");
  });
  it("볼륨 경로 정규화: .. 와 제어 문자 거부", () => {
    expect(normalizeVolumePath("/a//b/./c/")).toBe("/a/b/c");
    expect(normalizeVolumePath("/")).toBe("/");
    expect(() => normalizeVolumePath("/a/../b")).toThrow(/.+/);
    expect(() => normalizeVolumePath("a/b")).toThrow(/.+/);
    expect(() => normalizeVolumePath("/a\nb")).toThrow(/.+/);
  });
  it("출력에서 비밀 값을 가린다", () => {
    expect(scrub("Fatal: auth super-secret-value failed", ["super-secret-value", "ab"])).toBe(
      "Fatal: auth *** failed",
    );
  });
});
