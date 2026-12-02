import { readFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createDb, pingDb, runMigrations } from "@desk/db";
import { createApp } from "./app.ts";
import { EnvError, loadEnv } from "./env.ts";
import { startJobQueue } from "./jobs/queue.ts";
import { createLogger } from "./logger.ts";
import { webStatic } from "./static.ts";

const VERSION = process.env["npm_package_version"] ?? "0.0.0";

async function main(): Promise<void> {
  const env = loadEnv();
  const logger = createLogger(env.LOG_LEVEL, env.NODE_ENV === "development");

  const dbHandle = createDb(env.DATABASE_URL);
  logger.info("running database migrations");
  await runMigrations(dbHandle.db);

  const queue = await startJobQueue(env.DATABASE_URL, logger);

  const app = createApp({
    version: VERSION,
    logger,
    checks: {
      db: () => pingDb(dbHandle.pool),
      queue: () => Promise.resolve(queue.isReady()),
    },
  });

  const webDist = env.WEB_DIST_DIR ?? fileURLToPath(new URL("../../web/dist", import.meta.url));
  const staticMiddleware = webStatic(webDist);
  if (staticMiddleware) {
    app.use("*", staticMiddleware);
  } else {
    logger.warn({ webDist }, "web dist not found; serving API only");
  }

  const tls = env.TLS_CERT !== undefined && env.TLS_KEY !== undefined;
  const server = serve(
    {
      fetch: app.fetch,
      hostname: env.HOST,
      port: env.PORT,
      ...(tls
        ? {
            createServer: createHttpsServer,
            serverOptions: {
              cert: readFileSync(env.TLS_CERT ?? ""),
              key: readFileSync(env.TLS_KEY ?? ""),
            },
          }
        : {}),
    },
    (info) => {
      logger.info(
        { port: info.port, tls, publicOrigin: env.PUBLIC_ORIGIN ?? null },
        "gateway listening",
      );
    },
  );

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "shutting down");
    server.close();
    await queue.stop().catch((err: unknown) => logger.error({ err }, "queue stop failed"));
    await dbHandle.close().catch((err: unknown) => logger.error({ err }, "db close failed"));
    process.exit(0);
  };
  process.once("SIGTERM", (s) => void shutdown(s));
  process.once("SIGINT", (s) => void shutdown(s));
}

main().catch((err: unknown) => {
  if (err instanceof EnvError) {
    console.error(err.message);
  } else {
    console.error("gateway failed to start", err);
  }
  process.exit(1);
});
