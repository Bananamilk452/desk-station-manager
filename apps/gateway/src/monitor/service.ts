import {
  AppError,
  ErrorCode,
  type ContainerList,
  type ContainerLogs,
  type MonitorOverview,
  type UsageSummary,
  type VersionUsage,
} from "@desk/shared";
import { scrubString } from "../core/redact.ts";
import type { Logger } from "../logger.ts";
import { CONTAINER_ID, DockerApiError, type DockerClient } from "./docker.ts";
import { createHostReader, diskUsage } from "./host.ts";

// monitor (SPEC 7.14, T7.8~T7.12, ADR 039)

type HealthMap = MonitorOverview["modules"];

export interface MonitorService {
  overview: () => Promise<MonitorOverview>;
  containers: () => Promise<ContainerList>;
  /** 이 compose 프로젝트의 컨테이너만. 등록된 시크릿 값은 가린다 🔒 */
  logs: (id: string, tail: number) => Promise<ContainerLogs>;
}

const errText = (err: unknown) =>
  err instanceof DockerApiError ? err.message : "Docker API를 쓸 수 없습니다";

/** 로그 줄에서 등록된 시크릿 값과 흔한 토큰 형식을 가린다 */
export function scrubLogLine(text: string): string {
  return scrubString(text)
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1***")
    .replace(/(설정 토큰\(setup token\):\s*)\S+/g, "$1***");
}

export function createMonitorService(deps: {
  docker: DockerClient | null;
  project: string;
  logger: Logger;
  diskPaths: Array<{ label: string; path: string }>;
  usage: () => Promise<UsageSummary>;
  moduleHealth: () => Promise<HealthMap>;
  /** 버전 저장소 사용량 (T11.12) */
  versions?: () => Promise<VersionUsage>;
  /** 백업 상태 (T14.6, ADR 039 형식) */
  backup?: () => Promise<MonitorOverview["backup"]>;
  procRoot?: string;
}): MonitorService {
  const host = createHostReader(deps.procRoot);
  const docker = deps.docker;

  return {
    overview: async () => {
      const [h, disks, usage, modules, dockerInfo, versions, backup] = await Promise.all([
        host.snapshot(),
        diskUsage(deps.diskPaths),
        deps.usage(),
        deps.moduleHealth().catch(() => ({})),
        (async (): Promise<MonitorOverview["docker"]> => {
          if (docker === null)
            return {
              available: false,
              error: "docker-proxy가 구성되지 않았습니다",
              version: null,
              running: null,
              total: null,
              volumes: null,
            };
          try {
            const [version, list] = await Promise.all([
              docker.version(),
              docker.containers(deps.project),
            ]);
            const volumes = await docker.volumes(deps.project).catch(() => null);
            return {
              available: true,
              error: null,
              version,
              running: list.filter((c) => c.state === "running").length,
              total: list.length,
              volumes,
            };
          } catch (err) {
            return {
              available: false,
              error: errText(err),
              version: null,
              running: null,
              total: null,
              volumes: null,
            };
          }
        })(),
        deps.versions === undefined ? Promise.resolve(null) : deps.versions().catch(() => null),
        deps.backup === undefined ? Promise.resolve(null) : deps.backup().catch(() => null),
      ]);
      return {
        checkedAt: new Date().toISOString(),
        host: h,
        disks,
        docker: dockerInfo,
        llm: {
          currency: usage.currency,
          monthCost: usage.budget.monthCost,
          monthlyBudget: usage.budget.monthlyBudget,
          ratio: usage.budget.ratio,
          blocked: usage.budget.blocked,
          calls30d: usage.total.calls,
          unpricedCalls30d: usage.total.unpricedCalls,
        },
        // 14단계 backup 서비스 (T14.6). 연결 전이거나 읽지 못하면 "미구성"
        backup: backup ?? {
          configured: false,
          status: "none",
          lastRunAt: null,
          message: "백업이 아직 구성되지 않았습니다",
        },
        versions:
          versions === null
            ? null
            : {
                enabled: versions.enabled,
                paths: versions.paths,
                versions: versions.versions,
                storedBytes: versions.storedBytes,
                logicalBytes: versions.logicalBytes,
                maxBytes: versions.maxBytes,
                lastPrunedAt: versions.lastPrunedAt,
              },
        modules,
      };
    },

    containers: async () => {
      if (docker === null)
        return { available: false, error: "docker-proxy가 구성되지 않았습니다", items: [] };
      try {
        const list = await docker.containers(deps.project);
        const items = await Promise.all(
          list.map(async (c) => {
            if (c.state !== "running")
              return { ...c, cpuPercent: null, memUsage: null, memLimit: null };
            const s = await docker.stats(c.id).catch(() => null);
            return {
              ...c,
              cpuPercent: s?.cpuPercent ?? null,
              memUsage: s?.memUsage ?? null,
              memLimit: s?.memLimit ?? null,
            };
          }),
        );
        return { available: true, error: null, items };
      } catch (err) {
        deps.logger.warn({ err: errText(err) }, "docker list failed");
        return { available: false, error: errText(err), items: [] };
      }
    },

    logs: async (id, tail) => {
      if (docker === null)
        throw new AppError(ErrorCode.Unavailable, "docker-proxy가 구성되지 않았습니다");
      if (!CONTAINER_ID.test(id))
        throw new AppError(ErrorCode.ValidationFailed, "컨테이너 ID 형식 오류");
      let info: { name: string; tty: boolean; project: string | null };
      try {
        info = await docker.inspect(id);
      } catch (err) {
        if (err instanceof DockerApiError && err.status === 404)
          throw new AppError(ErrorCode.NotFound, "컨테이너를 찾을 수 없습니다");
        throw new AppError(ErrorCode.Unavailable, errText(err));
      }
      // 같은 호스트의 다른 컨테이너 로그는 보여 주지 않는다
      if (info.project !== deps.project)
        throw new AppError(ErrorCode.NotFound, "컨테이너를 찾을 수 없습니다");
      let lines: Array<{ stream: "stdout" | "stderr"; text: string }>;
      try {
        lines = await docker.logs(id, tail, info.tty);
      } catch (err) {
        throw new AppError(ErrorCode.Unavailable, errText(err));
      }
      const limited = lines.slice(-tail);
      return {
        id,
        name: info.name,
        lines: limited.map((l) => ({
          stream: l.stream,
          text: scrubLogLine(l.text.slice(0, 4000)),
        })),
        truncated: lines.length > limited.length,
      };
    },
  };
}
