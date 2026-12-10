import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";

// T7.6, T7.8 🔒: compose 구성 확인. 터미널은 호스트 셸/Docker에 닿지 않고, Docker 소켓은 읽기 전용 프록시만 본다.

const service = z
  .object({
    privileged: z.boolean().optional(),
    network_mode: z.string().optional(),
    pid: z.string().optional(),
    ipc: z.string().optional(),
    ports: z.array(z.unknown()).optional(),
    volumes: z.array(z.string()).optional(),
    cap_add: z.array(z.string()).optional(),
    cap_drop: z.array(z.string()).optional(),
    devices: z.array(z.unknown()).optional(),
    read_only: z.boolean().optional(),
    security_opt: z.array(z.string()).optional(),
    networks: z.array(z.string()).optional(),
    environment: z.record(z.string(), z.string()).optional(),
    user: z.string().optional(),
    tmpfs: z.array(z.string()).optional(),
  })
  .loose();

const compose = z
  .object({
    services: z.record(z.string(), service),
    networks: z.record(
      z.string(),
      z.object({ internal: z.boolean().optional() }).loose().nullable(),
    ),
  })
  .parse(
    parse(
      readFileSync(fileURLToPath(new URL("../../../infra/compose.yaml", import.meta.url)), "utf8"),
    ),
  );

const svc = (name: string) => {
  const s = compose.services[name];
  if (s === undefined) throw new Error(`${name} 없음`);
  return s;
};

describe("compose: terminal (T7.6) 🔒", () => {
  const t = svc("terminal");
  it("호스트 셸/Docker에 닿을 길이 없다", () => {
    expect(t.privileged).not.toBe(true);
    expect(t.network_mode).toBeUndefined();
    expect(t.pid).toBeUndefined();
    expect(t.ipc).toBeUndefined();
    expect(t.devices).toBeUndefined();
    expect(t.cap_add).toBeUndefined();
    expect(t.cap_drop).toEqual(["ALL"]);
    expect(t.security_opt).toContain("no-new-privileges:true");
    expect(t.user).toBeUndefined();
    expect(t.read_only).toBe(true);
    // 포트 비공개, 호스트 경로(바인드 마운트)와 Docker 소켓 없음
    expect(t.ports).toBeUndefined();
    for (const v of t.volumes ?? []) {
      expect(v).not.toMatch(/docker\.sock/);
      expect(v.startsWith("/") || v.startsWith(".") || v.startsWith("$")).toBe(false);
    }
  });
  it("/tmp는 실행은 되지만 setuid/장치 파일은 막는다 (ADR 060)", () => {
    const tmp = t.tmpfs?.find((m) => m.startsWith("/tmp:"));
    const opts = tmp?.slice("/tmp:".length).split(",") ?? [];
    expect(opts).toContain("exec");
    expect(opts).toContain("nosuid");
    expect(opts).toContain("nodev");
    expect(opts).not.toContain("noexec");
  });
  it("internal 서비스(postgres 등)와 같은 네트워크에 있지 않다", () => {
    expect(t.networks).toEqual(["terminal", "terminal-egress"]);
    expect(compose.networks["terminal"]?.internal).toBe(true);
    expect(svc("postgres").networks).not.toContain("terminal");
  });
});

describe("compose: tailscale + kdeconnect (T8.2, T8.3) 🔒", () => {
  const ts = svc("tailscale");
  const k = svc("kdeconnect");
  it("tailscale: 커널 TUN 모드(NET_ADMIN + /dev/net/tun), 포트 비공개, 다이제스트 고정", () => {
    expect(ts.environment?.["TS_USERSPACE"]).toBe("false");
    expect(ts.cap_add).toEqual(["NET_ADMIN"]);
    expect(ts.devices).toEqual(["/dev/net/tun:/dev/net/tun"]);
    expect(ts.privileged).not.toBe(true);
    expect(ts.ports).toBeUndefined();
    expect(String(ts["image"])).toMatch(/^tailscale\/tailscale:v[\d.]+@sha256:[0-9a-f]{64}$/);
    expect(ts.volumes).toEqual(["ts-state:/var/lib/tailscale"]);
  });
  it("tailscale은 internal(postgres 등)이 아닌 phone 네트워크에만 붙는다", () => {
    expect(ts.networks).toEqual(["phone", "tailscale-egress"]);
    expect(compose.networks["phone"]?.internal).toBe(true);
    const onPhone = Object.entries(compose.services)
      .filter(([, s]) => (s.networks ?? []).includes("phone"))
      .map(([n]) => n)
      .toSorted();
    expect(onPhone).toEqual(["gateway", "tailscale"]);
  });
  it("kdeconnect: tailscale 네트워크 공유, 권한 없음, 루트 읽기 전용, 파일 볼륨은 읽기 전용", () => {
    expect(k.network_mode).toBe("service:tailscale");
    expect(k.networks).toBeUndefined();
    expect(k.ports).toBeUndefined();
    expect(k.cap_drop).toEqual(["ALL"]);
    expect(k.cap_add).toBeUndefined();
    expect(k.read_only).toBe(true);
    expect(k.security_opt).toContain("no-new-privileges:true");
    expect(k.volumes).toContain("files-data:/data/files:ro");
    for (const v of k.volumes ?? []) {
      expect(v).not.toMatch(/docker\.sock/);
      expect(v.startsWith("/") || v.startsWith(".")).toBe(false);
    }
  });
  it("키 없이 대화형 로그인할 시간을 준다 (기본 60초 재시작 루프 방지, 이슈 #15)", () => {
    expect(ts.environment?.["TS_BOOT_TIMEOUT"]).toBe("${TS_BOOT_TIMEOUT:-30m}");
  });
  it("tailscale을 compose로 다시 만들면 kdeconnect도 다시 시작한다 (이슈 #15)", () => {
    expect(k["depends_on"]).toEqual({
      tailscale: { condition: "service_started", restart: true },
    });
  });
  it("둘 다 선택 프로필(phone)이다", () => {
    expect(ts["profiles"]).toEqual(["phone"]);
    expect(k["profiles"]).toEqual(["phone"]);
  });
});

