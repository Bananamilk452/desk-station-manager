import type { ContainerInfo } from "@desk/shared";
import { z } from "zod";

// Docker Engine API 클라이언트 (T7.8, T7.9, ADR 039). 읽기 전용 docker-socket-proxy(HTTP)에 GET만 보낸다.
// dockerode 대신 fetch + zod로 쓴다: 쓰는 엔드포인트가 몇 개뿐이고, 응답을 전부 검증하고, ssh2/grpc 의존성을 피한다.

export const CONTAINER_ID = /^[0-9a-f]{12,64}$/;
const COMPOSE_PROJECT = "com.docker.compose.project";
const COMPOSE_SERVICE = "com.docker.compose.service";

const containerItem = z
  .object({
    Id: z.string().regex(CONTAINER_ID),
    Names: z.array(z.string()).default([]),
    Image: z.string().default(""),
    State: z.string().default("unknown"),
    Status: z.string().default(""),
    Created: z.number().default(0),
    Labels: z.record(z.string(), z.string()).nullable().default({}),
  })
  .loose();

const statsSchema = z
  .object({
    cpu_stats: z
      .object({
        cpu_usage: z.object({ total_usage: z.number() }).loose(),
        system_cpu_usage: z.number().optional(),
        online_cpus: z.number().optional(),
      })
      .loose(),
    precpu_stats: z
      .object({
        cpu_usage: z
          .object({ total_usage: z.number().default(0) })
          .loose()
          .optional(),
        system_cpu_usage: z.number().optional(),
      })
      .loose(),
    memory_stats: z
      .object({
        usage: z.number().optional(),
        limit: z.number().optional(),
        stats: z.record(z.string(), z.number()).optional(),
      })
      .loose(),
  })
  .loose();
export type DockerStats = z.infer<typeof statsSchema>;

const inspectSchema = z
  .object({
    Id: z.string(),
    Name: z.string().default(""),
    Config: z
      .object({
        Tty: z.boolean().default(false),
        Labels: z.record(z.string(), z.string()).nullable().default({}),
      })
      .loose(),
  })
  .loose();

const versionSchema = z.object({ Version: z.string() }).loose();
const infoSchema = z
  .object({ Containers: z.number().optional(), ContainersRunning: z.number().optional() })
  .loose();
const dfSchema = z
  .object({
    Volumes: z
      .array(
        z
          .object({
            Name: z.string(),
            Labels: z.record(z.string(), z.string()).nullable().optional(),
            UsageData: z.object({ Size: z.number() }).loose().nullable().optional(),
          })
          .loose(),
      )
      .nullable()
      .optional(),
  })
  .loose();

/** 상태 문자열의 health ("Up 3 minutes (healthy)") */
export function healthOf(status: string): ContainerInfo["health"] {
  if (/\(healthy\)/.test(status)) return "healthy";
  if (/\(unhealthy\)/.test(status)) return "unhealthy";
  if (/health: starting/.test(status)) return "starting";
  return null;
}

/** docker stats와 같은 CPU% 계산 (코어 수만큼 100%를 넘을 수 있다) */
export function cpuPercent(s: DockerStats): number | null {
  const cpu = s.cpu_stats.cpu_usage.total_usage - (s.precpu_stats.cpu_usage?.total_usage ?? 0);
  const sys = (s.cpu_stats.system_cpu_usage ?? 0) - (s.precpu_stats.system_cpu_usage ?? 0);
  if (s.precpu_stats.system_cpu_usage === undefined || sys <= 0 || cpu < 0) return null;
  const cpus = s.cpu_stats.online_cpus ?? 1;
  return Math.round((cpu / sys) * cpus * 1000) / 10;
}

/** docker stats와 같은 메모리 사용량: cgroup v2는 inactive_file, v1은 total_inactive_file을 뺀다 */
export function memUsage(s: DockerStats): number | null {
  const u = s.memory_stats.usage;
  if (u === undefined) return null;
  const st = s.memory_stats.stats ?? {};
  const cache = st["inactive_file"] ?? st["total_inactive_file"] ?? 0;
  return Math.max(0, u - cache);
}

/** 로그 스트림: TTY가 아니면 8바이트 헤더(스트림 종류 + 길이)로 나뉜다 */
export function parseLogStream(
  buf: Buffer,
  tty: boolean,
): Array<{ stream: "stdout" | "stderr"; text: string }> {
  const lines: Array<{ stream: "stdout" | "stderr"; text: string }> = [];
  const push = (stream: "stdout" | "stderr", text: string) => {
    for (const l of text.split(/\r?\n/)) lines.push({ stream, text: l });
    if (lines.at(-1)?.text === "") lines.pop();
  };
  if (tty) {
    push("stdout", buf.toString("utf8"));
    return lines;
  }
  let off = 0;
  const parts: Record<"stdout" | "stderr", Buffer[]> = { stdout: [], stderr: [] };
  let last: "stdout" | "stderr" | null = null;
  const flush = () => {
    if (last === null) return;
    push(last, Buffer.concat(parts[last]).toString("utf8"));
    parts[last] = [];
  };
  while (off + 8 <= buf.length) {
    const kind = buf[off] === 2 ? "stderr" : "stdout";
    const size = buf.readUInt32BE(off + 4);
    const body = buf.subarray(off + 8, off + 8 + size);
    off += 8 + size;
    if (last !== kind) flush();
    last = kind;
    parts[kind].push(body);
  }
  flush();
  return lines;
}

