import { readFile, stat, statfs } from "node:fs/promises";

// 호스트 지표 (T7.10, R14, ADR 039). systeminformation 대신 /proc와 statfs를 직접 읽는다.
// 컨테이너 안의 /proc/stat, /proc/meminfo, /proc/loadavg는 호스트(Docker Desktop이면 VM) 커널 값이다.
// cgroup 제한은 반영되지 않는다 (컨테이너별 사용량은 Docker stats로 따로 본다).

export interface CpuSample {
  idle: number;
  total: number;
}

/** /proc/stat 첫 줄 (`cpu  user nice system idle iowait irq softirq steal ...`) */
export function parseCpuLine(text: string): CpuSample | null {
  const line = text.split("\n").find((l) => l.startsWith("cpu "));
  if (line === undefined) return null;
  const n = line.trim().split(/\s+/).slice(1).map(Number);
  if (n.length < 4 || n.some((x) => !Number.isFinite(x))) return null;
  const idle = (n[3] ?? 0) + (n[4] ?? 0);
  // guest/guest_nice(9, 10번째)는 user에 이미 들어 있다
  const total = n.slice(0, 8).reduce((a, b) => a + b, 0);
  return { idle, total };
}

export function cpuCount(text: string): number {
  return text.split("\n").filter((l) => /^cpu\d+\s/.test(l)).length;
}

export function cpuBusyPercent(a: CpuSample, b: CpuSample): number | null {
  const total = b.total - a.total;
  if (total <= 0) return null;
  return Math.round((1 - (b.idle - a.idle) / total) * 1000) / 10;
}

/** /proc/meminfo → 바이트 */
export function parseMeminfo(text: string): { total: number; available: number } | null {
  const get = (k: string) => {
    const m = new RegExp(`^${k}:\\s+(\\d+)\\s*kB`, "m").exec(text);
    return m === null ? null : Number(m[1]) * 1024;
  };
  const total = get("MemTotal");
  const available = get("MemAvailable") ?? get("MemFree");
  return total === null || available === null ? null : { total, available };
}

export function parseLoadavg(text: string): [number, number, number] | null {
  const n = text.trim().split(/\s+/).slice(0, 3).map(Number);
  if (n.length !== 3 || n.some((x) => !Number.isFinite(x))) return null;
  return [n[0] ?? 0, n[1] ?? 0, n[2] ?? 0];
}

export interface HostSnapshot {
  available: boolean;
  cpuPercent: number | null;
  cpus: number | null;
  load: [number, number, number] | null;
  memTotal: number | null;
  memAvailable: number | null;
  uptimeSec: number | null;
}

export function createHostReader(procRoot = "/proc") {
  let last: { at: number; sample: CpuSample } | null = null;
  const read = (p: string) => readFile(`${procRoot}/${p}`, "utf8");
  return {
    snapshot: async (): Promise<HostSnapshot> => {
      let statText: string;
      try {
        statText = await read("stat");
      } catch {
        return {
          available: false,
          cpuPercent: null,
          cpus: null,
          load: null,
          memTotal: null,
          memAvailable: null,
          uptimeSec: null,
        };
      }
      let sample = parseCpuLine(statText);
      let cpu: number | null = null;
      if (sample !== null) {
        // 직전 표본이 없거나 오래됐으면 잠깐 기다려 두 번 잰다
        if (last === null || Date.now() - last.at > 60_000) {
          await new Promise((r) => setTimeout(r, 250));
          const again = parseCpuLine(await read("stat").catch(() => ""));
          if (again !== null) {
            cpu = cpuBusyPercent(sample, again);
            sample = again;
          }
        } else cpu = cpuBusyPercent(last.sample, sample);
        if (sample !== null) last = { at: Date.now(), sample };
      }
      const mem = parseMeminfo(await read("meminfo").catch(() => ""));
      const up = Number((await read("uptime").catch(() => "")).split(/\s+/)[0]);
      return {
        available: true,
        cpuPercent: cpu,
        cpus: cpuCount(statText) || null,
        load: parseLoadavg(await read("loadavg").catch(() => "")),
        memTotal: mem?.total ?? null,
        memAvailable: mem?.available ?? null,
        uptimeSec: Number.isFinite(up) && up > 0 ? Math.round(up) : null,
      };
    },
  };
}

/** 볼륨 경로의 파일시스템 용량. 같은 장치(st_dev)는 한 번만 센다 */
export async function diskUsage(
  paths: Array<{ label: string; path: string }>,
): Promise<Array<{ label: string; path: string; total: number; free: number }>> {
  const seen = new Set<string>();
  const out: Array<{ label: string; path: string; total: number; free: number }> = [];
  for (const p of paths) {
    try {
      const dev = String((await stat(p.path)).dev);
      if (seen.has(dev)) continue;
      seen.add(dev);
      const s = await statfs(p.path);
      out.push({
        label: p.label,
        path: p.path,
        total: s.blocks * s.bsize,
        free: s.bavail * s.bsize,
      });
    } catch {
      // 없는 경로는 건너뛴다
    }
  }
  return out;
}
