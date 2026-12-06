import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  KDE_DEVICE_ID,
  KDE_NOTIFICATION_ID,
  KDE_PAIR_STATES,
  type KdeBridgeEvent,
  type KdeBridgeStatus,
  type KdeContacts,
  type KdeDevice,
  type KdeNotification,
  type KdeSmsMessage,
  SMS_OUTGOING_TYPES,
} from "@desk/shared";
import type { Clipboard } from "./clipboard.ts";
import { variantValue, type DbusClient, type DbusSignal } from "./dbus.ts";

// kdeconnectd D-Bus 인터페이스를 브리지 동작으로 감싼다 (T8.4, ADR 040). 경로/ID는 모두 다시 검증한다 🔒

const ROOT = "/modules/kdeconnect";
const DAEMON = "org.kde.kdeconnect.daemon";
const DEVICE = "org.kde.kdeconnect.device";
const BATTERY = "org.kde.kdeconnect.device.battery";
const NOTIFS = "org.kde.kdeconnect.device.notifications";
const NOTIF = "org.kde.kdeconnect.device.notifications.notification";
const CONVERSATIONS = "org.kde.kdeconnect.device.conversations";
const SMS = "org.kde.kdeconnect.device.sms";
const MAX_THREAD_MESSAGES = 500;

/** 이미지에 남긴 플러그인 (나머지 .so는 Dockerfile에서 지운다) */
export const ALLOWED_PLUGINS = [
  "kdeconnect_battery",
  "kdeconnect_clipboard",
  "kdeconnect_contacts",
  "kdeconnect_notifications",
  "kdeconnect_ping",
  "kdeconnect_share",
  // ADR 041: 문자(SMS) 읽기/보내기
  "kdeconnect_sms",
] as const;

const MAX_VCARD_BYTES = 200_000;
const MAX_VCARDS = 20_000;

export class BridgeError extends Error {
  override name = "BridgeError";
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const noop = (): void => undefined;
const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const bool = (v: unknown): boolean => v === true;

export function devicePath(id: string): string {
  if (!KDE_DEVICE_ID.test(id)) throw new BridgeError(400, "기기 ID 형식 오류");
  return `${ROOT}/devices/${id}`;
}

/** 시그널 경로 → 기기 ID와 하위 객체 이름 */
export function parseSignalPath(p: string): { deviceId: string; sub: string | null } | null {
  const m =
    /^\/modules\/kdeconnect\/devices\/([A-Za-z0-9_]{16,64})(?:\/([a-z_]+))?(?:\/[0-9]+)?$/.exec(p);
  if (m === null) return null;
  return { deviceId: m[1] ?? "", sub: m[2] ?? null };
}

/** root 하위의 실제 일반 파일 경로 (심볼릭 링크로 밖을 가리키면 거부) */
export async function resolveInside(root: string, virtual: string): Promise<string> {
  if (
    typeof virtual !== "string" ||
    !virtual.startsWith("/") ||
    virtual.includes("\0") ||
    virtual.split("/").some((s) => s === "..")
  )
    throw new BridgeError(400, "경로 형식 오류");
  const rootReal = await realpath(root);
  let real: string;
  try {
    real = await realpath(path.join(rootReal, virtual));
  } catch {
    throw new BridgeError(404, "파일을 찾을 수 없습니다");
  }
  const rel = path.relative(rootReal, real);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel))
    throw new BridgeError(403, "파일 볼륨 밖의 경로입니다");
  const s = await lstat(real);
  if (!s.isFile()) throw new BridgeError(400, "일반 파일만 보낼 수 있습니다");
  return real;
}

export interface KdeBridgeOptions {
  dbus: DbusClient;
  clipboard: Clipboard;
  filesRoot: string;
  inboxDir: string;
  /** kpeoplevcard 캐시 (`~/.local/share/kpeoplevcard`) */
  vcardDir: string;
  contactsTimeoutMs?: number;
  log?: (obj: Record<string, unknown>, msg: string) => void;
}