const projectFilter = (project: string) =>
  encodeURIComponent(JSON.stringify({ label: [`${COMPOSE_PROJECT}=${project}`] }));

export interface DockerClient {
  version: () => Promise<string>;
  info: () => Promise<{ total: number | null; running: number | null }>;
  containers: (
    project: string,
  ) => Promise<Array<Omit<ContainerInfo, "cpuPercent" | "memUsage" | "memLimit">>>;
  stats: (
    id: string,
  ) => Promise<{ cpuPercent: number | null; memUsage: number | null; memLimit: number | null }>;
  inspect: (id: string) => Promise<{ name: string; tty: boolean; project: string | null }>;
  logs: (
    id: string,
    tail: number,
    tty: boolean,
  ) => Promise<Array<{ stream: "stdout" | "stderr"; text: string }>>;
  volumes: (project: string) => Promise<Array<{ name: string; size: number }>>;
}

export class DockerApiError extends Error {
  override name = "DockerApiError";
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function createDockerClient(cfg: {
  url: string;
  fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
}): DockerClient {
  const base = cfg.url.replace(/\/+$/, "");
  const f = cfg.fetchFn ?? fetch;
  const get = async (path: string, timeoutMs = 8000): Promise<Response> => {
    let res: Response;
    try {
      res = await f(`${base}${path}`, {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new DockerApiError(0, "docker-proxy에 연결할 수 없습니다");
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new DockerApiError(
        res.status,
        res.status === 403
          ? "docker-proxy가 이 요청을 막았습니다"
          : `Docker API 오류 (${res.status})`,
      );
    }
    return res;
  };
  const json = async <T>(path: string, schema: z.ZodType<T>, timeoutMs?: number): Promise<T> => {
    const parsed = schema.safeParse(await (await get(path, timeoutMs)).json());
    if (!parsed.success) throw new DockerApiError(0, "Docker API 응답 형식 오류");
    return parsed.data;
  };
  return {
    version: async () => (await json("/version", versionSchema)).Version,
    info: async () => {
      const i = await json("/info", infoSchema);
      return { total: i.Containers ?? null, running: i.ContainersRunning ?? null };
    },
    containers: async (project) => {
      const items = await json(
        `/containers/json?all=1&filters=${projectFilter(project)}`,
        z.array(containerItem),
      );
      return items
        .map((c) => ({
          id: c.Id,
          name: (c.Names[0] ?? c.Id.slice(0, 12)).replace(/^\//, ""),
          service: c.Labels?.[COMPOSE_SERVICE] ?? null,
          image: c.Image,
          state: c.State,
          status: c.Status,
          health: healthOf(c.Status),
          createdAt: c.Created,
        }))
        .toSorted((a, b) => (a.service ?? a.name).localeCompare(b.service ?? b.name));
    },
    stats: async (id) => {
      if (!CONTAINER_ID.test(id)) throw new DockerApiError(400, "컨테이너 ID 형식 오류");
      const s = await json(`/containers/${id}/stats?stream=false`, statsSchema, 6000);
      return {
        cpuPercent: cpuPercent(s),
        memUsage: memUsage(s),
        memLimit: s.memory_stats.limit ?? null,
      };
    },
    inspect: async (id) => {
      if (!CONTAINER_ID.test(id)) throw new DockerApiError(400, "컨테이너 ID 형식 오류");
      const i = await json(`/containers/${id}/json`, inspectSchema);
      return {
        name: i.Name.replace(/^\//, ""),
        tty: i.Config.Tty,
        project: i.Config.Labels?.[COMPOSE_PROJECT] ?? null,
      };
    },
    logs: async (id, tail, tty) => {
      if (!CONTAINER_ID.test(id)) throw new DockerApiError(400, "컨테이너 ID 형식 오류");
      const res = await get(`/containers/${id}/logs?stdout=1&stderr=1&tail=${tail}`);
      const buf = Buffer.from(await res.arrayBuffer());
      return parseLogStream(buf.subarray(0, 4 * 1024 * 1024), tty);
    },
    volumes: async (project) => {
      const df = await json("/system/df?type=volume", dfSchema, 15_000);
      return (df.Volumes ?? [])
        .filter((v) => v.Labels?.[COMPOSE_PROJECT] === project)
        .map((v) => ({
          name: v.Labels?.["com.docker.compose.volume"] ?? v.Name,
          size: v.UsageData?.Size ?? -1,
        }))
        .filter((v) => v.size >= 0)
        .toSorted((a, b) => b.size - a.size);
    },
  };
}
