// `docker compose exec gateway pnpm cli <command>` 진입점.
import { createDb } from "@desk/db";
import { loadEnv } from "../env.ts";
import {
  listDumps,
  maintenanceOff,
  restoreDump,
  runBackupAndWait,
  writeUpgradeReport,
} from "./backup.ts";
import { enqueueReindex, parseReindexArgs } from "./reindex.ts";
import { CliError, resetPassword } from "./reset-password.ts";

interface Command {
  description: string;
  run: (args: string[]) => Promise<void>;
}

/** 터미널이면 입력을 화면에 보이지 않게 읽고, 파이프면 한 줄을 읽는다 (--password-stdin). */
async function readSecret(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const chunk of stdin)
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    return Buffer.concat(chunks).toString("utf8").split(/\r?\n/)[0] ?? "";
  }
  process.stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const onData = (key: string) => {
      for (const ch of key) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          resolve(value);
          return;
        }
        if (ch === "\u0003") {
          stdin.setRawMode(false);
          reject(new CliError("취소했습니다"));
          return;
        }
        if (ch === "\u007f" || ch === "\b") value = Array.from(value).slice(0, -1).join("");
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

const commands: Record<string, Command> = {
  backup: {
    description:
      "실행 중인 gateway에 전체 백업을 시키고 끝까지 기다린다 (인자: [--trigger pre_upgrade|cli] [--timeout <분>])",
    run: async (args) => {
      const env = loadEnv();
      await runBackupAndWait(env.DATABASE_URL, args);
    },
  },
  "upgrade-report": {
    description:
      "업그레이드 결과를 남긴다. 다음 기동 때 알림/감사 로그로 옮긴다 (--status rolled_back|failed|succeeded --from X --to Y)",
    run: async (args) => {
      const env = loadEnv();
      await writeUpgradeReport(env.CONFIG_DIR, args);
    },
  },
  "db-dumps": {
    description: "마이그레이션 전 DB 덤프 목록 (최신 먼저)",
    run: async () => {
      const env = loadEnv();
      for (const f of await listDumps(env.DB_DUMPS_DIR)) console.log(f);
    },
  },
  "db-restore": {
    description:
      "마이그레이션 전 덤프로 DB를 되돌린다 (롤백, gateway를 멈춘 뒤). 인자: <덤프 이름>",
    run: async (args) => {
      const env = loadEnv();
      await restoreDump(env.DATABASE_URL, env.DB_DUMPS_DIR, args[0]);
    },
  },
  maintenance: {
    description: "중단된 복원의 유지보수 표시를 지운다 (인자: off). CLI로 다시 복원한 뒤에 쓴다",
    run: async (args) => {
      if (args[0] !== "off") throw new CliError("사용법: pnpm cli maintenance off");
      const env = loadEnv();
      await maintenanceOff(env.CONFIG_DIR);
    },
  },
  reindex: {
    description:
      "검색 인덱스를 비우고 다시 만든다 (인자: [file|note|mail|event|contact] [--no-clear])",
    run: async (args) => {
      const env = loadEnv();
      if (env.MEILI_URL === undefined) throw new CliError("MEILI_URL이 설정되지 않았습니다");
      const opts = parseReindexArgs(args);
      const jobId = await enqueueReindex(env.DATABASE_URL, opts);
      console.log(
        `재인덱싱을 작업 큐에 넣었습니다 (job ${jobId}, 대상: ${opts.source ?? "전체"}). 진행은 설정 > 검색에서 봅니다.`,
      );
    },
  },
  "reset-password": {
    description: "웹 로그인 패스워드를 재설정하고 모든 세션을 로그아웃한다",
    run: async () => {
      const env = loadEnv();
      const password = await readSecret("새 패스워드 (12자 이상): ");
      if (process.stdin.isTTY) {
        const again = await readSecret("한 번 더: ");
        if (again !== password) throw new CliError("두 입력이 다릅니다");
      }
      const handle = createDb(env.DATABASE_URL, { max: 1 });
      try {
        const { revokedSessions } = await resetPassword(handle.db, password);
        console.log(`패스워드를 바꿨습니다. 로그아웃된 세션: ${revokedSessions}개`);
      } finally {
        await handle.close();
      }
    },
  },
};

async function run(argv: string[]): Promise<number> {
  const [name, ...args] = argv;
  const command = name === undefined ? undefined : commands[name];
  if (command === undefined) {
    console.log("사용법: pnpm cli <command>\n\n명령:");
    for (const [key, c] of Object.entries(commands)) console.log(`  ${key}  ${c.description}`);
    return name === undefined ? 0 : 1;
  }
  try {
    await command.run(args);
    return 0;
  } catch (err) {
    console.error(err instanceof CliError ? err.message : err);
    return 1;
  }
}

process.exitCode = await run(process.argv.slice(2));
