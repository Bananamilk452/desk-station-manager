import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import {
  isTailnetAddress,
  KDE_DEVICE_ID,
  KDE_NOTIFICATION_ID,
  phoneAddressSchema,
  smsSendSchema,
} from "@desk/shared";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";
import { BridgeError, type KdeBridge } from "./kde.ts";

// kdeconnect 브리지 HTTP/WS 서버 (T8.4, ADR 040) 🔒
// 이 컨테이너는 tailscale 컨테이너와 네트워크를 공유한다(network_mode: service:tailscale). 그래서 포트가 tailnet에서도 보인다.
// 1) gateway 내부 토큰(Bearer, 상수 시간 비교)이 없으면 거부 (/health만 예외)
// 2) tailnet 주소(100.64/10, fd7a:115c:a1e0::/48)에서 온 연결이나 tailnet 주소로 들어온 연결은 토큰 확인 전에 끊는다

export function bearerMatches(header: string | undefined, token: string): boolean {
  if (header === undefined) return false;
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (m === null) return false;
  const a = Buffer.from(m[1] ?? "");
  const b = Buffer.from(token);
  if (a.length !== b.length) {
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

/** tailnet 쪽에서 들어온 연결인가 (원격 주소 또는 받은 로컬 주소가 tailnet) */
export function fromTailnet(remote: string | undefined, local: string | undefined): boolean {
  return (
    (remote !== undefined && isTailnetAddress(remote)) ||
    (local !== undefined && isTailnetAddress(local))
  );
}

const MAX_BODY = 64 * 1024;

const addressesBody = z.object({ addresses: z.array(phoneAddressSchema).max(8) });
const nameBody = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .refine((v) => !/["',;:.!?()[\]<>]/.test(v), "이름에 쓸 수 없는 글자가 있습니다"),
});
const pairBody = z.object({ action: z.enum(["request", "accept", "reject", "unpair"]) });
const pingBody = z.object({ message: z.string().max(200).nullable().default(null) });
const shareBody = z.object({ path: z.string().min(1).max(4096) });
const clipboardBody = z.object({ text: z.string().min(1).max(1_000_000) });

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage, max = MAX_BODY * 16): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(String(c));
    size += b.length;
    if (size > max) throw new BridgeError(413, "too large");
    chunks.push(b);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new BridgeError(400, "invalid json");
  }
}

function parse<T>(schema: z.ZodType<T>, v: unknown): T {
  const r = schema.safeParse(v);
  if (!r.success) throw new BridgeError(400, r.error.issues[0]?.message ?? "invalid request");
  return r.data;
}