export interface KdeBridge {
  status: () => Promise<KdeBridgeStatus>;
  setAddresses: (addresses: string[]) => Promise<void>;
  setName: (name: string) => Promise<void>;
  refresh: () => Promise<void>;
  pair: (id: string, action: "request" | "accept" | "reject" | "unpair") => Promise<void>;
  ping: (id: string, message: string | null) => Promise<void>;
  notifications: (id: string) => Promise<KdeNotification[]>;
  dismiss: (id: string, notificationId: string) => Promise<void>;
  share: (id: string, virtualPath: string) => Promise<{ name: string; size: number }>;
  sendClipboard: (id: string, text: string) => Promise<void>;
  contacts: (id: string) => Promise<KdeContacts>;
  /** 문자 대화 목록 (스레드마다 최근 문자 하나, 최신순) */
  smsConversations: (id: string) => Promise<KdeSmsMessage[]>;
  /** 문자 대화 하나 (오래된 순, 최근 limit개) */
  smsThread: (id: string, threadId: number, limit: number) => Promise<KdeSmsMessage[]>;
  sendSms: (id: string, addresses: string[], text: string) => Promise<void>;
  /** 브리지 이벤트 구독 */
  subscribe: (fn: (e: KdeBridgeEvent) => void) => () => void;
  /** 페어링된 기기의 허용 목록 밖 플러그인을 끈다 (이미지에서 지웠지만 한 번 더) */
  enforcePlugins: (id: string) => Promise<void>;
  /** 클립보드에 폰이 넣은 값 (watchClipboard가 부른다) */
  emitClipboard: (text: string) => void;
  /** 브리지가 클립보드에 쓴 값 알림 (감시자 무시용) */
  onClipboardWritten: (fn: (text: string) => void) => void;
  stop: () => void;
}