describe("compose: docker-proxy (T7.8) 🔒", () => {
  const p = svc("docker-proxy");
  it("소켓은 읽기 전용, POST 금지, 위험 섹션 닫힘", () => {
    expect(p.volumes?.some((v) => v.endsWith(":/var/run/docker.sock:ro"))).toBe(true);
    expect(p.environment?.["POST"]).toBe("0");
    for (const k of ["EXEC", "AUTH", "SECRETS", "BUILD", "IMAGES", "VOLUMES", "NETWORKS"])
      expect(p.environment?.[k]).toBe("0");
    expect(p.ports).toBeUndefined();
    expect(p.networks).toEqual(["monitor"]);
    expect(compose.networks["monitor"]?.internal).toBe(true);
  });
  it("Docker 소켓을 마운트하는 서비스는 docker-proxy뿐이다", () => {
    const withSock = Object.entries(compose.services)
      .filter(([, s]) => (s.volumes ?? []).some((v) => v.includes("docker.sock")))
      .map(([n]) => n);
    expect(withSock).toEqual(["docker-proxy"]);
  });
  it("monitor 네트워크에는 gateway와 docker-proxy만 있다", () => {
    const on = Object.entries(compose.services)
      .filter(([, s]) => (s.networks ?? []).includes("monitor"))
      .map(([n]) => n)
      .toSorted();
    expect(on).toEqual(["docker-proxy", "gateway"]);
  });
});

describe("compose: backup (T14.2) 🔒", () => {
  const b = svc("backup");
  const SOURCES = [
    "config",
    "files-data",
    "mail-data",
    "dav-data",
    "versions-data",
    "terminal-home",
    "kdeconnect-state",
  ];
  it("대상 볼륨은 모두 읽기 전용, 쓰기는 staging/캐시/로컬 저장소만", () => {
    for (const v of SOURCES)
      expect(b.volumes?.some((x) => x.startsWith(`${v}:/backup-src/`) && x.endsWith(":ro"))).toBe(
        true,
      );
    const writable = (b.volumes ?? [])
      .filter((v) => !v.endsWith(":ro"))
      .map((v) => v.split(":").at(-1));
    expect(writable.map(String).toSorted((x, y) => x.localeCompare(y))).toEqual([
      "/backup-local",
      "/cache",
      "/staging",
    ]);
  });
  it("권한 없음, 루트 읽기 전용, 포트 비공개, Docker 소켓 없음", () => {
    expect(b.cap_drop).toEqual(["ALL"]);
    expect(b.cap_add).toBeUndefined();
    expect(b.privileged).not.toBe(true);
    expect(b.read_only).toBe(true);
    expect(b.security_opt).toContain("no-new-privileges:true");
    expect(b.ports).toBeUndefined();
    expect((b.volumes ?? []).some((v) => v.includes("docker.sock"))).toBe(false);
  });
  it("내부 API는 gateway와 backup만 있는 backup 네트워크", () => {
    expect(compose.networks["backup"]?.internal).toBe(true);
    const on = Object.entries(compose.services)
      .filter(([, s]) => (s.networks ?? []).includes("backup"))
      .map(([n]) => n)
      .toSorted();
    expect(on).toEqual(["backup", "gateway"]);
  });
  it("쓰기 가능 마운트로 복원하는 backup-restore는 restore 프로필에서만 뜬다", () => {
    const r = svc("backup-restore");
    expect(r["profiles"]).toEqual(["restore"]);
    expect(r.cap_drop).toEqual(["ALL"]);
    expect(r.ports).toBeUndefined();
  });
});

describe("compose: gateway 공개 포트 🔒", () => {
  it("기본으로 호스트 루프백에만 연다 (TRUST_PROXY 헤더 위조 방지)", () => {
    expect(svc("gateway").ports).toEqual(["${HTTP_BIND:-127.0.0.1}:${HTTP_PORT:-8080}:8080"]);
  });
});

describe("compose: versions-data (T11.3) 🔒", () => {
  it("버전 저장소 볼륨은 gateway만 쓰고 backup은 읽기만 (SMB/docrunner/terminal에 없다)", () => {
    const users = Object.entries(compose.services)
      .filter(([, s]) => (s.volumes ?? []).some((v) => v.startsWith("versions-data:")))
      .map(([n]) => n);
    expect(users.toSorted()).toEqual(["backup", "backup-restore", "gateway"]);
    expect(svc("backup").volumes).toContain("versions-data:/backup-src/versions:ro");
    expect(svc("gateway").volumes).toContain("versions-data:/data/versions");
    // 파일 볼륨(/data/files) 밖이다
    expect(svc("gateway").volumes).toContain("files-data:/data/files");
  });
});