export function createBridgeServer(opts: {
  token: string;
  kde: KdeBridge;
  log?: (obj: Record<string, unknown>, msg: string) => void;
}): { server: Server; clients: () => number } {
  const log = opts.log ?? (() => undefined);
  const { kde } = opts;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const sockets = new Set<WebSocket>();

  kde.subscribe((e) => {
    const text = JSON.stringify(e);
    for (const ws of sockets) if (ws.readyState === ws.OPEN) ws.send(text);
  });

  const route = async (req: IncomingMessage, url: URL): Promise<[number, unknown]> => {
    const method = req.method ?? "GET";
    const p = url.pathname;
    if (method === "GET" && p === "/status") return [200, await kde.status()];
    if (method === "PUT" && p === "/addresses") {
      const b = parse(addressesBody, await readJson(req));
      await kde.setAddresses([...new Set(b.addresses)]);
      return [200, { ok: true }];
    }
    if (method === "PUT" && p === "/name") {
      await kde.setName(parse(nameBody, await readJson(req)).name);
      return [200, { ok: true }];
    }
    if (method === "POST" && p === "/refresh") {
      await kde.refresh();
      return [200, { ok: true }];
    }
    const m = /^\/devices\/([^/]+)\/([a-z]+)(?:\/([^/]+)(?:\/([a-z]+))?)?$/.exec(p);
    if (m === null) return [404, { error: "not found" }];
    const id = decodeURIComponent(m[1] ?? "");
    if (!KDE_DEVICE_ID.test(id)) return [400, { error: "기기 ID 형식 오류" }];
    const op = m[2];
    if (method === "POST" && op === "pair" && m[3] === undefined) {
      await kde.pair(id, parse(pairBody, await readJson(req)).action);
      return [200, { ok: true }];
    }
    if (method === "POST" && op === "ping" && m[3] === undefined) {
      await kde.ping(id, parse(pingBody, await readJson(req)).message);
      return [200, { ok: true }];
    }
    if (method === "GET" && op === "notifications" && m[3] === undefined)
      return [200, { items: await kde.notifications(id) }];
    if (method === "POST" && op === "notifications" && m[4] === "dismiss") {
      const nid = m[3] ?? "";
      if (!KDE_NOTIFICATION_ID.test(nid)) return [400, { error: "알림 ID 형식 오류" }];
      await kde.dismiss(id, nid);
      return [200, { ok: true }];
    }
    if (method === "POST" && op === "share" && m[3] === undefined)
      return [200, await kde.share(id, parse(shareBody, await readJson(req)).path)];
    if (method === "POST" && op === "clipboard" && m[3] === undefined) {
      await kde.sendClipboard(id, parse(clipboardBody, await readJson(req, 4 * 1024 * 1024)).text);
      return [200, { ok: true }];
    }
    if (method === "POST" && op === "contacts" && m[3] === undefined)
      return [200, await kde.contacts(id)];
    // 문자 (ADR 041)
    if (method === "GET" && op === "sms" && m[3] === undefined)
      return [200, { items: await kde.smsConversations(id) }];
    if (method === "GET" && op === "sms" && m[3] !== undefined && m[4] === undefined) {
      if (!/^[0-9]{1,18}$/.test(m[3])) return [400, { error: "대화 ID 형식 오류" }];
      const limit = Number(url.searchParams.get("limit") ?? "50");
      return [
        200,
        { items: await kde.smsThread(id, Number(m[3]), Number.isFinite(limit) ? limit : 50) },
      ];
    }
    if (method === "POST" && op === "sms" && m[3] === undefined) {
      const b = parse(smsSendSchema, await readJson(req));
      await kde.sendSms(id, b.addresses, b.text);
      return [200, { ok: true }];
    }
    return [404, { error: "not found" }];
  };

  const server = createServer((req, res) => {
    if (fromTailnet(req.socket.remoteAddress, req.socket.localAddress)) {
      req.socket.destroy();
      return;
    }
    const url = new URL(req.url ?? "/", "http://kdeconnect");
    if (url.pathname === "/health" && req.method === "GET") {
      void kde
        .status()
        .then((s) => json(res, 200, { ok: true, daemon: s.daemon }))
        .catch(() => json(res, 200, { ok: true, daemon: false }));
      return;
    }
    if (!bearerMatches(req.headers.authorization, opts.token)) {
      json(res, 401, { error: "unauthorized" });
      return;
    }
    route(req, url)
      .then(([status, body]) => json(res, status, body))
      .catch((err: unknown) => {
        if (err instanceof BridgeError) return json(res, err.status, { error: err.message });
        log(
          { err: err instanceof Error ? err.message : String(err), path: url.pathname },
          "request failed",
        );
        return json(res, 502, { error: "kdeconnectd 호출 실패" });
      });
  });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => undefined);
    const reject = (status: number, text: string) =>
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if (fromTailnet(req.socket.remoteAddress, req.socket.localAddress)) return socket.destroy();
    if (!bearerMatches(req.headers.authorization, opts.token)) return reject(401, "Unauthorized");
    const url = new URL(req.url ?? "/", "http://kdeconnect");
    if (url.pathname !== "/events") return reject(404, "Not Found");
    if (sockets.size >= 8) return reject(429, "Too Many Requests");
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws);
      log({ clients: sockets.size }, "events client connected");
      ws.on("close", () => sockets.delete(ws));
      ws.on("error", () => sockets.delete(ws));
      ws.send(JSON.stringify({ type: "devices" }));
    });
    return undefined;
  });

  return { server, clients: () => sockets.size };
}
