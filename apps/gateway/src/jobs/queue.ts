import { PgBoss } from "pg-boss";
import type { Logger } from "../logger.ts";

/** 작업 큐 (ADR 003: pg-boss). 처음에는 gateway 프로세스 안에서 워커를 함께 돌린다. */
export interface JobQueue {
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
  await boss.createQueue(SYSTEM_PING_QUEUE);
  await boss.work(SYSTEM_PING_QUEUE, async (jobs) => {
    for (const job of jobs) logger.debug({ jobId: job.id }, "system.ping");
  });
  ready = true;

  return {
    boss,
    isReady: () => ready,
    stop: async () => {
      ready = false;
      await boss.stop({ graceful: true, timeout: 10_000 });
    },
  };
}
