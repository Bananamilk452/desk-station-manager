import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestDatabase, type TestDatabase } from "@desk/db/testing";
import type { ServerModule } from "@desk/module-sdk/server";
import type { SearchEngine } from "@desk/search";
import { pino } from "pino";
import { createApp } from "../app.ts";
import { LoginLimiter } from "../auth/rate-limit.ts";
import type { WebAuthnAdapter } from "../auth/webauthn.ts";
import { createSecretBox } from "../core/crypto/secretbox.ts";
import { createCore, type Core } from "../core/index.ts";
import { createInlineJobRunner, type InlineJobRunner } from "../jobs/queue.ts";
import { DEFAULT_OAUTH_ENDPOINTS, type OAuthEndpoints } from "../accounts/oauth.ts";
import type { DockerClient } from "../monitor/docker.ts";
import type { PushSender } from "../notifications/service.ts";
import type { KdeconnectClient } from "../kdeconnect/client.ts";
import type { TerminalClient } from "../terminal/client.ts";
import type { SourceId } from "@desk/backup/contract";
import type { Poster } from "../automation/outbound.ts";
import type { BackupClient } from "../backup/client.ts";

// gateway 통합 테스트 도구: 빈 DB + 코어 + 앱 + 쿠키를 기억하는 클라이언트.

export const ORIGIN = "http://localhost:8080";

/** clientDataJSON/signature 값이 "valid"면 통과시키는 가짜 WebAuthn */
export function fakeWebAuthn(): WebAuthnAdapter & { lastChallenge: () => string } {
  let last = "";
  const challenge = () => {
    last = randomBytes(16).toString("base64url");
    return last;
  };
  return {
    lastChallenge: () => last,
    generateRegistrationOptions: (opts) =>
      Promise.resolve({
        challenge: challenge(),
        rp: { name: opts.rpName, id: opts.rpID },
        user: { id: "dXNlcg", name: opts.userName, displayName: opts.userName },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      }),
    verifyRegistrationResponse: (opts) => {
      const ok = opts.response.response.clientDataJSON === "valid";
      if (!ok) return Promise.resolve({ verified: false });
      return Promise.resolve({
        verified: true,
        registrationInfo: {
          fmt: "none",
          aaguid: "00000000-0000-0000-0000-000000000000",
          credential: {
            id: opts.response.id,
            publicKey: new Uint8Array([1, 2, 3]),
            counter: 0,
            transports: ["internal"],
          },
          credentialType: "public-key",
          attestationObject: new Uint8Array(),
          userVerified: true,
          credentialDeviceType: "multiDevice",
          credentialBackedUp: true,
          origin: typeof opts.expectedOrigin === "string" ? opts.expectedOrigin : "",
        },
      });
    },
    generateAuthenticationOptions: (opts) =>
      Promise.resolve({ challenge: challenge(), rpId: opts.rpID }),
    verifyAuthenticationResponse: (opts) =>
      Promise.resolve({
        verified: opts.response.response.signature === "valid",
        authenticationInfo: {
          credentialID: opts.credential.id,
          newCounter: opts.credential.counter + 1,
          userVerified: true,
          credentialDeviceType: "multiDevice",
          credentialBackedUp: true,
          origin: "",
          rpID: "",
        },
      }),
  };
}

export function fakePush() {
  const sent: Array<{ endpoint: string; payload: string; topic?: string }> = [];
  const statusByEndpoint = new Map<string, number>();
  const sender: PushSender = {
    send: (sub, payload, opts) => {
      sent.push({
        endpoint: sub.endpoint,
        payload,
        ...(opts.topic === undefined ? {} : { topic: opts.topic }),
      });
      return Promise.resolve({ statusCode: statusByEndpoint.get(sub.endpoint) ?? 201 });
    },
  };
  return { sender, sent, statusByEndpoint };
}

export interface Harness {
  tdb: TestDatabase;
  core: Core;
  app: ReturnType<typeof createApp>;
  push: ReturnType<typeof fakePush>;
  /** 즉시 실행 작업 큐 (등록된 일정 확인용) */
  jobs: InlineJobRunner;
  webauthn: ReturnType<typeof fakeWebAuthn>;
  setupToken: string;
  client: (opts?: { ip?: string; origin?: string }) => Client;
  close: () => Promise<void>;
}

