import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { UsageSummary } from "@desk/shared";
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { registerSecretValue } from "../core/redact.ts";
import { cpuPercent, createDockerClient, healthOf, memUsage, parseLogStream } from "./docker.ts";
import {
  cpuBusyPercent,
  cpuCount,
  createHostReader,
  parseCpuLine,
  parseLoadavg,
  parseMeminfo,
} from "./host.ts";
import { createMonitorService, scrubLogLine } from "./service.ts";

const PROC_STAT = `cpu  100 0 50 800 50 0 0 0 0 0
cpu0 50 0 25 400 25 0 0 0 0 0
cpu1 50 0 25 400 25 0 0 0 0 0
intr 1 2 3
`;

function frame(kind: number, text: string) {
  const body = Buffer.from(text);
  const h = Buffer.alloc(8);
  h[0] = kind;
  h.writeUInt32BE(body.length, 4);
  return Buffer.concat([h, body]);
}

describe("호스트 지표 파서 (R14)", () => {
  it("/proc/stat, meminfo, loadavg", () => {
    const a = parseCpuLine(PROC_STAT);
    expect(a).toEqual({ idle: 850, total: 1000 });
    expect(cpuCount(PROC_STAT)).toBe(2);
    expect(cpuBusyPercent({ idle: 850, total: 1000 }, { idle: 900, total: 1100 })).toBe(50);
    expect(cpuBusyPercent({ idle: 1, total: 1 }, { idle: 1, total: 1 })).toBeNull();
    expect(
      parseMeminfo("MemTotal:       16000000 kB\nMemFree:  100 kB\nMemAvailable:    8000000 kB\n"),
    ).toEqual({ total: 16_000_000 * 1024, available: 8_000_000 * 1024 });
    expect(parseMeminfo("garbage")).toBeNull();
    expect(parseLoadavg("0.52 0.40 0.31 2/1234 5678\n")).toEqual([0.52, 0.4, 0.31]);
    expect(parseLoadavg("")).toBeNull();
  });

  it("가짜 /proc에서 스냅샷을 만든다. /proc가 없으면 available=false", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "proc-"));
    writeFileSync(path.join(root, "stat"), PROC_STAT);
    writeFileSync(path.join(root, "meminfo"), "MemTotal: 2048 kB\nMemAvailable: 1024 kB\n");
    writeFileSync(path.join(root, "loadavg"), "1.00 0.50 0.25 1/2 3\n");
    writeFileSync(path.join(root, "uptime"), "3600.5 100.0\n");
    const s = await createHostReader(root).snapshot();
    expect(s).toMatchObject({
      available: true,
      cpus: 2,
      load: [1, 0.5, 0.25],
      memTotal: 2048 * 1024,
      memAvailable: 1024 * 1024,
      uptimeSec: 3601,
    });
    expect((await createHostReader(path.join(root, "none")).snapshot()).available).toBe(false);
  });
});

describe("Docker API 파서", () => {
  it("health, CPU%, 메모리", () => {
    expect(healthOf("Up 3 minutes (healthy)")).toBe("healthy");
    expect(healthOf("Up 1 second (health: starting)")).toBe("starting");
    expect(healthOf("Up 2 hours (unhealthy)")).toBe("unhealthy");
    expect(healthOf("Exited (0) 2 hours ago")).toBeNull();
    const stats = {
      cpu_stats: { cpu_usage: { total_usage: 300 }, system_cpu_usage: 2000, online_cpus: 4 },
      precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
      memory_stats: { usage: 1000, limit: 4000, stats: { inactive_file: 200 } },
    };
    expect(cpuPercent(stats)).toBe(80);
    expect(memUsage(stats)).toBe(800);
    expect(cpuPercent({ ...stats, precpu_stats: {} })).toBeNull();
  });

  it("다중화된 로그 스트림을 stdout/stderr 줄로 나눈다", () => {
    const buf = Buffer.concat([frame(1, "a\nb"), frame(1, "c\n"), frame(2, "err!\n")]);
    expect(parseLogStream(buf, false)).toEqual([
      { stream: "stdout", text: "a" },
      { stream: "stdout", text: "bc" },
      { stream: "stderr", text: "err!" },
    ]);
    expect(parseLogStream(Buffer.from("x\ny\n"), true)).toEqual([
      { stream: "stdout", text: "x" },
      { stream: "stdout", text: "y" },
    ]);
  });
});

const usage: UsageSummary = {
  range: "month",
  from: "",
  to: "",
  currency: "USD",
  total: {
    key: "total",
    label: "전체",
    calls: 12,
    inputTokens: 0,
    outputTokens: 0,
    cost: 0.5,
    unpricedCalls: 2,
  },
  byModel: [],
  byPurpose: [],
  byRun: [],
  series: [],
  budget: { monthlyBudget: 10, monthCost: 0.5, ratio: 0.05, blocked: false },
} as unknown as UsageSummary;

const inspect = (id: string, project: string) =>
  Response.json({
    Id: id,
    Name: `/${project}-x`,
    Config: { Tty: false, Labels: { "com.docker.compose.project": project } },
  });

