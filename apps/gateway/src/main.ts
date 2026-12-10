import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createDb, pingDb, runMigrations } from "@desk/db";
import { createAppWithWs } from "./app.ts";
import { createTerminalCallback } from "./terminal/callback.ts";
import { protectSetupToken } from "./auth/setup-token.ts";
import { loadMasterKey, MasterKeyError } from "./core/crypto/master-key.ts";
import { createSecretBox } from "./core/crypto/secretbox.ts";
import { createCore } from "./core/index.ts";
import { registerSecretValue } from "./core/redact.ts";
import { EnvError, loadEnv, oauthEndpointsFromEnv } from "./env.ts";
import { startJobQueue } from "./jobs/queue.ts";
import { createLogger } from "./logger.ts";
import { allowHost, createLlmProxy } from "./llm/proxy.ts";
import { installedModules } from "./modules/installed.ts";
import { tlsServerOptions } from "./server-options.ts";
import { webStatic } from "./static.ts";
import path from "node:path";
import { readJournal } from "./backup/manifest.ts";
import { preMigrateDump } from "./upgrade/pre-migrate.ts";
import { APP_VERSION } from "./version.ts";

const VERSION = APP_VERSION;

async function main(): Promise<void> {
  const env = loadEnv();
  const logger = createLogger(env.LOG_LEVEL, env.NODE_ENV === "development");

  const masterKey = loadMasterKey({
    envValue: env.MASTER_KEY,
    secretFile: env.MASTER_KEY_FILE,
    configDir: env.CONFIG_DIR,
  });
  registerSecretValue(Buffer.from(masterKey.key).toString("base64"));
  if (masterKey.source === "generated") {
    logger.warn(
      { path: masterKey.path },
      "generated a new master key. Back up this file: secrets cannot be recovered without it",
    );
  } else {
    logger.info({ source: masterKey.source }, "master key loaded");
  }

  const dbHandle = createDb(env.DATABASE_URL);
  // T14.12: 적용할 마이그레이션이 있으면 먼저 덤프한다. 실패하면 마이그레이션하지 않고 멈춘다 (ADR 055)
  if (env.PRE_MIGRATE_DUMP) {
    const r = await preMigrateDump({
      pool: dbHandle.pool,
      journal: readJournal(),
      databaseUrl: env.DATABASE_URL,
      dumpsDir: env.DB_DUMPS_DIR,
      configDir: env.CONFIG_DIR,
      nextVersion: VERSION,
      keep: env.PRE_MIGRATE_KEEP,
    }).catch((err: unknown) => {
      logger.fatal(
        { err: err instanceof Error ? err.message : String(err) },
        "pre-migration dump failed; refusing to migrate",
      );
      throw new EnvError(
        "마이그레이션 전 DB 덤프에 실패해 기동을 멈춥니다 (DB_DUMPS_DIR 권한과 pg_dump를 확인하세요)",
      );
    });
    if (r.dumped !== null)
      logger.warn(
        { dump: r.dumped, pending: r.pending, removed: r.removed },
        "pre-migration dump written",
      );
  }
  logger.info("running database migrations");
  await runMigrations(dbHandle.db);

  const queue = await startJobQueue(env.DATABASE_URL, logger);
  const core = await createCore({
    config: {
      envPublicOrigin: env.PUBLIC_ORIGIN ?? null,
      trustProxy: env.TRUST_PROXY,
      ipAllowlistOverride: env.IP_ALLOWLIST ?? null,
      configDir: env.CONFIG_DIR,
      dataDir: env.DATA_DIR,
      cacheDir: env.CACHE_DIR,
      ...(env.VERSIONS_DIR === undefined ? {} : { versionsDir: env.VERSIONS_DIR }),
      presetSetupToken: env.DESK_SETUP_TOKEN,
      masterKey: { source: masterKey.source, path: masterKey.path ?? null },
      pushSubject: env.PUSH_SUBJECT,
      oauthEndpoints: oauthEndpointsFromEnv(env),
      radicaleUrl: env.RADICALE_URL ?? null,
      search: {
        meiliUrl: env.MEILI_URL ?? null,
        masterKey: env.MEILI_MASTER_KEY ?? null,
        keyFile: env.MEILI_KEY_FILE ?? null,
      },
      memory: { hindsightUrl: env.HINDSIGHT_URL ?? null, keysDir: env.MEMORY_KEYS_DIR ?? null },
      docrunner: {
        url: env.DOCRUNNER_URL ?? null,
        tokenFile: env.DOCRUNNER_TOKEN_FILE ?? null,
        scratchDir: env.DOCRUNNER_SCRATCH_DIR,
      },
      webSearch: { searxngUrl: env.SEARXNG_URL ?? null },
      allowInternalHosts: env.LLM_ALLOW_INTERNAL_HOSTS ?? [],
      terminal: { url: env.TERMINAL_URL ?? null, tokenFile: env.TERMINAL_TOKEN_FILE ?? null },
      monitor: {
        dockerProxyUrl: env.DOCKER_PROXY_URL ?? null,
        project: env.MONITOR_COMPOSE_PROJECT,
      },
      kdeconnect: {
        url: env.KDECONNECT_URL ?? null,
        tokenFile: env.KDECONNECT_TOKEN_FILE ?? null,
        inboxDir: env.KDECONNECT_INBOX_DIR ?? null,
      },
      backup: {
        url: env.BACKUP_URL ?? null,
        tokenFile: env.BACKUP_TOKEN_FILE ?? null,
        stagingDir: env.BACKUP_STAGING_DIR,
        volumes: {
          config: env.CONFIG_DIR,
          files: path.join(env.DATA_DIR, "files"),
          mail: path.join(env.DATA_DIR, "mail"),
          versions: env.VERSIONS_DIR ?? path.join(env.DATA_DIR, "versions"),
          ...(env.DAV_DATA_DIR === undefined ? {} : { dav: env.DAV_DATA_DIR }),
          ...(env.TERMINAL_HOME_DIR === undefined
            ? {}
            : { "terminal-home": env.TERMINAL_HOME_DIR }),
          ...(env.KDECONNECT_STATE_DIR === undefined
            ? {}
            : { "kdeconnect-state": env.KDECONNECT_STATE_DIR }),
        },
        hindsight: env.HINDSIGHT_URL !== undefined,
        uploadMaxBytes: Math.round(env.BACKUP_UPLOAD_MAX_GB * 1024 ** 3),
      },
      ...(env.DESK_RELEASE_REPO === undefined ? {} : { releaseRepo: env.DESK_RELEASE_REPO }),
    },
    db: dbHandle.db,
    box: await createSecretBox(masterKey.key),
    logger,
    jobs: queue,
    modules: installedModules,
    masterKeyBytes: masterKey.key,
    lifecycle: {
      pauseWorkers: () => queue.pause(),
      resumeWorkers: () => queue.resume(),
      // 전체 복원 뒤: compose(restart: unless-stopped)가 다시 띄운다. 새 기동이 복원한 config/DB로 시작한다
      exit: () => {
        logger.warn("restarting after full restore");
        void queue
          .stop()
          .catch(() => undefined)
          .finally(() => {
            void dbHandle.close().finally(() => process.exit(0));
          });
      },
    },
  });

  if (!(await core.owner.isInstalled())) {
    const token = core.setupToken.issue();
    // 설정 토큰은 여기서 한 번만 출력하고, 이후 로그에서는 가린다 (T1.6).
    process.stdout.write(
      [
        "",
        "============================================================",
        " Desk Station 설치 마법사 / setup wizard",
        ` 설정 토큰(setup token): ${token}`,
        ` 같은 값이 ${env.CONFIG_DIR}/setup-token 에도 있습니다.`,
        "============================================================",
        "",
      ].join("\n"),
    );
    protectSetupToken(token);
  }

  const { app, injectWebSocket } = createAppWithWs({
    version: VERSION,
    logger,
    core,
    checks: {
      db: () => pingDb(dbHandle.pool),
      queue: () => Promise.resolve(queue.isReady()),
      // T5.11: 검색 엔진을 설정했으면 상태 확인에 넣는다
      ...(core.search.configured ? { search: () => core.search.check() } : {}),
    },
  });

  const webDist = env.WEB_DIST_DIR ?? fileURLToPath(new URL("../../web/dist", import.meta.url));
  const staticMiddleware = webStatic(webDist);
  if (staticMiddleware) {
    app.use("*", staticMiddleware);
  } else {
    logger.warn({ webDist }, "web dist not found; serving API only");
  }

  const tls = tlsServerOptions(env);
  const server = serve({ fetch: app.fetch, hostname: env.HOST, port: env.PORT, ...tls }, (info) => {
    logger.info(
      {
        port: info.port,
        tls: tls !== null,
        publicOrigin: env.PUBLIC_ORIGIN ?? null,
        modules: installedModules.map((m) => m.manifest.id),
      },
      "gateway listening",
    );
  });
  // 터미널 WS (T7.3): 업그레이드 요청도 같은 미들웨어(IP allowlist, 세션)를 거친다
  injectWebSocket(server);

  // T7.13: terminal → gateway 내부 콜백 (stdio MCP 실행 정보). terminal 네트워크에서만 닿게 한다
  const terminalToken = core.terminalToken;
  const callbackServer =
    terminalToken === null
      ? null
      : serve(
          {
            fetch: createTerminalCallback({
              token: () => terminalToken,
              stdioSpec: (id) => core.mcp.stdioSpec(id),
              logger: logger.child({ svc: "terminal-callback" }),
              ...(env.TERMINAL_ALLOWED_HOST === undefined
                ? {}
                : { allowRemote: allowHost(env.TERMINAL_ALLOWED_HOST) }),
            }).fetch,
            hostname: env.HOST,
            port: env.TERMINAL_CALLBACK_PORT,
          },
          (info) => logger.info({ port: info.port }, "terminal callback listening"),
        );

  // T6.48: Hindsight 전용 내부 LLM 프록시. compose에서 이 포트는 공개하지 않고 memory 네트워크에서만 닿는다.
  const proxyToken = core.llmProxyToken;
  const proxyServer =
    proxyToken === null
      ? null
      : serve(
          {
            fetch: createLlmProxy({
              llm: core.llm,
              token: () => proxyToken,
              logger: logger.child({ svc: "llm-proxy" }),
              ...(env.LLM_PROXY_ALLOWED_HOST === undefined
                ? {}
                : { allowRemote: allowHost(env.LLM_PROXY_ALLOWED_HOST) }),
            }).fetch,
            hostname: env.HOST,
            port: env.LLM_PROXY_PORT,
          },
          (info) => logger.info({ port: info.port }, "internal llm proxy listening"),
        );

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "shutting down");
    server.close();
    proxyServer?.close();
    callbackServer?.close();
    core.terminal.closeAll();
    core.kdeconnect.stop();
    await core.mcp.closeAll().catch(() => undefined);
    core.search.stop();
    core.versions.stop();
    await core.modules.stop();
    await queue.stop().catch((err: unknown) => logger.error({ err }, "queue stop failed"));
    await dbHandle.close().catch((err: unknown) => logger.error({ err }, "db close failed"));
    process.exit(0);
  };
  process.once("SIGTERM", (s) => void shutdown(s));
  process.once("SIGINT", (s) => void shutdown(s));
}

main().catch((err: unknown) => {
  if (err instanceof EnvError || err instanceof MasterKeyError) {
    console.error(err.message);
  } else {
    console.error("gateway failed to start", err);
  }
  process.exit(1);
});
