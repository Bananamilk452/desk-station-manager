import { AppError, ErrorCode, errorBody, type HealthResponse } from "@desk/shared";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "./context.ts";
import type { Core } from "./core/index.ts";
import { scrubString } from "./core/redact.ts";
import {
  ipAllowlist,
  maintenanceGate,
  originCheck,
  requestContext,
  setupAndAuth,
} from "./http/middleware.ts";
import type { Logger } from "./logger.ts";
import { davRoutes } from "./dav/proxy.ts";
import { accountRoutes, davApiRoutes } from "./routes/accounts.ts";
import { aiActionRoutes, aiPolicyRoutes } from "./routes/ai.ts";
import { agentRoutes } from "./routes/agent.ts";
import { llmRoutes } from "./routes/llm.ts";
import { kdeconnectRoutes } from "./routes/kdeconnect.ts";
import { monitorRoutes } from "./routes/monitor.ts";
import { terminalRoutes, type NodeUpgradeWebSocket } from "./routes/terminal.ts";
import { authRoutes } from "./routes/auth.ts";
import { notificationRoutes } from "./routes/notifications.ts";
import { searchRoutes } from "./routes/search.ts";
import { settingsRoutes } from "./routes/settings.ts";
import { setupRoutes } from "./routes/setup.ts";
import { shareRoutes } from "./routes/shares.ts";
import { versionRoutes } from "./routes/versions.ts";
import { sharePublicRoutes } from "./share/public.ts";
import { hookRoutes } from "./automation/hooks.ts";
import { automationRoutes } from "./routes/automation.ts";
import { captureRoutes } from "./capture/route.ts";
import { shareTargetRoutes } from "./routes/share-targets.ts";
import { tokenRoutes } from "./routes/tokens.ts";
import { backupRoutes } from "./routes/backup.ts";
import { auditRoutes, moduleRoutes, systemRoutes } from "./routes/system.ts";

export interface AppDeps {
  version: string;
  logger: Logger;
  checks: Record<string, () => Promise<boolean>>;
  startedAt?: number;
  /** DB가 필요한 코어 서비스. 없으면 /api/health 외의 API는 503 */
  core?: Core;
}

function healthRoute(deps: AppDeps) {
  const startedAt = deps.startedAt ?? Date.now();
  return new Hono<AppEnv>().get("/health", async (c) => {
    const entries = await Promise.all(
      Object.entries(deps.checks).map(
        async ([name, check]) =>
          [name, (await check().catch(() => false)) ? "ok" : "down"] as const,
      ),
    );
    const checks = Object.fromEntries(entries);
    const allOk = entries.every(([, s]) => s === "ok");
    const body: HealthResponse = {
      status: allOk ? "ok" : "degraded",
      version: deps.version,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      checks,
    };
    return c.json(body, allOk ? 200 : 503);
  });
}

/** 전체 API 라우트. 체이닝으로 정의해 AppType을 유지한다 (SPEC 5.1). */
function apiRoutes(deps: AppDeps, core: Core, upgradeWebSocket: NodeUpgradeWebSocket) {
  return new Hono<AppEnv>().route(
    "/api",
    healthRoute(deps)
      .route("/system", systemRoutes(core, deps.version))
      .route("/setup", setupRoutes(core))
      .route("/auth", authRoutes(core))
      .route("/settings", settingsRoutes(core))
      .route("/notifications", notificationRoutes(core))
      .route("/modules", moduleRoutes(core))
      .route("/audit", auditRoutes(core))
      .route("/accounts", accountRoutes(core))
      .route("/dav", davApiRoutes(core))
      .route("/search", searchRoutes(core))
      .route("/llm", llmRoutes(core))
      .route("/agent", agentRoutes(core))
      .route("/terminal", terminalRoutes(core, upgradeWebSocket))
      .route("/monitor", monitorRoutes(core))
      .route("/kdeconnect", kdeconnectRoutes(core))
      .route("/ai-actions", aiActionRoutes(core))
      .route("/ai-policies", aiPolicyRoutes(core))
      .route("/versions", versionRoutes(core))
      .route("/shares", shareRoutes(core))
      .route("/automation", automationRoutes(core))
      .route("/share-targets", shareTargetRoutes(core))
      .route("/tokens", tokenRoutes(core))
      .route("/backup", backupRoutes(core)),
  );
}

