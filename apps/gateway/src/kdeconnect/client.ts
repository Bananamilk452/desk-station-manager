import {
  kdeBridgeEventSchema,
  kdeBridgeStatusSchema,
  kdeContactsSchema,
  kdeNotificationSchema,
  kdeSmsMessageSchema,
  type KdeBridgeEvent,
  type KdeBridgeStatus,
  type KdeContacts,
  type KdeNotification,
  type KdeSmsMessage,
} from "@desk/shared";
import { WebSocket } from "ws";
import { z } from "zod";

// kdeconnect 브리지 클라이언트 (T8.4, ADR 040). 내부 토큰(Bearer)으로 부르고 응답은 전부 zod로 검증한다.
// 토큰 값은 오류 메시지에 넣지 않는다.

export class KdeBridgeError extends Error {
  override name = "KdeBridgeError";
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type PairAction = "request" | "accept" | "reject" | "unpair";

export type KdeHealth = { ok: true } | { ok: false; reason: string };

const UNREACHABLE = "kdeconnect 서비스에 연결할 수 없습니다";

function errorCode(err: unknown): string | null {
  for (let e: unknown = err, i = 0; e !== null && typeof e === "object" && i < 4; i++) {
    if ("name" in e && (e.name === "TimeoutError" || e.name === "AbortError")) return "TIMEOUT";
    if ("code" in e && typeof e.code === "string" && /^E[A-Z_]+$/.test(e.code)) return e.code;
    e = "cause" in e ? e.cause : null;
  }
  return null;
}

/** 브리지에 닿지 못한 이유를 사용자에게 보일 문장으로 (원인 코드 포함, 주소/토큰은 넣지 않는다) */
export function describeBridgeFailure(err: unknown): string {
  const code = errorCode(err);
  switch (code) {
    case "ECONNREFUSED":
      return "브리지 연결 거부 (ECONNREFUSED). tailscale 컨테이너가 다시 시작된 뒤라면 kdeconnect가 옛 네트워크에 남았을 수 있습니다: docker compose up -d --force-recreate kdeconnect";
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return `tailscale 컨테이너를 찾을 수 없음 (${code}). phone 프로필이 꺼져 있거나 tailscale이 다시 시작하는 중입니다 (docker compose logs tailscale)`;
    case "TIMEOUT":
      return "브리지 응답 시간 초과. kdeconnect 컨테이너 상태를 확인하세요";
    case null:
      return UNREACHABLE;
    default:
      return `${UNREACHABLE} (${code})`;
  }
}

export interface KdeconnectClient {
  health: () => Promise<KdeHealth>;
  status: () => Promise<KdeBridgeStatus>;
  setAddresses: (addresses: string[]) => Promise<void>;
  setName: (name: string) => Promise<void>;
  refresh: () => Promise<void>;
  pair: (id: string, action: PairAction) => Promise<void>;
  ping: (id: string, message: string | null) => Promise<void>;
  notifications: (id: string) => Promise<KdeNotification[]>;
  dismiss: (id: string, notificationId: string) => Promise<void>;
  share: (id: string, path: string) => Promise<{ name: string; size: number }>;
  sendClipboard: (id: string, text: string) => Promise<void>;
  contacts: (id: string) => Promise<KdeContacts>;
  smsConversations: (id: string) => Promise<KdeSmsMessage[]>;
  smsThread: (id: string, threadId: number, limit: number) => Promise<KdeSmsMessage[]>;
  sendSms: (id: string, addresses: string[], text: string) => Promise<void>;
  /** 이벤트 WS. 끊기면 다시 붙는다. 돌려준 함수로 멈춘다 */
  events: (handlers: {
    onEvent: (e: KdeBridgeEvent) => void;
    onState?: (connected: boolean) => void;
  }) => () => void;
}

const okSchema = z.object({ ok: z.literal(true) });
const smsList = z.object({ items: z.array(kdeSmsMessageSchema).max(1000) });
const dev = (id: string) => `/devices/${encodeURIComponent(id)}`;

export function createKdeconnectClient(cfg: {
  url: string;
  token: () => string | null;
  fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
  /** 테스트용 WS 생성 */
  openWs?: (url: string, headers: Record<string, string>) => WebSocket;
}): KdeconnectClient {
  const base = cfg.url.replace(/\/+$/, "");
  const f = cfg.fetchFn ?? fetch;
  const auth = () => {
    const t = cfg.token();
    if (t === null) throw new KdeBridgeError(503, "kdeconnect 토큰이 없습니다");
    return { authorization: `Bearer ${t}` };
  };

  async function req<T>(
    method: string,
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
    timeoutMs = 10_000,
  ): Promise<T> {
    let res: Response;
    try {
      res = await f(`${base}${path}`, {
        method,
        headers: {
          ...auth(),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err instanceof KdeBridgeError) throw err;
      throw new KdeBridgeError(503, describeBridgeFailure(err));
    }
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const msg =
        data !== null &&
        typeof data === "object" &&
        "error" in data &&
        typeof data.error === "string"
          ? data.error.slice(0, 200)
          : `HTTP ${res.status}`;
      throw new KdeBridgeError(res.status, msg);
    }
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new KdeBridgeError(502, "kdeconnect 응답 형식 오류");
    return parsed.data;
  }

  return {
    health: async () => {
      let res: Response;
      try {
        res = await f(`${base}/health`, { signal: AbortSignal.timeout(3000) });
      } catch (err) {
        return { ok: false, reason: describeBridgeFailure(err) };
      }
      if (!res.ok) return { ok: false, reason: `kdeconnect 브리지 오류 (HTTP ${res.status})` };
      const j: unknown = await res.json().catch(() => null);
      return typeof j === "object" && j !== null && "daemon" in j && j.daemon === true
        ? { ok: true }
        : { ok: false, reason: "kdeconnectd가 아직 시작되지 않았습니다" };
    },
    status: () => req("GET", "/status", kdeBridgeStatusSchema),
    setAddresses: async (addresses) => {
      await req("PUT", "/addresses", okSchema, { addresses });
    },
    setName: async (name) => {
      await req("PUT", "/name", okSchema, { name });
    },
    refresh: async () => {
      await req("POST", "/refresh", okSchema, {});
    },
    pair: async (id, action) => {
      await req("POST", `${dev(id)}/pair`, okSchema, { action });
    },
    ping: async (id, message) => {
      await req("POST", `${dev(id)}/ping`, okSchema, { message });
    },
    notifications: async (id) =>
      (
        await req(
          "GET",
          `${dev(id)}/notifications`,
          z.object({ items: z.array(kdeNotificationSchema).max(500) }),
        )
      ).items,
    dismiss: async (id, nid) => {
      await req(
        "POST",
        `${dev(id)}/notifications/${encodeURIComponent(nid)}/dismiss`,
        okSchema,
        {},
      );
    },
    share: (id, path) =>
      req("POST", `${dev(id)}/share`, z.object({ name: z.string(), size: z.number() }), { path }),
    sendClipboard: async (id, text) => {
      await req("POST", `${dev(id)}/clipboard`, okSchema, { text });
    },
    contacts: (id) => req("POST", `${dev(id)}/contacts`, kdeContactsSchema, {}, 30_000),
    smsConversations: async (id) =>
      (await req("GET", `${dev(id)}/sms`, smsList, undefined, 15_000)).items,
    smsThread: async (id, threadId, limit) =>
      (await req("GET", `${dev(id)}/sms/${threadId}?limit=${limit}`, smsList, undefined, 15_000))
        .items,
    sendSms: async (id, addresses, text) => {
      await req("POST", `${dev(id)}/sms`, okSchema, { addresses, text });
    },
    events: ({ onEvent, onState }) => {
      let stopped = false;
      let ws: WebSocket | null = null;
      let retry = 0;
      let timer: NodeJS.Timeout | null = null;
      const connect = () => {
        if (stopped) return;
        let headers: Record<string, string>;
        try {
          headers = auth();
        } catch {
          schedule();
          return;
        }
        const url = `${base.replace(/^http/, "ws")}/events`;
        const sock =
          cfg.openWs?.(url, headers) ??
          new WebSocket(url, {
            headers,
            handshakeTimeout: 10_000,
            maxPayload: 2 * 1024 * 1024,
            followRedirects: false,
          });
        ws = sock;
        sock.on("open", () => {
          retry = 0;
          onState?.(true);
        });
        sock.on("message", (data: Buffer, isBinary: boolean) => {
          if (isBinary) return;
          let raw: unknown;
          try {
            raw = JSON.parse(data.toString("utf8"));
          } catch {
            return;
          }
          const e = kdeBridgeEventSchema.safeParse(raw);
          if (e.success) onEvent(e.data);
        });
        sock.on("error", () => undefined);
        sock.on("close", () => {
          if (ws === sock) ws = null;
          onState?.(false);
          schedule();
        });
      };
      const schedule = () => {
        if (stopped) return;
        retry++;
        timer = setTimeout(connect, Math.min(30_000, 1000 * 2 ** Math.min(retry, 5)));
        timer.unref();
      };
      connect();
      return () => {
        stopped = true;
        if (timer !== null) clearTimeout(timer);
        ws?.close();
      };
    },
  };
}
