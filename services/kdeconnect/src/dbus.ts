import { EventEmitter } from "node:events";

// D-Bus 세션 버스 접근 (ADR 040). 브리지 나머지 코드는 이 인터페이스만 쓴다 (테스트는 가짜 구현).
// 구현은 @homebridge/dbus-native(유지보수 중인 dbus-native 포크)의 저수준 메시지 API다.

export interface DbusSignal {
  path: string;
  iface: string;
  member: string;
  body: unknown[];
}

export interface DbusCall {
  path: string;
  iface: string;
  member: string;
  signature?: string;
  body?: unknown[];
}

export interface DbusClient {
  call: (c: DbusCall) => Promise<unknown>;
  getAll: (path: string, iface: string) => Promise<Record<string, unknown>>;
  /** 문자열 배열 속성 쓰기 (customDevices) */
  setStrings: (path: string, iface: string, name: string, value: string[]) => Promise<void>;
  onSignal: (fn: (s: DbusSignal) => void) => () => void;
  /** 이름(org.kde.kdeconnect)에 주인이 있는가 */
  hasOwner: (name: string) => Promise<boolean>;
  close: () => void;
}

export const KDE_SERVICE = "org.kde.kdeconnect";
export const PROPS = "org.freedesktop.DBus.Properties";

interface NativeMessage {
  type?: number;
  path?: string;
  interface?: string;
  member?: string;
  sender?: string;
  body?: unknown[];
}
interface NativeBus {
  invoke: (msg: Record<string, unknown>, cb: (err: unknown, ...values: unknown[]) => void) => void;
  connection: EventEmitter & { end?: () => void; stream?: { destroy?: () => void } };
}

function isNativeBus(v: unknown): v is NativeBus {
  return (
    typeof v === "object" &&
    v !== null &&
    "invoke" in v &&
    typeof v.invoke === "function" &&
    "connection" in v &&
    v.connection instanceof EventEmitter
  );
}

/** dbus-native가 돌려주는 variant `[[타입 설명], [값]]`에서 값만 꺼낸다 */
export function variantValue(v: unknown): unknown {
  if (Array.isArray(v) && v.length === 2 && Array.isArray(v[1])) return v[1][0];
  return v;
}

function dbusError(err: unknown): Error {
  if (err instanceof Error) return err;
  if (Array.isArray(err) && typeof err[0] === "string") return new Error(err[0]);
  if (typeof err === "object" && err !== null && "message" in err)
    return new Error(String(err.message));
  return new Error("D-Bus 호출 실패");
}

const SIGNAL = 4;

export async function connectSessionBus(): Promise<DbusClient> {
  const mod: unknown = await import("@homebridge/dbus-native");
  const lib = typeof mod === "object" && mod !== null && "default" in mod ? mod.default : mod;
  const factory =
    typeof lib === "object" && lib !== null && "sessionBus" in lib ? lib.sessionBus : null;
  if (typeof factory !== "function") throw new Error("dbus-native sessionBus 없음");
  const bus: unknown = factory.call(lib);
  if (!isNativeBus(bus)) throw new Error("dbus-native 버스 형식 오류");

  const raw = (msg: Record<string, unknown>) =>
    new Promise<unknown>((resolve, reject) => {
      bus.invoke(msg, (err, value) => (err ? reject(dbusError(err)) : resolve(value)));
    });
  const call = (c: DbusCall) =>
    raw({
      destination: KDE_SERVICE,
      path: c.path,
      interface: c.iface,
      member: c.member,
      ...(c.signature === undefined ? {} : { signature: c.signature, body: c.body ?? [] }),
    });

  await raw({
    destination: "org.freedesktop.DBus",
    path: "/org/freedesktop/DBus",
    interface: "org.freedesktop.DBus",
    member: "AddMatch",
    signature: "s",
    body: [`type='signal',sender='${KDE_SERVICE}'`],
  });
  const emitter = new EventEmitter();
  emitter.setMaxListeners(50);
  bus.connection.on("message", (m: NativeMessage) => {
    if (m.type !== SIGNAL || m.path === undefined || m.member === undefined) return;
    emitter.emit("signal", {
      path: m.path,
      iface: m.interface ?? "",
      member: m.member,
      body: Array.isArray(m.body) ? m.body : [],
    } satisfies DbusSignal);
  });

  return {
    call,
    getAll: async (path, iface) => {
      const v = await call({ path, iface: PROPS, member: "GetAll", signature: "s", body: [iface] });
      const out: Record<string, unknown> = {};
      if (Array.isArray(v))
        for (const entry of v)
          if (Array.isArray(entry) && typeof entry[0] === "string")
            out[entry[0]] = variantValue(entry[1]);
      return out;
    },
    setStrings: async (path, iface, name, value) => {
      await call({
        path,
        iface: PROPS,
        member: "Set",
        signature: "ssv",
        body: [iface, name, ["as", value]],
      });
    },
    onSignal: (fn) => {
      emitter.on("signal", fn);
      return () => emitter.off("signal", fn);
    },
    hasOwner: async (name) => {
      const v = await raw({
        destination: "org.freedesktop.DBus",
        path: "/org/freedesktop/DBus",
        interface: "org.freedesktop.DBus",
        member: "NameHasOwner",
        signature: "s",
        body: [name],
      });
      return v === true;
    },
    close: () => {
      try {
        bus.connection.end?.();
      } catch {
        // 이미 닫혔다
      }
    },
  };
}