export function createApp(deps: AppDeps): Hono<AppEnv> {
  return createAppWithWs(deps).app;
}

/** 앱 + WebSocket 연결 함수 (터미널 WS, T7.3). 서버를 띄운 뒤 `injectWebSocket(server)`를 부른다 */
export function createAppWithWs(deps: AppDeps): {
  app: Hono<AppEnv>;
  injectWebSocket: ReturnType<typeof createNodeWebSocket>["injectWebSocket"];
} {
  const core = deps.core;
  const app = new Hono<AppEnv>();
  const nodeWs = createNodeWebSocket({ app });
  app.use(
    "*",
    requestContext({
      trustProxy: core?.config.trustProxy ?? false,
      fallbackIp: core?.config.fallbackIp,
    }),
  );

  if (core === undefined) {
    // DB 없이 뜬 경우 (테스트, 장애): 상태 확인만 연다.
    app.route("/api", healthRoute(deps));
    app.use("/api/*", () => {
      throw new AppError(ErrorCode.Unavailable, "서비스가 준비되지 않았습니다");
    });
  } else {
    app.use("*", ipAllowlist(core));
    // 유지보수 모드 (T14.8): 전체 복원 중에는 웹 화면(안내)과 상태 확인만 연다
    app.use("*", maintenanceGate(core));
    // 폰 동기화용 DAV (T3.11). 웹 세션이 아니라 앱 비밀번호로 인증한다.
    app.route(
      "/",
      davRoutes({
        radicaleUrl: core.config.radicaleUrl,
        passwords: core.davPasswords,
        logger: core.logger.child({ svc: "dav" }),
        onAuthFailure: (ip, count) => {
          if (count !== 10) return;
          void core.notifications
            .notify({
              category: "security.login_failed",
              title: "DAV 로그인 실패가 이어지고 있습니다",
              body: `${ip ?? "알 수 없는 IP"}에서 앱 비밀번호 실패 ${count}회`,
              severity: "warning",
              tag: "security.dav_failed",
              link: "/app/settings?tab=dav",
            })
            .catch(() => undefined);
          void core.audit.record({
            action: "dav.auth_failed",
            success: false,
            meta: { ip, count },
          });
        },
      }),
    );
    // 공개 공유 경로 (T11.15): 인증 미들웨어(/api/*) 밖. 앱 셸을 싣지 않는 최소 페이지
    app.route("/s", sharePublicRoutes(core));
    // 자동화 웹훅 (T12.5): 규칙별 시크릿으로만 인증한다. 아래 세션/Origin 미들웨어보다 먼저 등록해 그 밖에 둔다
    app.route("/api/hooks", hookRoutes(core));
    // 빠른 메모 (T13.13): 범위가 capture인 API 토큰으로만 인증한다. 웹훅과 같은 이유로 세션/Origin 미들웨어 앞
    app.route("/api/capture", captureRoutes(core));
    // PWA 공유 타깃 (T13.9): Service Worker가 없을 때(설치 직후 등) 공유 POST가 서버에 오면 저장하지 않고 안내로 보낸다
    app.post("/share-target", (c) => c.redirect("/share?status=no-sw", 303));
    app.use("/api/*", originCheck(core));
    app.use("/api/*", setupAndAuth(core));
    app.route("/", apiRoutes(deps, core, nodeWs.upgradeWebSocket));
  }

  app.notFound((c) => {
    if (c.req.path.startsWith("/api/")) {
      return c.json(errorBody(ErrorCode.NotFound, "요청한 API를 찾을 수 없습니다"), 404);
    }
    return c.text("Not Found", 404);
  });

  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json(err.toBody(), err.status);
    }
    if (err instanceof HTTPException) {
      const code = err.status === 401 ? ErrorCode.Unauthorized : ErrorCode.BadRequest;
      return c.json(errorBody(code, scrubString(err.message) || "잘못된 요청입니다"), err.status);
    }
    deps.logger.error({ err, path: c.req.path }, "unhandled error");
    return c.json(errorBody(ErrorCode.Internal, "내부 오류가 발생했습니다"), 500);
  });

  return { app, injectWebSocket: (server) => nodeWs.injectWebSocket(server) };
}

/** 프론트의 `hc<AppType>`에서 사용한다. */
export type AppType = ReturnType<typeof apiRoutes>;