export function createKdeBridge(opts: KdeBridgeOptions): KdeBridge {
  const { dbus } = opts;
  const log = opts.log ?? (() => undefined);
  const listeners = new Set<(e: KdeBridgeEvent) => void>();
  const emit = (e: KdeBridgeEvent) => {
    for (const fn of listeners) {
      try {
        fn(e);
      } catch {
        // 구독자 오류는 무시
      }
    }
  };
  const contactWaiters = new Map<string, Set<() => void>>();
  /** 문자 캐시: 기기 → 스레드 → 문자 ID → 문자 (kdeconnectd 시그널로 채운다) */
  const sms = new Map<string, Map<number, Map<number, KdeSmsMessage>>>();
  const smsWaiters = new Set<{ deviceId: string; threadId: number | null; done: () => void }>();
  /** 캐시에 넣는다. 처음 보거나 바뀐 문자면 true */
  const storeSms = (deviceId: string, m: KdeSmsMessage): boolean => {
    const threads = sms.get(deviceId) ?? new Map<number, Map<number, KdeSmsMessage>>();
    const t = threads.get(m.threadId) ?? new Map<number, KdeSmsMessage>();
    const prev = t.get(m.id);
    const changed =
      prev === undefined || prev.body !== m.body || prev.read !== m.read || prev.type !== m.type;
    t.set(m.id, m);
    if (t.size > MAX_THREAD_MESSAGES) {
      const oldest = [...t.values()].toSorted((a, b) => a.date - b.date)[0];
      if (oldest !== undefined) t.delete(oldest.id);
    }
    threads.set(m.threadId, t);
    sms.set(deviceId, threads);
    return changed;
  };
  const notifySms = (deviceId: string, threadId: number | null) => {
    for (const w of smsWaiters)
      if (w.deviceId === deviceId && (w.threadId === null || w.threadId === threadId)) w.done();
  };
  /** 시그널이 잠잠해질 때까지(또는 최대 시간) 기다린다 */
  const waitSms = (deviceId: string, threadId: number | null, quietMs: number, maxMs: number) =>
    new Promise<void>((resolve) => {
      let quiet: NodeJS.Timeout | null = null;
      const finish = () => {
        if (quiet !== null) clearTimeout(quiet);
        clearTimeout(max);
        smsWaiters.delete(w);
        resolve();
      };
      const w = {
        deviceId,
        threadId,
        done: () => {
          if (quiet !== null) clearTimeout(quiet);
          quiet = setTimeout(finish, quietMs);
        },
      };
      const max = setTimeout(finish, maxMs);
      smsWaiters.add(w);
    });
  let pairing = new Set<string>();
  let clipboardWritten: (text: string) => void = noop;

  const call = (p: string, iface: string, member: string, signature?: string, body?: unknown[]) =>
    dbus.call({
      path: p,
      iface,
      member,
      ...(signature === undefined ? {} : { signature, body: body ?? [] }),
    });

  const deviceIds = async (): Promise<string[]> => {
    const v = await call(ROOT, DAEMON, "devices", "bb", [false, false]);
    return Array.isArray(v) ? v.map(String).filter((id) => KDE_DEVICE_ID.test(id)) : [];
  };

  const readDevice = async (id: string): Promise<KdeDevice> => {
    const dp = devicePath(id);
    const p = await dbus.getAll(dp, DEVICE);
    const pluginsRaw = await call(dp, DEVICE, "loadedPlugins").catch(() => []);
    const plugins = Array.isArray(pluginsRaw) ? pluginsRaw.map(String).slice(0, 64) : [];
    const paired = bool(p["isPaired"]);
    const stateNum = typeof p["pairState"] === "number" ? p["pairState"] : paired ? 3 : 0;
    const pairState = KDE_PAIR_STATES[stateNum] ?? "notPaired";
    let battery: KdeDevice["battery"] = null;
    if (paired && plugins.includes("kdeconnect_battery")) {
      const b = await dbus.getAll(`${dp}/battery`, BATTERY).catch(() => null);
      if (b !== null && typeof b["charge"] === "number")
        battery = {
          charge: Math.max(-1, Math.min(100, Math.trunc(b["charge"]))),
          charging: bool(b["isCharging"]),
        };
    }
    const vk = str(p["verificationKey"]);
    const addrs = Array.isArray(p["reachableAddresses"])
      ? p["reachableAddresses"].map(String).slice(0, 16)
      : [];
    return {
      id,
      name: str(p["name"], id).slice(0, 64),
      type: str(p["type"], "unknown").slice(0, 32),
      reachable: bool(p["isReachable"]),
      paired,
      pairState,
      verificationKey: pairState === "notPaired" || vk === "" ? null : vk.slice(0, 64),
      addresses: addrs,
      battery,
      plugins,
    };
  };

  const readNotification = async (id: string, nid: string): Promise<KdeNotification | null> => {
    if (!KDE_NOTIFICATION_ID.test(nid)) return null;
    const p = await dbus.getAll(`${devicePath(id)}/notifications/${nid}`, NOTIF).catch(() => null);
    if (p === null) return null;
    return {
      id: nid,
      appName: str(p["appName"]).slice(0, 200),
      title: str(p["title"]).slice(0, 1000),
      text: str(p["text"]).slice(0, 10_000),
      ticker: str(p["ticker"]).slice(0, 10_000),
      dismissable: bool(p["dismissable"]),
    };
  };

  const enforcePlugins = async (id: string) => {
    const dp = devicePath(id);
    const loaded = await call(dp, DEVICE, "loadedPlugins").catch(() => []);
    if (!Array.isArray(loaded)) return;
    const allowed: readonly string[] = ALLOWED_PLUGINS;
    for (const name of loaded.map(String))
      if (!allowed.includes(name))
        await call(dp, DEVICE, "setPluginEnabled", "sb", [name, false]).catch(() => undefined);
  };

  const checkPairingRequests = async () => {
    const p = await dbus.getAll(ROOT, DAEMON).catch(() => null);
    const list = Array.isArray(p?.["pairingRequests"])
      ? p["pairingRequests"].map(String).filter((x) => KDE_DEVICE_ID.test(x))
      : [];
    const next = new Set(list);
    for (const id of next) if (!pairing.has(id)) emit({ type: "pairingRequest", deviceId: id });
    pairing = next;
  };

  const onSignal = (s: DbusSignal) => {
    if (s.path === ROOT) {
      if (s.member === "pairingRequestsChanged") void checkPairingRequests();
      if (
        [
          "deviceAdded",
          "deviceRemoved",
          "deviceVisibilityChanged",
          "deviceListChanged",
          "customDevicesChanged",
          "announcedNameChanged",
          "pairingRequestsChanged",
        ].includes(s.member)
      )
        emit({ type: "devices" });
      return;
    }
    const target = parseSignalPath(s.path);
    if (target === null) return;
    const { deviceId, sub } = target;
    if (sub === null && s.iface === CONVERSATIONS) {
      if (s.member === "conversationCreated" || s.member === "conversationUpdated") {
        const m = parseSms(s.body[0]);
        if (m === null) return;
        // 대화를 읽을 때(requestConversation)도 kdeconnectd가 캐시의 문자마다 conversationUpdated를 다시 보낸다.
        // 새 문자만 이벤트로 보낸다 (안 그러면 화면 새로 고침 → 다시 읽기 → 이벤트가 끝없이 돈다)
        if (storeSms(deviceId, m)) emit({ type: "sms", deviceId, message: m });
        notifySms(deviceId, m.threadId);
      } else if (s.member === "conversationLoaded") {
        notifySms(deviceId, typeof s.body[0] === "number" ? s.body[0] : null);
      }
      return;
    }
    if (sub === null) {
      if (s.member === "pairStateChanged" && s.body[0] === 3)
        void enforcePlugins(deviceId).catch(() => undefined);
      if (
        ["reachableChanged", "pairStateChanged", "nameChanged", "pluginsChanged"].includes(s.member)
      )
        emit({ type: "devices" });
      return;
    }
    if (sub === "battery" && s.member === "refreshed") {
      emit({ type: "devices" });
      return;
    }
    if (sub === "notifications") {
      const nid = str(s.body[0]);
      if (s.member === "notificationPosted" || s.member === "notificationUpdated") {
        void readNotification(deviceId, nid).then((n) => {
          if (n !== null) emit({ type: "notification", deviceId, notification: n });
        });
      } else if (s.member === "notificationRemoved" && KDE_NOTIFICATION_ID.test(nid)) {
        emit({ type: "notificationRemoved", deviceId, id: nid });
      } else if (s.member === "allNotificationsRemoved") {
        emit({ type: "devices" });
      }
      return;
    }
    if (sub === "share" && s.member === "shareReceived") {
      const name = inboxName(opts.inboxDir, str(s.body[0]));
      if (name !== null) emit({ type: "file", deviceId, name });
      else log({ deviceId }, "share outside inbox ignored");
      return;
    }
    if (sub === "contacts" && s.member === "localCacheSynchronized") {
      for (const w of contactWaiters.get(deviceId) ?? []) w();
      contactWaiters.delete(deviceId);
    }
  };
  const unsubscribe = dbus.onSignal(onSignal);

  const requirePaired = async (id: string) => {
    const d = await readDevice(id).catch(() => {
      throw new BridgeError(404, "기기를 찾을 수 없습니다");
    });
    if (!d.paired) throw new BridgeError(409, "페어링된 기기가 아닙니다");
    if (!d.reachable) throw new BridgeError(409, "기기에 연결되어 있지 않습니다");
    return d;
  };

  const readVcards = async (id: string) => {
    const dir = path.join(opts.vcardDir, `kdeconnect-${id}`);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return [];
    }
    const out: Array<{ uid: string; vcard: string }> = [];
    for (const n of names.toSorted()) {
      if (out.length >= MAX_VCARDS) break;
      if (!/^[^/\\]{1,200}\.vcf$/.test(n)) continue;
      const p = path.join(dir, n);
      const st = await lstat(p).catch(() => null);
      if (st === null || !st.isFile() || st.size > MAX_VCARD_BYTES) continue;
      out.push({ uid: n.slice(0, -4), vcard: await readFile(p, "utf8") });
    }
    return out;
  };

  return {
    status: async () => {
      const daemon = await dbus.hasOwner("org.kde.kdeconnect").catch(() => false);
      if (!daemon) return { daemon: false, selfId: null, name: null, addresses: [], devices: [] };
      const [selfId, name, props, ids] = await Promise.all([
        call(ROOT, DAEMON, "selfId").catch(() => null),
        call(ROOT, DAEMON, "announcedName").catch(() => null),
        dbus.getAll(ROOT, DAEMON).catch((): Record<string, unknown> => ({})),
        deviceIds(),
      ]);
      const devices: KdeDevice[] = [];
      for (const id of ids.slice(0, 64)) {
        const d = await readDevice(id).catch(() => null);
        if (d !== null) devices.push(d);
      }
      const addresses = Array.isArray(props["customDevices"])
        ? props["customDevices"].map(String).slice(0, 16)
        : [];
      return {
        daemon: true,
        selfId: typeof selfId === "string" ? selfId.slice(0, 64) : null,
        name: typeof name === "string" ? name.slice(0, 64) : null,
        addresses,
        devices,
      };
    },
    setAddresses: async (addresses) => {
      await dbus.setStrings(ROOT, DAEMON, "customDevices", addresses);
      // 같은 목록이면 kdeconnectd가 다시 알리지 않는다. 직접 한 번 더 찾게 한다
      await call(ROOT, DAEMON, "forceOnNetworkChange").catch(() => undefined);
    },
    setName: async (name) => {
      await call(ROOT, DAEMON, "setAnnouncedName", "s", [name]);
    },
    refresh: async () => {
      await call(ROOT, DAEMON, "forceOnNetworkChange");
    },
    pair: async (id, action) => {
      const dp = devicePath(id);
      const member = {
        request: "requestPairing",
        accept: "acceptPairing",
        reject: "cancelPairing",
        unpair: "unpair",
      }[action];
      await call(dp, DEVICE, member).catch(() => {
        throw new BridgeError(404, "기기를 찾을 수 없습니다");
      });
      if (action === "accept") await enforcePlugins(id).catch(() => undefined);
    },
    ping: async (id, message) => {
      await requirePaired(id);
      const pp = `${devicePath(id)}/ping`;
      if (message === null) await call(pp, "org.kde.kdeconnect.device.ping", "sendPing");
      else await call(pp, "org.kde.kdeconnect.device.ping", "sendPing", "s", [message]);
    },
    notifications: async (id) => {
      const d = await readDevice(id).catch(() => null);
      if (d === null || !d.paired || !d.plugins.includes("kdeconnect_notifications")) return [];
      const ids = await call(
        `${devicePath(id)}/notifications`,
        NOTIFS,
        "activeNotifications",
      ).catch(() => []);
      const out: KdeNotification[] = [];
      if (Array.isArray(ids))
        for (const nid of ids.map(String).slice(0, 200)) {
          const n = await readNotification(id, nid);
          if (n !== null) out.push(n);
        }
      return out;
    },
    dismiss: async (id, nid) => {
      if (!KDE_NOTIFICATION_ID.test(nid)) throw new BridgeError(400, "알림 ID 형식 오류");
      await call(`${devicePath(id)}/notifications/${nid}`, NOTIF, "dismiss").catch(() => {
        throw new BridgeError(404, "알림을 찾을 수 없습니다");
      });
    },
    share: async (id, virtualPath) => {
      await requirePaired(id);
      const real = await resolveInside(opts.filesRoot, virtualPath);
      const st = await lstat(real);
      await call(`${devicePath(id)}/share`, "org.kde.kdeconnect.device.share", "shareUrl", "s", [
        pathToFileURL(real).href,
      ]);
      return { name: path.basename(real), size: st.size };
    },
    sendClipboard: async (id, text) => {
      await requirePaired(id);
      await opts.clipboard.write(text);
      clipboardWritten(text);
      await call(
        `${devicePath(id)}/clipboard`,
        "org.kde.kdeconnect.device.clipboard",
        "sendClipboard",
      );
    },
    contacts: async (id) => {
      await requirePaired(id);
      const timeout = opts.contactsTimeoutMs ?? 15_000;
      const synced = new Promise<boolean>((resolve) => {
        const set = contactWaiters.get(id) ?? new Set();
        const done = () => resolve(true);
        set.add(done);
        contactWaiters.set(id, set);
        setTimeout(() => {
          set.delete(done);
          resolve(false);
        }, timeout).unref();
      });
      await call(
        `${devicePath(id)}/contacts`,
        "org.kde.kdeconnect.device.contacts",
        "synchronizeRemoteWithLocal",
      ).catch(() => {
        throw new BridgeError(409, "이 기기는 연락처 공유를 지원하지 않습니다");
      });
      const ok = await synced;
      return { vcards: await readVcards(id), stale: !ok };
    },
    smsConversations: async (id) => {
      const d = await requirePaired(id);
      if (!d.plugins.includes("kdeconnect_sms"))
        throw new BridgeError(409, "이 기기는 문자를 지원하지 않습니다");
      const dp = devicePath(id);
      const waiting = waitSms(id, null, 700, 4000);
      await call(dp, CONVERSATIONS, "requestAllConversationThreads");
      await waiting;
      const active = await call(dp, CONVERSATIONS, "activeConversations").catch(() => []);
      if (Array.isArray(active))
        for (const v of active) {
          const m = parseSms(v);
          if (m !== null) storeSms(id, m);
        }
      const latest: KdeSmsMessage[] = [];
      for (const t of sms.get(id)?.values() ?? []) {
        const last = [...t.values()].toSorted((a, b) => b.date - a.date)[0];
        if (last !== undefined) latest.push(last);
      }
      return latest.toSorted((a, b) => b.date - a.date);
    },
    smsThread: async (id, threadId, limit) => {
      const d = await requirePaired(id);
      if (!d.plugins.includes("kdeconnect_sms"))
        throw new BridgeError(409, "이 기기는 문자를 지원하지 않습니다");
      const n = Math.max(1, Math.min(200, Math.trunc(limit)));
      const waiting = waitSms(id, threadId, 700, 4000);
      await call(devicePath(id), CONVERSATIONS, "requestConversation", "xii", [threadId, 0, n]);
      await waiting;
      const t = sms.get(id)?.get(threadId);
      if (t === undefined) return [];
      return [...t.values()].toSorted((a, b) => a.date - b.date).slice(-n);
    },
    sendSms: async (id, addresses, text) => {
      const d = await requirePaired(id);
      if (!d.plugins.includes("kdeconnect_sms"))
        throw new BridgeError(409, "이 기기는 문자를 지원하지 않습니다");
      // sendSms(av addresses(ConversationAddress = (s)), s text, av attachments, x subID)
      await call(`${devicePath(id)}/sms`, SMS, "sendSms", "avsavx", [
        addresses.map((a) => ["(s)", [a]]),
        text,
        [],
        -1,
      ]);
    },
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    enforcePlugins,
    emitClipboard: (text) => emit({ type: "clipboard", text: text.slice(0, 1_000_000) }),
    onClipboardWritten: (fn) => {
      clipboardWritten = fn;
    },
    stop: () => unsubscribe(),
  };
}

