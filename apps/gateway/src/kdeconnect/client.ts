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

export interface KdeconnectClient {
  health: () => Promise<boolean>;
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
      throw new KdeBridgeError(503, "kdeconnect 서비스에 연결할 수 없습니다");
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
      try {
        const res = await f(`${base}/health`, { signal: AbortSignal.timeout(3000) });
        if (!res.ok) return false;
        const j: unknown = await res.json();
        return typeof j === "object" && j !== null && "daemon" in j && j.daemon === true;
      } catch {
        return false;
      }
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
