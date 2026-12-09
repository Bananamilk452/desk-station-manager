import { randomUUID } from "node:crypto";
import {
  AppError,
  destinationInputSchema,
  ErrorCode,
  TELEGRAM_CHAT_RE,
  TELEGRAM_TOKEN_RE,
  type AutomationDestination,
  type DestinationKind,
} from "@desk/shared";
import { z } from "zod";
import type { RequestInfo } from "../context.ts";
import type { AuditService } from "../core/audit.ts";
import { registerSecretValue } from "../core/redact.ts";
import type { SecretStore } from "../core/secrets.ts";
import { checkDestinationUrl, MAX_BODY_BYTES, type Poster } from "./outbound.ts";

// 자동화 웹훅 보내기 대상 (ADR 056) 🔒
// - 대상(이름, 종류, URL/토큰, 헤더)은 `secrets`(`automation.destination:<id>`)에 마스터 키로 암호화해 둔다.
// - 만들기/고치기는 재인증 + 감사 로그. 응답에는 가린 주소만 준다.
// - 규칙은 대상 ID만 가리키므로 템플릿/외부 콘텐츠로 보낼 곳을 바꿀 수 없다. 그래서 등록한 대상으로 보내기는
//   알림처럼 자동 실행한다 (external 항상 승인 정책의 예외, ADR 056).
// - 메시지의 외부 콘텐츠가 멘션(@everyone, <!channel>)이나 서식으로 해석되지 않게 막는다.

const KEY_PREFIX = "automation.destination:";
const keyOf = (id: string) => `${KEY_PREFIX}${id}`;

const FORBIDDEN_HEADERS = new Set([
  "host",
  "content-length",
  "content-type",
  "transfer-encoding",
  "connection",
  "upgrade",
  "te",
  "trailer",
  "keep-alive",
  "proxy-authorization",
  "expect",
]);

const storedSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: z.enum(["discord", "slack", "telegram", "json"]),
  allowPrivate: z.boolean(),
  url: z.string().nullable(),
  headers: z.record(z.string(), z.string()),
  botToken: z.string().nullable(),
  chatId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type StoredDestination = z.infer<typeof storedSchema>;

export interface WebhookMessage {
  title?: string | undefined;
  message?: string | undefined;
  link?: string | undefined;
  /** 일반 JSON 대상: 보낼 본문 (없으면 기본 모양) */
  payload?: Record<string, unknown> | undefined;
  /** 기본 JSON 본문에 덧붙이는 출처 */
  meta?: Record<string, unknown> | undefined;
}

export interface MutationInfo {
  reauthed: boolean;
  req: RequestInfo | null;
  sessionId: string | null;
}

export interface DestinationService {
  list: () => Promise<AutomationDestination[]>;
  get: (id: string) => Promise<StoredDestination | null>;
  create: (input: unknown, m: MutationInfo) => Promise<AutomationDestination>;
  update: (id: string, input: unknown, m: MutationInfo) => Promise<AutomationDestination>;
  remove: (id: string, m: MutationInfo) => Promise<void>;
  send: (
    id: string,
    msg: WebhookMessage,
    signal: AbortSignal,
  ) => Promise<{ status: number; destination: StoredDestination }>;
  test: (id: string, m: MutationInfo) => Promise<{ status: number }>;
}

