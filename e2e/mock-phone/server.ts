// 가짜 폰 (8단계 E2E): KDE Connect 프로토콜 v8을 말하는 테스트용 기기 (SPEC 10절 8항: 실제 기기 대신 목).
// 실제 kdeconnectd(services/kdeconnect)가 "폰의 tailnet IP"로 등록한 이 컨테이너에 UDP identity를 보내면
// TCP로 접속해 TLS(우리가 TLS 서버) + identity 교환을 하고, 페어링/배터리/알림/파일/클립보드/연락처/핑 패킷을 주고받는다.
// 테스트는 제어 API(:9200)로 폰 쪽 동작을 일으키고 받은 것을 확인한다. 의존성 없음 (node:24-alpine에서 .ts 그대로 실행).
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
  X509Certificate,
  type KeyObject,
} from "node:crypto";
import { createSocket } from "node:dgram";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect, createServer as createTlsServer, TLSSocket } from "node:tls";

const DEVICE_ID = process.env["PHONE_DEVICE_ID"] ?? "desk_e2e_fake_phone_00000000000001";
const DEVICE_NAME = process.env["PHONE_NAME"] ?? "테스트 폰";
const CONTROL_PORT = Number(process.env["CONTROL_PORT"] ?? "9200");
const UDP_PORT = 1716;

// ── 자체 서명 인증서 (CN = deviceId, KDE Connect 규칙). 외부 도구 없이 DER을 직접 만든다 ──