function dockerFetch(calls: string[]) {
  const ours = "a".repeat(64);
  const other = "b".repeat(64);
  return async (input: string, init?: RequestInit): Promise<Response> => {
    const u = new URL(input);
    calls.push(`${init?.method ?? "GET"} ${u.pathname}${u.search}`);
    if (init?.method !== "GET") return new Response("forbidden", { status: 403 });
    if (u.pathname === "/version") return Response.json({ Version: "29.8.2" });
    if (u.pathname === "/system/df") return new Response("forbidden", { status: 403 });
    if (u.pathname === "/containers/json")
      return Response.json([
        {
          Id: ours,
          Names: ["/desk-station-gateway-1"],
          Image: "desk-station-gateway:local",
          State: "running",
          Status: "Up 5 minutes (healthy)",
          Created: 1,
          Labels: { "com.docker.compose.service": "gateway" },
        },
      ]);
    if (u.pathname === `/containers/${ours}/stats`)
      return Response.json({
        cpu_stats: { cpu_usage: { total_usage: 20 }, system_cpu_usage: 200, online_cpus: 2 },
        precpu_stats: { cpu_usage: { total_usage: 10 }, system_cpu_usage: 100 },
        memory_stats: { usage: 5000, limit: 10000, stats: {} },
      });
    if (u.pathname === `/containers/${ours}/json`) return inspect(ours, "desk-station");
    if (u.pathname === `/containers/${other}/json`) return inspect(other, "someone-else");
    if (u.pathname === `/containers/${ours}/logs`)
      return new Response(
        frame(
          1,
          "started\nAuthorization: Bearer abcdefghijklmnop\nmaster=super-secret-master-value\n",
        ),
      );
    return new Response("not found", { status: 404 });
  };
}

const make = (calls: string[]) =>
  createMonitorService({
    docker: createDockerClient({ url: "http://docker-proxy:2375", fetchFn: dockerFetch(calls) }),
    project: "desk-station",
    logger: pino({ level: "silent" }),
    diskPaths: [{ label: "임시", path: tmpdir() }],
    usage: () => Promise.resolve(usage),
    moduleHealth: () => Promise.resolve({ search: { status: "ok" } }),
  });

describe("monitor 서비스", () => {
  it("이 compose 프로젝트의 컨테이너만 GET으로 조회하고 CPU/메모리를 붙인다", async () => {
    const calls: string[] = [];
    const r = await make(calls).containers();
    expect(r.available).toBe(true);
    expect(r.items[0]).toMatchObject({
      service: "gateway",
      health: "healthy",
      cpuPercent: 20,
      memUsage: 5000,
      memLimit: 10000,
    });
    expect(decodeURIComponent(calls[0] ?? "")).toContain(
      'filters={"label":["com.docker.compose.project=desk-station"]}',
    );
    expect(calls.every((c) => c.startsWith("GET "))).toBe(true);
  });

  it("개요: 볼륨 df가 막혀도 나머지는 보여 주고 LLM 비용/백업/모듈 상태를 담는다", async () => {
    const o = await make([]).overview();
    expect(o.docker).toMatchObject({
      available: true,
      version: "29.8.2",
      running: 1,
      total: 1,
      volumes: null,
    });
    expect(o.llm).toMatchObject({
      monthCost: 0.5,
      monthlyBudget: 10,
      calls30d: 12,
      unpricedCalls30d: 2,
    });
    expect(o.backup).toMatchObject({ configured: false, status: "none" });
    expect(o.modules).toEqual({ search: { status: "ok" } });
    expect(o.disks.length).toBe(1);
  });

  it("로그: 다른 프로젝트 컨테이너는 거부하고, 시크릿을 가린다 🔒", async () => {
    registerSecretValue("super-secret-master-value");
    const m = make([]);
    await expect(m.logs("b".repeat(64), 100)).rejects.toThrow(/찾을 수 없습니다/);
    await expect(m.logs("../../etc", 100)).rejects.toThrow(/형식/);
    const logs = await m.logs("a".repeat(64), 100);
    const text = logs.lines.map((l) => l.text).join("\n");
    expect(text).toContain("started");
    expect(text).not.toContain("abcdefghijklmnop");
    expect(text).not.toContain("super-secret-master-value");
  });

  it("docker-proxy가 없으면 사용 불가로 표시한다", async () => {
    const m = createMonitorService({
      docker: null,
      project: "desk-station",
      logger: pino({ level: "silent" }),
      diskPaths: [],
      usage: () => Promise.resolve(usage),
      moduleHealth: () => Promise.resolve({}),
    });
    expect((await m.containers()).available).toBe(false);
    expect((await m.overview()).docker.available).toBe(false);
  });

  it("scrubLogLine은 설정 토큰 출력도 가린다", () => {
    expect(scrubLogLine(" 설정 토큰(setup token): abcdef0123456789")).toBe(
      " 설정 토큰(setup token): ***",
    );
  });
});

describe("디스크", () => {
  it("같은 장치는 한 번만 센다", async () => {
    const { diskUsage } = await import("./host.ts");
    const d = mkdtempSync(path.join(tmpdir(), "disk-"));
    mkdirSync(path.join(d, "a"));
    const r = await diskUsage([
      { label: "a", path: path.join(d, "a") },
      { label: "b", path: d },
      { label: "none", path: path.join(d, "none") },
    ]);
    expect(r.length).toBe(1);
    expect(r[0]?.total).toBeGreaterThan(0);
  });
});