export interface Client {
  cookies: Map<string, string>;
  /** 마지막 응답의 Set-Cookie 원문 */
  lastSetCookies: string[];
  req: (
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) => Promise<Response>;
  json: <T = Record<string, unknown>>(
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) => Promise<{ status: number; body: T }>;
}

export async function createHarness(
  opts: {
    modules?: ServerModule[];
    fallbackIp?: string;
    oauthEndpoints?: OAuthEndpoints;
    radicaleUrl?: string;
    fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
    publicOrigin?: string;
    searchEngine?: SearchEngine;
    /** 가짜 Hindsight (6단계 메모리) */
    memoryFetch?: (input: string, init?: RequestInit) => Promise<Response>;
    /** 7단계: 가짜 terminal 서비스 / Docker API */
    terminalClient?: TerminalClient;
    dockerClient?: DockerClient;
    /** 8단계: 가짜 kdeconnect 브리지 (inbox 폴더는 harness가 만든다) */
    kdeconnectClient?: KdeconnectClient;
    /** 14단계: 가짜 backup 서비스와 전체 복원 대상 볼륨, 복원 뒤 종료 훅 */
    backupClient?: BackupClient;
    backupVolumes?: Partial<Record<SourceId, string>>;
    onExit?: () => void;
    /** 자동화 웹훅 보내기 HTTP 요청 (ADR 056) */
    webhookPoster?: Poster;
    /** 에이전트 웹 검색 (ADR 061): SearXNG 주소와 가짜 백엔드 HTTP 요청 */
    searxngUrl?: string;
    webSearchFetch?: (url: string, init: RequestInit) => Promise<Response>;
  } = {},
): Promise<Harness> {
  const url = process.env["TEST_DATABASE_URL"];
  if (url === undefined) throw new Error("TEST_DATABASE_URL is required");
  const tdb = await createTestDatabase(url);
  const configDir = mkdtempSync(join(tmpdir(), "desk-h-"));
  const dataDir = join(configDir, "data");
  const cacheDir = join(configDir, "cache");
  mkdirSync(join(dataDir, "files"), { recursive: true });
  mkdirSync(cacheDir, { recursive: true });
  mkdirSync(join(configDir, "inbox"), { recursive: true });
  mkdirSync(join(configDir, "staging"), { recursive: true });
  const push = fakePush();
  const webauthn = fakeWebAuthn();
  const logger = pino({ level: "silent" });
  const jobs = createInlineJobRunner();
  const masterKeyBytes = new Uint8Array(randomBytes(32));
  const core = await createCore({
    config: {
      envPublicOrigin: opts.publicOrigin ?? null,
      trustProxy: true,
      ipAllowlistOverride: null,
      configDir,
      dataDir,
      cacheDir,
      masterKey: { source: "env", path: null },
      fallbackIp: opts.fallbackIp ?? "127.0.0.1",
      oauthEndpoints: opts.oauthEndpoints ?? DEFAULT_OAUTH_ENDPOINTS,
      radicaleUrl: opts.radicaleUrl ?? null,
      ...(opts.kdeconnectClient === undefined
        ? {}
        : { kdeconnect: { url: null, tokenFile: null, inboxDir: join(configDir, "inbox") } }),
      ...(opts.memoryFetch === undefined
        ? {}
        : { memory: { hindsightUrl: "http://hindsight:8888", keysDir: null } }),
      ...(opts.searxngUrl === undefined ? {} : { webSearch: { searxngUrl: opts.searxngUrl } }),
      backup: {
        url: null,
        tokenFile: null,
        stagingDir: join(configDir, "staging"),
        volumes: opts.backupVolumes ?? {},
        hindsight: false,
        uploadMaxBytes: 10 * 1024 * 1024,
      },
    },
    ...(opts.backupClient === undefined ? {} : { backupClient: opts.backupClient }),
    ...(opts.webhookPoster === undefined ? {} : { webhookPoster: opts.webhookPoster }),
    ...(opts.webSearchFetch === undefined ? {} : { webSearchFetch: opts.webSearchFetch }),
    lifecycle: {
      pauseWorkers: () => Promise.resolve(),
      resumeWorkers: () => Promise.resolve(),
      exit: () => opts.onExit?.(),
    },
    ...(opts.memoryFetch === undefined ? {} : { memoryFetch: opts.memoryFetch }),
    db: tdb.db,
    box: await createSecretBox(masterKeyBytes),
    masterKeyBytes,
    logger,
    jobs,
    modules: opts.modules ?? [],
    webauthn,
    push: push.sender,
    ...(opts.fetchFn === undefined ? {} : { fetchFn: opts.fetchFn }),
    ...(opts.searchEngine === undefined ? {} : { searchEngine: opts.searchEngine }),
    ...(opts.terminalClient === undefined ? {} : { terminalClient: opts.terminalClient }),
    ...(opts.dockerClient === undefined ? {} : { dockerClient: opts.dockerClient }),
    ...(opts.kdeconnectClient === undefined ? {} : { kdeconnectClient: opts.kdeconnectClient }),
    limiter: new LoginLimiter({
      freeFailures: 4,
      baseDelayMs: 60_000,
      maxDelayMs: 600_000,
      maxAttemptsPerWindow: 1000,
      windowMs: 60_000,
      forgetAfterMs: 3_600_000,
    }),
  });
  const setupToken = core.setupToken.issue();
  const app = createApp({ version: "test", logger, core, checks: {} });

  const client = (c: { ip?: string; origin?: string } = {}): Client => {
    const cookies = new Map<string, string>();
    const self: Client = {
      cookies,
      lastSetCookies: [],
      req: async (method, path, body, headers = {}) => {
        const h: Record<string, string> = {
          host: "localhost:8080",
          origin: c.origin ?? ORIGIN,
          "x-forwarded-for": c.ip ?? "127.0.0.1",
          ...headers,
        };
        if (cookies.size > 0) h["cookie"] = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
        if (body !== undefined) h["content-type"] = "application/json";
        const res = await app.request(`${ORIGIN}${path}`, {
          method,
          headers: h,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        self.lastSetCookies = res.headers.getSetCookie();
        for (const sc of self.lastSetCookies) {
          const [pair] = sc.split(";");
          const [name, ...rest] = (pair ?? "").split("=");
          if (name === undefined) continue;
          const value = rest.join("=");
          if (value === "" || /max-age=0/i.test(sc)) cookies.delete(name.trim());
          else cookies.set(name.trim(), value);
        }
        return res;
      },
      json: async (method, path, body, headers) => {
        const res = await self.req(method, path, body, headers);
        const text = await res.text();
        return { status: res.status, body: (text === "" ? {} : JSON.parse(text)) as never };
      },
    };
    return self;
  };

  return {
    tdb,
    core,
    app,
    push,
    jobs,
    webauthn,
    setupToken,
    client,
    close: async () => {
      await tdb.drop();
      rmSync(configDir, { recursive: true, force: true });
    },
  };
}

export const PASSWORD = "correct horse battery staple";

/** 마법사를 끝까지 진행하고 로그인된 클라이언트를 돌려준다 */
export async function completeSetup(h: Harness, client = h.client()) {
  await client.json("POST", "/api/setup/token", { token: h.setupToken });
  await client.json("PUT", "/api/setup/basics", {
    locale: "ko",
    timezone: "Asia/Seoul",
    publicOrigin: null,
  });
  await client.json("POST", "/api/setup/password", { password: PASSWORD });
  const codes = await client.json<{ codes: string[] }>("POST", "/api/setup/recovery-codes");
  const done = await client.json("POST", "/api/setup/complete");
  if (done.status !== 200) throw new Error(`setup failed: ${JSON.stringify(done.body)}`);
  return { client, codes: codes.body.codes };
}

export function regResponse(id: string, valid = true) {
  return {
    id,
    rawId: id,
    type: "public-key",
    response: { clientDataJSON: valid ? "valid" : "bad", attestationObject: "x" },
    clientExtensionResults: {},
  };
}

export function authResponse(id: string, valid = true) {
  return {
    id,
    rawId: id,
    type: "public-key",
    response: { clientDataJSON: "x", authenticatorData: "x", signature: valid ? "valid" : "bad" },
    clientExtensionResults: {},
  };
}