function derLen(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const tlv = (tag: number, body: Buffer) =>
  Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
const seq = (...p: Buffer[]) => tlv(0x30, Buffer.concat(p));
const set = (...p: Buffer[]) => tlv(0x31, Buffer.concat(p));
function oid(s: string): Buffer {
  const parts = s.split(".").map(Number);
  const out: number[] = [40 * (parts[0] ?? 0) + (parts[1] ?? 0)];
  for (const p of parts.slice(2)) {
    const b: number[] = [p & 0x7f];
    let v = p >> 7;
    while (v > 0) {
      b.unshift((v & 0x7f) | 0x80);
      v >>= 7;
    }
    out.push(...b);
  }
  return tlv(0x06, Buffer.from(out));
}
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, "utf8"));
const p2 = (n: number) => String(n).padStart(2, "0");
function utcTime(d: Date): Buffer {
  const p = p2;
  const s = `${p(d.getUTCFullYear() % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  return tlv(0x17, Buffer.from(s, "ascii"));
}
function positiveInt(b: Buffer): Buffer {
  return tlv(0x02, (b[0] ?? 0) & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
}

function selfSigned(cn: string): { key: string; cert: string; publicKey: KeyObject } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const name = seq(
    set(seq(oid("2.5.4.10"), utf8("KDE"))),
    set(seq(oid("2.5.4.11"), utf8("Kde connect"))),
    set(seq(oid("2.5.4.3"), utf8(cn))),
  );
  const alg = seq(oid("1.2.840.10045.4.3.2"));
  const now = Date.now();
  const tbs = seq(
    tlv(0xa0, positiveInt(Buffer.from([2]))),
    positiveInt(randomBytes(8)),
    alg,
    name,
    seq(utcTime(new Date(now - 365 * 86400_000)), utcTime(new Date(now + 10 * 365 * 86400_000))),
    name,
    publicKey.export({ type: "spki", format: "der" }),
  );
  const sig = sign("sha256", tbs, privateKey);
  const der = seq(tbs, alg, tlv(0x03, Buffer.concat([Buffer.from([0]), sig])));
  const b64 = der.toString("base64").replace(/(.{64})/g, "$1\n");
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }),
    cert: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
    publicKey,
  };
}

const ident = selfSigned(DEVICE_ID);

// ── 패킷 ──

interface Packet {
  id?: number;
  type: string;
  body: Record<string, unknown>;
  payloadSize?: number;
  payloadTransferInfo?: { port?: number };
}

const INCOMING = [
  "kdeconnect.ping",
  "kdeconnect.battery.request",
  "kdeconnect.share.request",
  "kdeconnect.share.request.update",
  "kdeconnect.clipboard",
  "kdeconnect.clipboard.connect",
  "kdeconnect.notification.request",
  "kdeconnect.notification.reply",
  "kdeconnect.notification.action",
  "kdeconnect.contacts.request_all_uids_timestamps",
  "kdeconnect.contacts.request_vcards_by_uid",
  "kdeconnect.sms.request",
  "kdeconnect.sms.request_conversations",
  "kdeconnect.sms.request_conversation",
  "kdeconnect.sms.request_attachment",
];
const OUTGOING = [
  "kdeconnect.ping",
  "kdeconnect.battery",
  "kdeconnect.share.request",
  "kdeconnect.clipboard",
  "kdeconnect.clipboard.connect",
  "kdeconnect.notification",
  "kdeconnect.contacts.response_uids_timestamps",
  "kdeconnect.contacts.response_vcards",
  "kdeconnect.sms.messages",
];

function identityBody(): Record<string, unknown> {
  return {
    deviceId: DEVICE_ID,
    deviceName: DEVICE_NAME,
    deviceType: "phone",
    protocolVersion: 8,
    incomingCapabilities: INCOMING,
    outgoingCapabilities: OUTGOING,
    tcpPort: 1716,
  };
}

const serialize = (p: Packet) => `${JSON.stringify({ id: Date.now(), ...p })}\n`;

// ── 상태 ──

interface SmsMessage {
  _id: number;
  thread_id: number;
  addresses: Array<{ address: string }>;
  body: string;
  date: number;
  type: number;
  read: number;
  event: number;
  sub_id: number;
}

interface ReceivedFile {
  name: string;
  size: number;
  sha256: string;
  text: string;
  at: string;
}

const state = {
  connected: false,
  paired: false,
  peerId: null as string | null,
  peerName: null as string | null,
  peerAddress: null as string | null,
  autoAcceptPairing: true,
  pairTimestamp: null as number | null,
  log: [] as string[],
  received: {
    files: [] as ReceivedFile[],
    clipboard: [] as string[],
    pings: [] as string[],
    dismissed: [] as string[],
    pairRequests: 0,
    sms: [] as Array<{ addresses: string[]; body: string }>,
  },
  /** 안드로이드 SMS 형식 (type 1=받은 문자, 2=보낸 문자) */
  sms: [] as SmsMessage[],
  contacts: [] as Array<{ uid: string; vcard: string; timestamp: number }>,
  battery: { charge: 87, charging: true },
  notifications: new Map<string, { appName: string; title: string; text: string }>(),
};
let link: TLSSocket | null = null;
let peerCertDer: Buffer | null = null;

function log(msg: string) {
  const line = `${new Date().toISOString()} ${msg}`;
  state.log.push(line);
  if (state.log.length > 200) state.log.shift();
  process.stdout.write(`${line}\n`);
}

function send(p: Packet): boolean {
  if (link === null || link.destroyed) return false;
  link.write(serialize(p));
  return true;
}

/** KDE Connect 확인 코드: SHA-256(공개키 DER 큰 것 + 작은 것 + 페어링 시각) 앞 8자 (pairinghandler.cpp) */
function verificationKey(): string | null {
  if (peerCertDer === null || state.pairTimestamp === null) return null;
  const peerKey = new X509Certificate(peerCertDer).publicKey.export({
    type: "spki",
    format: "der",
  });
  let a: Buffer = ident.publicKey.export({ type: "spki", format: "der" });
  let b: Buffer = peerKey;
  if (Buffer.compare(a, b) < 0) [a, b] = [b, a];
  return createHash("sha256")
    .update(a)
    .update(b)
    .update(String(state.pairTimestamp))
    .digest("hex")
    .slice(0, 8)
    .toUpperCase();
}

function handlePacket(p: Packet) {
  log(`<- ${p.type} ${JSON.stringify(p.body).slice(0, 200)}`);
  switch (p.type) {
    case "kdeconnect.pair": {
      if (p.body["pair"] === true) {
        if (state.paired) return;
        if (state.pairTimestamp !== null && !state.paired) {
          // 우리가 요청했고 데스크가 수락했다
          state.paired = true;
          log("paired (accepted by desk)");
          onPaired();
          return;
        }
        state.received.pairRequests++;
        // kdeconnectd는 timestamp를 문자열로 보낸다
        const ts = Number(p.body["timestamp"]);
        state.pairTimestamp = Number.isFinite(ts) && ts > 0 ? ts : null;
        if (state.autoAcceptPairing) {
          send({ type: "kdeconnect.pair", body: { pair: true } });
          state.paired = true;
          log("paired (auto-accepted desk request)");
          onPaired();
        }
      } else {
        state.paired = false;
        state.pairTimestamp = null;
        log("unpaired");
      }
      return;
    }
    case "kdeconnect.ping":
      state.received.pings.push(typeof p.body["message"] === "string" ? p.body["message"] : "ping");
      return;
    case "kdeconnect.clipboard":
    case "kdeconnect.clipboard.connect":
      if (typeof p.body["content"] === "string" && p.body["content"] !== "")
        state.received.clipboard.push(p.body["content"]);
      return;
    case "kdeconnect.notification.request":
      if (typeof p.body["cancel"] === "string") {
        state.received.dismissed.push(p.body["cancel"]);
        state.notifications.delete(p.body["cancel"]);
      } else if (p.body["request"] === true) {
        for (const [id, n] of state.notifications) sendNotification(id, n);
      }
      return;
    case "kdeconnect.contacts.request_all_uids_timestamps": {
      const body: Record<string, unknown> = { uids: state.contacts.map((c) => c.uid) };
      for (const c of state.contacts) body[c.uid] = c.timestamp;
      send({ type: "kdeconnect.contacts.response_uids_timestamps", body });
      return;
    }
    case "kdeconnect.contacts.request_vcards_by_uid": {
      const want = Array.isArray(p.body["uids"]) ? p.body["uids"].map(String) : [];
      const list = state.contacts.filter((c) => want.includes(c.uid));
      const body: Record<string, unknown> = { uids: list.map((c) => c.uid) };
      for (const c of list)
        body[c.uid] = c.vcard.replace(
          /END:VCARD\s*$/,
          `X-KDECONNECT-ID-DEV-${DEVICE_ID}:${c.uid}\nX-KDECONNECT-TIMESTAMP:${c.timestamp}\nEND:VCARD`,
        );
      send({ type: "kdeconnect.contacts.response_vcards", body });
      return;
    }
    case "kdeconnect.sms.request_conversations": {
      // 스레드마다 가장 최근 문자 하나
      const latest = new Map<number, SmsMessage>();
      for (const m of state.sms) {
        const cur = latest.get(m.thread_id);
        if (cur === undefined || cur.date < m.date) latest.set(m.thread_id, m);
      }
      sendSms([...latest.values()]);
      return;
    }
    case "kdeconnect.sms.request_conversation": {
      const thread = Number(p.body["threadID"]);
      const n = Number(p.body["numberToRequest"] ?? -1);
      const from = Number(p.body["rangeStartTimestamp"] ?? -1);
      let list = state.sms
        .filter((m) => m.thread_id === thread && (from < 0 || m.date < from))
        .toSorted((a, b) => b.date - a.date);
      if (n > 0) list = list.slice(0, n);
      sendSms(list);
      return;
    }
    case "kdeconnect.sms.request": {
      const addrs = Array.isArray(p.body["addresses"])
        ? p.body["addresses"].map((a) =>
            typeof a === "object" && a !== null && "address" in a ? String(a.address) : "",
          )
        : [];
      const text = typeof p.body["messageBody"] === "string" ? p.body["messageBody"] : "";
      state.received.sms.push({ addresses: addrs, body: text });
      // 안드로이드처럼 보낸 문자를 대화에 넣고 데스크에 알려 준다
      sendSms([addSms(addrs, text, 2)]);
      return;
    }
    case "kdeconnect.share.request":
      if (p.payloadTransferInfo?.port !== undefined && typeof p.payloadSize === "number")
        receiveFile(p, p.payloadTransferInfo.port, p.payloadSize);
      return;
    default:
      return;
  }
}

// kdeconnectd는 (스레드, 문자 ID)를 메모리에 기억한다. 가짜 폰을 다시 띄워도 겹치지 않게 시각에서 시작한다
let smsId = Math.floor(Date.now() / 1000) % 1_000_000_000;
let threadSeq = (Math.floor(Date.now() / 1000) % 100_000) * 100;
function threadFor(addrs: string[]): number {
  const key = addrs.toSorted().join(",");
  const hit = state.sms.find(
    (m) =>
      m.addresses
        .map((a) => a.address)
        .toSorted()
        .join(",") === key,
  );
  if (hit !== undefined) return hit.thread_id;
  return ++threadSeq;
}
function addSms(addrs: string[], body: string, type: number, date = Date.now()): SmsMessage {
  const m: SmsMessage = {
    _id: smsId++,
    thread_id: threadFor(addrs),
    addresses: addrs.map((address) => ({ address })),
    body,
    date,
    type,
    read: type === 2 ? 1 : 0,
    event: 1,
    sub_id: 1,
  };
  state.sms.push(m);
  return m;
}
function sendSms(messages: SmsMessage[]) {
  send({ type: "kdeconnect.sms.messages", body: { messages, version: 2 } });
}

function onPaired() {
  sendBattery();
}

function sendBattery() {
  send({
    type: "kdeconnect.battery",
    body: {
      currentCharge: state.battery.charge,
      isCharging: state.battery.charging,
      thresholdEvent: 0,
    },
  });
}

function sendNotification(id: string, n: { appName: string; title: string; text: string }) {
  send({
    type: "kdeconnect.notification",
    body: {
      id,
      appName: n.appName,
      title: n.title,
      text: n.text,
      ticker: `${n.title}: ${n.text}`,
      isClearable: true,
      time: String(Date.now()),
      silent: false,
    },
  });
}

function receiveFile(p: Packet, port: number, size: number) {
  const host = state.peerAddress;
  if (host === null) return;
  const name = typeof p.body["filename"] === "string" ? p.body["filename"] : "unnamed";
  const chunks: Buffer[] = [];
  let got = 0;
  const s = tlsConnect({
    host,
    port,
    key: ident.key,
    cert: ident.cert,
    rejectUnauthorized: false,
  });
  s.on("data", (c: Buffer) => {
    chunks.push(c);
    got += c.length;
    if (got >= size) s.end();
  });
  s.on("error", (e) => log(`file receive error ${e.message}`));
  s.on("close", () => {
    const data = Buffer.concat(chunks).subarray(0, size);
    state.received.files.push({
      name,
      size: data.length,
      sha256: createHash("sha256").update(data).digest("hex"),
      text: data.toString("utf8").slice(0, 2000),
      at: new Date().toISOString(),
    });
    log(`received file ${name} (${data.length} bytes)`);
  });
}

/** 폰 → 데스크 파일: 페이로드용 TLS 서버를 1739~1764에서 열고 share.request를 보낸다 */
function sendFile(name: string, data: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const srv = createTlsServer({
      key: ident.key,
      cert: ident.cert,
      requestCert: true,
      rejectUnauthorized: false,
    });
    let port = 1739;
    const tryListen = () => srv.listen(port, "0.0.0.0");
    srv.on("error", (e: NodeJS.ErrnoException) => {
      if (e.code === "EADDRINUSE" && port < 1764) {
        port++;
        tryListen();
      } else reject(e);
    });
    srv.on("listening", () => {
      const ok = send({
        type: "kdeconnect.share.request",
        body: {
          filename: name,
          creationTime: Date.now(),
          lastModified: Date.now(),
          open: false,
          numberOfFiles: 1,
          totalPayloadSize: data.length,
        },
        payloadSize: data.length,
        payloadTransferInfo: { port },
      });
      if (!ok) {
        srv.close();
        reject(new Error("not connected"));
        return;
      }
      const timer = setTimeout(() => srv.close(), 60_000);
      srv.once("secureConnection", (sock) => {
        sock.end(data, () => {
          clearTimeout(timer);
          srv.close();
          log(`sent file ${name} (${data.length} bytes)`);
        });
      });
      resolve();
    });
    tryListen();
  });
}

// ── 연결: 데스크의 UDP identity → TCP 접속 → identity → TLS(우리가 서버) → identity 재교환 ──

let connecting = false;
function connectTo(host: string, port: number) {
  // kdeconnectd는 인터페이스마다 identity를 보낸다. 연결은 하나만 맺는다
  if (connecting || (link !== null && !link.destroyed)) return;
  connecting = true;
  log(`connecting to ${host}:${port}`);
  const tcp: Socket = netConnect({ host, port }, () => {
    tcp.write(serialize({ type: "kdeconnect.identity", body: identityBody() }));
    const tls = new TLSSocket(tcp, {
      isServer: true,
      key: ident.key,
      cert: ident.cert,
      requestCert: true,
      rejectUnauthorized: false,
    });
    let buf = "";
    let gotIdentity = false;
    tls.on("secure", () => {
      const pc = tls.getPeerCertificate(true);
      peerCertDer = pc.raw ?? null;
      tls.write(serialize({ type: "kdeconnect.identity", body: identityBody() }));
      link = tls;
      connecting = false;
      state.connected = true;
      state.peerAddress = host;
      log("tls ready");
    });
    tls.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (line.trim() === "") continue;
        let p: Packet;
        try {
          p = JSON.parse(line) as Packet;
        } catch {
          continue;
        }
        if (!gotIdentity && p.type === "kdeconnect.identity") {
          gotIdentity = true;
          state.peerId = typeof p.body["deviceId"] === "string" ? p.body["deviceId"] : null;
          state.peerName = typeof p.body["deviceName"] === "string" ? p.body["deviceName"] : null;
          log(`linked with ${state.peerName ?? "?"} (${state.peerId ?? "?"})`);
          continue;
        }
        handlePacket(p);
      }
    });
    const down = () => {
      connecting = false;
      if (link !== tls) return; // 새 연결로 바뀐 옛 소켓
      link = null;
      state.connected = false;
      log("link closed");
    };
    tls.on("close", down);
    tls.on("error", (e) => log(`tls error ${e.message}`));
  });
  tcp.on("error", (e) => {
    connecting = false;
    log(`tcp error ${e.message}`);
  });
}

const udp = createSocket({ type: "udp4", reuseAddr: true });
udp.on("message", (msg, rinfo) => {
  let p: Packet;
  try {
    p = JSON.parse(msg.toString("utf8")) as Packet;
  } catch {
    return;
  }
  if (p.type !== "kdeconnect.identity" || p.body["deviceId"] === DEVICE_ID) return;
  const port = Number(p.body["tcpPort"]);
  if (!Number.isInteger(port)) return;
  connectTo(rinfo.address, port);
});
udp.bind(UDP_PORT, "0.0.0.0", () =>
  log(`udp listening ${UDP_PORT} as ${DEVICE_NAME} (${DEVICE_ID})`),
);

// ── 제어 API (테스트 전용) ──

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)));
  const t = Buffer.concat(chunks).toString("utf8");
  if (t === "") return {};
  const v: unknown = JSON.parse(t);
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
}

function json(res: ServerResponse, status: number, v: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(v));
}

const str = (v: unknown, d = "") => (typeof v === "string" ? v : d);

createHttpServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? "/", "http://phone");
    const b = req.method === "POST" ? await readBody(req) : {};
    switch (`${req.method} ${url.pathname}`) {
      case "GET /health":
        return json(res, 200, { ok: true });
      case "GET /state":
        return json(res, 200, {
          deviceId: DEVICE_ID,
          name: DEVICE_NAME,
          connected: state.connected,
          paired: state.paired,
          peerId: state.peerId,
          peerName: state.peerName,
          verificationKey: verificationKey(),
          received: state.received,
          log: state.log.slice(-40),
        });
      case "POST /reset":
        state.received = {
          files: [],
          clipboard: [],
          pings: [],
          dismissed: [],
          pairRequests: 0,
          sms: [],
        };
        state.notifications.clear();
        state.autoAcceptPairing = b["autoAccept"] !== false;
        return json(res, 200, { ok: true });
      case "POST /pair":
        state.pairTimestamp = Math.floor(Date.now() / 1000);
        return json(
          res,
          send({ type: "kdeconnect.pair", body: { pair: true, timestamp: state.pairTimestamp } })
            ? 200
            : 409,
          {
            timestamp: state.pairTimestamp,
          },
        );
      case "POST /battery":
        state.battery = { charge: Number(b["charge"] ?? 50), charging: b["charging"] === true };
        sendBattery();
        return json(res, 200, { ok: true });
      case "POST /notification": {
        const id = str(b["id"], `n${Date.now()}`);
        const n = {
          appName: str(b["appName"], "메시지"),
          title: str(b["title"]),
          text: str(b["text"]),
        };
        state.notifications.set(id, n);
        sendNotification(id, n);
        return json(res, 200, { id });
      }
      case "POST /notification/cancel": {
        const id = str(b["id"]);
        state.notifications.delete(id);
        send({ type: "kdeconnect.notification", body: { id, isCancel: true } });
        return json(res, 200, { ok: true });
      }
      case "POST /clipboard":
        return json(
          res,
          send({ type: "kdeconnect.clipboard", body: { content: str(b["text"]) } }) ? 200 : 409,
          {},
        );
      case "POST /ping":
        return json(res, send({ type: "kdeconnect.ping", body: {} }) ? 200 : 409, {});
      case "POST /file":
        await sendFile(str(b["name"], "file.txt"), Buffer.from(str(b["text"]), "utf8"));
        return json(res, 200, { ok: true });
      case "POST /sms/seed": {
        // 대화 목록 초기화: [{ address, body, type, minutesAgo }]
        state.sms = [];
        const list = Array.isArray(b["messages"]) ? b["messages"] : [];
        for (const raw of list) {
          const o = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
          addSms(
            [str(o["address"])],
            str(o["body"]),
            Number(o["type"] ?? 1),
            Date.now() - Number(o["minutesAgo"] ?? 0) * 60_000,
          );
        }
        return json(res, 200, { count: state.sms.length });
      }
      case "POST /sms/incoming": {
        const m = addSms([str(b["address"])], str(b["body"]), 1);
        sendSms([m]);
        return json(res, 200, { threadId: m.thread_id });
      }
      case "POST /contacts": {
        const list = Array.isArray(b["contacts"]) ? b["contacts"] : [];
        state.contacts = list.map((c, i) => {
          const o = typeof c === "object" && c !== null ? (c as Record<string, unknown>) : {};
          return {
            uid: str(o["uid"], String(i + 1)),
            vcard: str(o["vcard"]),
            timestamp: Number(o["timestamp"] ?? Date.now()),
          };
        });
        return json(res, 200, { count: state.contacts.length });
      }
      default:
        return json(res, 404, { error: "not found" });
    }
  })().catch((err: unknown) =>
    json(res, 500, { error: err instanceof Error ? err.message : String(err) }),
  );
}).listen(CONTROL_PORT, "0.0.0.0", () => log(`control api :${CONTROL_PORT}`));
