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
  /** cron 일정 (UTC 기준). 같은 이름이면 덮어쓴다 */
  schedule: (name: string, cron: string, data?: Record<string, unknown>) => Promise<void>;
}

export interface JobQueue extends JobRunner {
  boss: PgBoss;
  isReady: () => boolean;
  stop: () => Promise<void>;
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

  return {
    boss,
    isReady: () => ready,
    register: async (name, handler) => {
      await ensureQueue(name);
      await boss.work(name, async (jobs) => {
        for (const job of jobs) await handler(job.data);
      });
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
    schedule: async (name, cron, data) => {
      await ensureQueue(name);
      await boss.schedule(name, cron, data ?? {});
    },
    stop: async () => {
      ready = false;
      await boss.stop({ graceful: true, timeout: 10_000 });
    },
  };
}

/** 테스트용: 큐 없이 즉시 실행한다. */
export function createInlineJobRunner(): JobRunner {
  const handlers = new Map<string, (data: unknown) => Promise<void>>();
  return {
    register: (name, handler) => {
      handlers.set(name, handler);
      return Promise.resolve();
    },
    enqueue: async (name, data) => {
      const h = handlers.get(name);
      if (h === undefined) throw new Error(`등록되지 않은 작업: ${name}`);
      await h(data);
    },
    schedule: () => Promise.resolve(),
  };
}
