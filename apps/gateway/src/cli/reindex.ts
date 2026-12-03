import { randomUUID } from "node:crypto";
import { indexSourceSchema, type IndexSource } from "@desk/search";
import { PgBoss } from "pg-boss";
import { REINDEX_JOB } from "../search/service.ts";
import { CliError } from "./reset-password.ts";

// `pnpm cli reindex [source] [--no-clear]` (T5.6): 실행 중인 gateway의 작업 큐에 전체 재인덱싱을 넣는다.
// 인덱스가 손상되거나 원본과 어긋났을 때의 복구 수단이다. 기본은 인덱스를 비우고 다시 만든다.

export function parseReindexArgs(args: string[]): { source: IndexSource | null; force: boolean } {
  let source: IndexSource | null = null;
  let force = true;
  for (const a of args) {
    if (a === "--no-clear") force = false;
    else {
      const parsed = indexSourceSchema.safeParse(a);
      if (!parsed.success)
        throw new CliError(`알 수 없는 소스: ${a.slice(0, 20)} (file, note, mail, event, contact)`);
      source = parsed.data;
    }
  }
  return { source, force };
}

export async function enqueueReindex(
  databaseUrl: string,
  opts: { source: IndexSource | null; force: boolean },
): Promise<string> {
  const boss = new PgBoss({
    connectionString: databaseUrl,
    schema: "pgboss",
    supervise: false,
    schedule: false,
  });
  await boss.start();
  try {
    await boss.createQueue(REINDEX_JOB);
    const jobId = randomUUID();
    await boss.send(REINDEX_JOB, { jobId, source: opts.source, force: opts.force });
    return jobId;
  } finally {
    await boss.stop({ graceful: false });
  }
}