// ── 메시지 모양 (순수 함수) ──

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** Slack mrkdwn 제어 문자(`<!channel>`, `<@U…>`, 링크)를 글자로 바꾼다 */
export const escapeSlack = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function checkLink(link: string | undefined): string | undefined {
  if (link === undefined || link.trim() === "") return undefined;
  let u: URL;
  try {
    u = new URL(link.trim());
  } catch {
    throw new AppError(ErrorCode.ValidationFailed, "링크는 전체 URL이어야 합니다");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:")
    throw new AppError(ErrorCode.ValidationFailed, "링크는 http/https만 쓸 수 있습니다");
  return u.href;
}

export interface BuiltRequest {
  url: string;
  body: string;
  headers: Record<string, string>;
  allowPrivate: boolean;
}

export function buildRequest(dest: StoredDestination, msg: WebhookMessage): BuiltRequest {
  const title = msg.title?.trim() ?? "";
  const message = msg.message?.trim() ?? "";
  const link = checkLink(msg.link);
  if (dest.kind !== "json" && title === "" && message === "")
    throw new AppError(ErrorCode.ValidationFailed, "보낼 제목이나 메시지가 비어 있습니다");
  let body: unknown;
  let url = dest.url ?? "";
  switch (dest.kind) {
    case "discord": {
      // allowed_mentions: 외부 내용 안의 @everyone/@here/역할/사용자 멘션이 울리지 않게
      body =
        title === ""
          ? {
              content: cut(link === undefined ? message : `${message}\n${link}`, 2000),
              allowed_mentions: { parse: [] },
            }
          : {
              embeds: [
                {
                  title: cut(title, 256),
                  ...(message === "" ? {} : { description: cut(message, 4096) }),
                  ...(link === undefined ? {} : { url: link }),
                },
              ],
              allowed_mentions: { parse: [] },
            };
      break;
    }
    case "slack": {
      const lines = [
        ...(title === "" ? [] : [`*${escapeSlack(title)}*`]),
        ...(message === "" ? [] : [escapeSlack(message)]),
        ...(link === undefined ? [] : [escapeSlack(link)]),
      ];
      body = { text: cut(lines.join("\n"), 39_000) };
      break;
    }
    case "telegram": {
      // parse_mode 없이 보낸다 (서식 해석 없음)
      url = `https://api.telegram.org/bot${dest.botToken ?? ""}/sendMessage`;
      body = {
        chat_id: dest.chatId,
        text: cut([title, message, link ?? ""].filter((x) => x !== "").join("\n\n"), 4096),
        disable_web_page_preview: true,
      };
      break;
    }
    case "json": {
      body = msg.payload ?? {
        ...(title === "" ? {} : { title }),
        ...(message === "" ? {} : { message }),
        ...(link === undefined ? {} : { link }),
        ...msg.meta,
      };
      break;
    }
  }
  const text = JSON.stringify(body);
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES)
    throw new AppError(ErrorCode.ValidationFailed, "보낼 본문이 64KB를 넘습니다");
  return {
    url,
    body: text,
    headers: dest.kind === "json" ? dest.headers : {},
    allowPrivate: dest.kind === "telegram" ? false : dest.allowPrivate,
  };
}

/** 응답용으로 가린 주소: 호스트 + 경로 앞부분 */
export function maskTarget(dest: StoredDestination): string {
  if (dest.kind === "telegram") return `chat ${dest.chatId ?? ""}`;
  try {
    const u = new URL(dest.url ?? "");
    const first = u.pathname.split("/").filter(Boolean).slice(0, 2).join("/");
    return `${u.protocol === "http:" ? "http://" : ""}${u.host}/${first}${first === "" ? "" : "/…"}`;
  } catch {
    return "(주소 오류)";
  }
}

export function toView(d: StoredDestination): AutomationDestination {
  return {
    id: d.id,
    name: d.name,
    kind: d.kind,
    allowPrivate: d.allowPrivate,
    target: maskTarget(d),
    headerNames: Object.keys(d.headers),
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  };
}

function checkHeaders(h: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) {
    const name = k.toLowerCase();
    if (FORBIDDEN_HEADERS.has(name))
      throw new AppError(ErrorCode.ValidationFailed, `헤더 '${k}'는 지정할 수 없습니다`);
    if (/[\r\n]/.test(v))
      throw new AppError(ErrorCode.ValidationFailed, `헤더 '${k}' 값에 줄바꿈을 넣을 수 없습니다`);
    out[name] = v;
  }
  return out;
}

