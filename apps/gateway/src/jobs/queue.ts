import { PgBoss } from "pg-boss";
import type { Logger } from "../logger.ts";

/** 작업 큐 (ADR 003: pg-boss). 처음에는 gateway 프로세스 안에서 워커를 함께 돌린다. */
export interface JobRunner {
  register: (name: string, handler: (data: unknown) => Promise<void>) => Promise<void>;
  enqueue: (
    name: string,
    data: Record<string, unknown>,
    opts?: { startAfter?: Date; singletonKey?: string },
  ) => Promise<void>;
  /**
   * cron 일정. 시간대를 주지 않으면 UTC. 같은 이름(+key)이면 덮어쓴다.
   * `key`로 한 큐에 일정을 여러 개 둔다 (자동화 규칙별 스케줄, ADR 050).
   */
  schedule: (
    name: string,
    cron: string,
    data?: Record<string, unknown>,
    opts?: { tz?: string; key?: string },
  ) => Promise<void>;
  /** key로 만든 일정을 지운다 */
  unschedule: (name: string, key: string) => Promise<void>;
  /** 이 큐의 일정 key 목록 */
  scheduleKeys: (name: string) => Promise<string[]>;
}

export interface JobQueue extends JobRunner {
  boss: PgBoss;
  isReady: () => boolean;
  stop: () => Promise<void>;
  /** 워커를 잠시 멈춘다 (유지보수 모드). 큐에 넣기와 일정은 그대로 */
  pause: () => Promise<void>;
  resume: () => Promise<void>;
}

export const SYSTEM_PING_QUEUE = "system.ping";

export async function startJobQueue(connectionString: string, logger: Logger): Promise<JobQueue> {
  const boss = new PgBoss({ connectionString, schema: "pgboss" });
  let ready = false;
  boss.on("error", (err: unknown) => logger.error({ err }, "job queue error"));

  await boss.start();
  const created = new Set<string>();
  const ensureQueue = async (name: string) => {
    if (created.has(name)) return;
    await boss.createQueue(name);
    created.add(name);
  };

  await ensureQueue(SYSTEM_PING_QUEUE);
  await boss.work(SYSTEM_PING_QUEUE, async (jobs) => {
    for (const job of jobs) logger.debug({ jobId: job.id }, "system.ping");
  });
  ready = true;
  const handlers = new Map<string, (data: unknown) => Promise<void>>();
  let paused = false;
  const startWorker = async (name: string, handler: (data: unknown) => Promise<void>) => {
    await boss.work(name, async (jobs) => {
      for (const job of jobs) await handler(job.data);
    });
  };

  return {
    boss,
    isReady: () => ready,
    register: async (name, handler) => {
      await ensureQueue(name);
      handlers.set(name, handler);
      if (!paused) await startWorker(name, handler);
    },
    pause: async () => {
      if (paused) return;
      paused = true;
      for (const name of handlers.keys()) await boss.offWork(name).catch(() => undefined);
    },
    resume: async () => {
      if (!paused) return;
      paused = false;
      for (const [name, h] of handlers) await startWorker(name, h);
    },
    enqueue: async (name, data, opts = {}) => {
      await ensureQueue(name);
      await boss.send(name, data, {
        retryLimit: 3,
        retryDelay: 5,
        retryBackoff: true,
        ...(opts.startAfter === undefined ? {} : { startAfter: opts.startAfter }),
        ...(opts.singletonKey === undefined ? {} : { singletonKey: opts.singletonKey }),
      });
    },
    schedule: async (name, cron, data, opts = {}) => {
      await ensureQueue(name);
      await boss.schedule(name, cron, data ?? {}, {
        ...(opts.tz === undefined ? {} : { tz: opts.tz }),
        ...(opts.key === undefined ? {} : { key: opts.key }),
      });
    },
    unschedule: async (name, key) => {
      await boss.unschedule(name, key);
    },
    scheduleKeys: async (name) => {
      await ensureQueue(name);
      return (await boss.getSchedules(name)).map((s) => s.key).filter((k) => k !== "");
    },
    stop: async () => {
      ready = false;
      await boss.stop({ graceful: true, timeout: 10_000 });
    },
  };
}

export interface InlineJobRunner extends JobRunner {
  /** 등록된 일정 (`name|key` → cron/tz/data). 테스트에서 확인한다 */
  schedules: Map<string, { cron: string; tz: string | null; data: Record<string, unknown> }>;
}

/** 테스트용: 큐 없이 즉시 실행한다. */
export function createInlineJobRunner(): InlineJobRunner {
  const handlers = new Map<string, (data: unknown) => Promise<void>>();
  const schedules: InlineJobRunner["schedules"] = new Map();
  return {
    schedules,
    register: (name, handler) => {
      handlers.set(name, handler);
      return Promise.resolve();
    },
    enqueue: async (name, data) => {
      const h = handlers.get(name);
      if (h === undefined) throw new Error(`등록되지 않은 작업: ${name}`);
      await h(data);
    },
    schedule: (name, cron, data, opts = {}) => {
      schedules.set(`${name}|${opts.key ?? ""}`, { cron, tz: opts.tz ?? null, data: data ?? {} });
      return Promise.resolve();
    },
    unschedule: (name, key) => {
      schedules.delete(`${name}|${key}`);
      return Promise.resolve();
    },
    scheduleKeys: (name) =>
      Promise.resolve(
        [...schedules.keys()]
          .filter((k) => k.startsWith(`${name}|`))
          .map((k) => k.slice(name.length + 1))
          .filter((k) => k !== ""),
      ),
  };
}