/**
 * kdeconnectd ConversationMessage D-Bus 구조체 → 문자 (ADR 041). 형식이 틀리면 null.
 * `(i event, s body, a(s) addresses, x date, i type, i read, x threadID, i uID, x subID, a(xsss) attachments)`
 */
const finiteOrNull = (x: unknown): number | null =>
  typeof x === "number" && Number.isFinite(x) ? x : null;

export function parseSms(raw: unknown): KdeSmsMessage | null {
  const num = finiteOrNull;
  const v = variantValue(raw);
  if (!Array.isArray(v) || v.length < 9) return null;
  const [, body, addrs, date, type, read, threadId, uid] = v;
  const t = num(type);
  const th = num(threadId);
  const id = num(uid);
  const dt = num(date);
  if (typeof body !== "string" || t === null || th === null || id === null || dt === null)
    return null;
  const addresses = Array.isArray(addrs)
    ? addrs
        .map((a) => (Array.isArray(a) && typeof a[0] === "string" ? a[0] : null))
        .filter((a): a is string => a !== null)
        .map((a) => a.slice(0, 64))
        .slice(0, 32)
    : [];
  return {
    threadId: Math.trunc(th),
    id: Math.trunc(id),
    body: body.slice(0, 20_000),
    addresses,
    date: dt,
    type: Math.trunc(t),
    read: num(read) === 1,
    outgoing: SMS_OUTGOING_TYPES.includes(Math.trunc(t)),
  };
}

/** shareReceived URL → inbox 바로 아래 파일 이름 (밖이면 null) */
export function inboxName(inboxDir: string, url: string): string | null {
  // 컨테이너(리눅스) 경로다. 개발 환경(Windows)에서 테스트해도 같은 결과가 나오게 posix로 다룬다
  let p: string;
  try {
    p = fileURLToPath(url, { windows: false });
  } catch {
    return null;
  }
  const rel = path.posix.relative(path.posix.resolve(inboxDir), path.posix.resolve(p));
  if (rel === "" || rel.startsWith("..") || path.posix.isAbsolute(rel) || rel.includes("/"))
    return null;
  if (rel.length > 255) return null;
  return rel;
}