/** 입력 + 이전 값 → 저장할 값. 비밀 칸을 비우면 이전 값을 쓴다 (종류가 같을 때만) */
export function mergeInput(
  raw: unknown,
  prev: StoredDestination | null,
  ids: { id: string; now: string },
): StoredDestination {
  const p = destinationInputSchema.safeParse(raw);
  if (!p.success)
    throw new AppError(
      ErrorCode.ValidationFailed,
      p.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join(".") || "입력"}: ${i.message}`)
        .join("; "),
    );
  const i = p.data;
  const same = prev !== null && prev.kind === i.kind ? prev : null;
  const base = {
    id: ids.id,
    name: i.name,
    kind: i.kind,
    createdAt: prev?.createdAt ?? ids.now,
    updatedAt: ids.now,
  };
  if (i.kind === "telegram") {
    const botToken = i.botToken ?? same?.botToken ?? null;
    if (botToken === null || !TELEGRAM_TOKEN_RE.test(botToken))
      throw new AppError(ErrorCode.ValidationFailed, "봇 토큰을 넣어 주세요");
    if (!TELEGRAM_CHAT_RE.test(i.chatId))
      throw new AppError(ErrorCode.ValidationFailed, "chat ID 형식이 아닙니다");
    return { ...base, allowPrivate: false, url: null, headers: {}, botToken, chatId: i.chatId };
  }
  const url = i.url ?? same?.url ?? null;
  if (url === null) throw new AppError(ErrorCode.ValidationFailed, "웹훅 URL을 넣어 주세요");
  const c = checkDestinationUrl(url, { allowPrivate: i.allowPrivate });
  if (!c.ok) throw new AppError(ErrorCode.ValidationFailed, c.reason);
  if ((i.kind === "discord" || i.kind === "slack") && c.url.protocol !== "https:")
    throw new AppError(ErrorCode.ValidationFailed, "Discord/Slack 웹훅은 https 주소입니다");
  return {
    ...base,
    allowPrivate: i.allowPrivate,
    url: c.url.href,
    headers: i.kind === "json" ? checkHeaders(i.headers ?? same?.headers ?? {}) : {},
    botToken: null,
    chatId: null,
  };
}

function registerValues(d: StoredDestination) {
  if (d.url !== null) registerSecretValue(d.url);
  if (d.botToken !== null) registerSecretValue(d.botToken);
  for (const v of Object.values(d.headers)) registerSecretValue(v);
}

function statusError(
  status: number,
  retryAfter: string | null,
  body: string,
  kind: DestinationKind,
): string {
  if (status >= 300 && status < 400) return "리다이렉트 응답은 따라가지 않습니다";
  if (status === 429)
    return `요청 한도를 넘었습니다 (429${retryAfter === null ? "" : `, ${retryAfter}초 뒤 다시`})`;
  // Telegram은 이유를 description으로 준다 (토큰은 들어 있지 않다)
  if (kind === "telegram") {
    try {
      const d = z.object({ description: z.string() }).safeParse(JSON.parse(body));
      if (d.success) return `HTTP ${status}: ${d.data.description.slice(0, 200)}`;
    } catch {
      // 본문이 JSON이 아니면 상태만 쓴다
    }
  }
  if (status === 401 || status === 403) return `인증 실패 (HTTP ${status}). URL/토큰을 확인하세요`;
  if (status === 404) return "대상을 찾을 수 없습니다 (HTTP 404). 웹훅이 지워졌는지 확인하세요";
  return `HTTP ${status}`;
}

function requireReauth(m: MutationInfo) {
  if (!m.reauthed)
    throw new AppError(ErrorCode.ReauthRequired, "보낼 곳을 바꾸려면 본인 확인이 다시 필요합니다");
}

// 감사 로그에는 URL/토큰을 남기지 않는다
const auditMeta = (d: StoredDestination) => ({
  name: d.name,
  kind: d.kind,
  allowPrivate: d.allowPrivate,
  target: maskTarget(d),
});

export function createDestinationService(deps: {
  secrets: SecretStore;
  audit: AuditService;
  poster: Poster;
  now?: () => Date;
}): DestinationService {
  const now = deps.now ?? (() => new Date());

  const get = async (id: string): Promise<StoredDestination | null> => {
    if (!z.uuid().safeParse(id).success) return null;
    const raw = await deps.secrets.get(keyOf(id));
    if (raw === null) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
    const p = storedSchema.safeParse(parsed);
    if (!p.success) return null;
    registerValues(p.data);
    return p.data;
  };
  const must = async (id: string) => {
    const d = await get(id);
    if (d === null) throw new AppError(ErrorCode.NotFound, "보낼 곳을 찾을 수 없습니다");
    return d;
  };
  const save = async (d: StoredDestination) => {
    registerValues(d);
    await deps.secrets.set(keyOf(d.id), JSON.stringify(d));
  };

  const send: DestinationService["send"] = async (id, msg, signal) => {
    const dest = await must(id);
    const req = buildRequest(dest, msg);
    // 저장된 값도 보낼 때마다 다시 검사한다 (DB를 직접 고친 경우 대비)
    const c = checkDestinationUrl(req.url, { allowPrivate: req.allowPrivate });
    if (!c.ok) throw new AppError(ErrorCode.ValidationFailed, c.reason);
    const res = await deps.poster({
      url: c.url,
      body: req.body,
      headers: req.headers,
      allowPrivate: req.allowPrivate,
      signal,
    });
    if (res.status < 200 || res.status >= 300)
      throw new AppError(
        ErrorCode.BadRequest,
        `${dest.name}: ${statusError(res.status, res.retryAfter, res.body, dest.kind)}`,
      );
    return { status: res.status, destination: dest };
  };

  return {
    get,
    list: async () => {
      const keys = await deps.secrets.listKeys(KEY_PREFIX);
      const all = await Promise.all(keys.map((k) => get(k.slice(KEY_PREFIX.length))));
      return all
        .filter((d): d is StoredDestination => d !== null)
        .toSorted((a, b) => a.name.localeCompare(b.name, "ko"))
        .map(toView);
    },
    create: async (input, m) => {
      requireReauth(m);
      const d = mergeInput(input, null, { id: randomUUID(), now: now().toISOString() });
      await save(d);
      await deps.audit.record({
        action: "automation.destination.create",
        target: d.id,
        req: m.req,
        sessionId: m.sessionId,
        meta: auditMeta(d),
      });
      return toView(d);
    },
    update: async (id, input, m) => {
      requireReauth(m);
      const prev = await must(id);
      const d = mergeInput(input, prev, { id, now: now().toISOString() });
      await save(d);
      await deps.audit.record({
        action: "automation.destination.update",
        target: id,
        req: m.req,
        sessionId: m.sessionId,
        meta: { before: auditMeta(prev), after: auditMeta(d) },
      });
      return toView(d);
    },
    remove: async (id, m) => {
      const prev = await must(id);
      await deps.secrets.delete(keyOf(id));
      await deps.audit.record({
        action: "automation.destination.delete",
        target: id,
        req: m.req,
        sessionId: m.sessionId,
        meta: auditMeta(prev),
      });
    },
    send,
    test: async (id, m) => {
      const r = await send(
        id,
        {
          title: "Desk Station 테스트",
          message: "자동화 웹훅 연결을 확인하는 테스트 메시지입니다.",
          meta: { test: true },
        },
        AbortSignal.timeout(15_000),
      );
      await deps.audit.record({
        action: "automation.destination.test",
        target: id,
        req: m.req,
        sessionId: m.sessionId,
        meta: { status: r.status },
      });
      return { status: r.status };
    },
  };
}
