import { chmod, copyFile, lstat, mkdir, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { resolveConflict } from "@desk/module-files/fs-utils";
import { resolveSafePath } from "@desk/module-files/safe-path";
import { PathError } from "@desk/module-files/shared/paths";
import type { ModuleSearch } from "@desk/module-sdk/server";
import {
  AppError,
  ErrorCode,
  hasControlChar,
  kdeconnectSettingsSchema,
  type KdeBridgeEvent,
  type KdeBridgeStatus,
  type KdeconnectSettings,
  type KdeconnectStatus,
  type KdeDevice,
  type KdeNotification,
  type KdeReceivedFile,
  type KdeSmsMessage,
} from "@desk/shared";
import type { RequestInfo } from "../context.ts";
import type { AuditService } from "../core/audit.ts";
import type { NotificationBus } from "../notifications/bus.ts";
import type { NotificationService } from "../notifications/service.ts";
import type { Logger } from "../logger.ts";
import {
  KdeBridgeError,
  type KdeconnectClient,
  type KdeHealth,
  type PairAction,
} from "./client.ts";

// kdeconnect (SPEC 7.13, T8.6~T8.11, ADR 040). 브리지 이벤트를 받아 알림 센터 미러링, 받은 파일 반영, 클립보드를 처리하고
// 웹 API가 쓰는 동작(주소 등록, 페어링, 핑, 파일 보내기, 클립보드, 연락처)을 감사 로그와 함께 감싼다.

export const KDECONNECT_MODULE_ID = "kdeconnect";
const RECENT_FILES = 50;
/** 시작할 때 inbox에 남은 파일을 옮기기 전에 기다리는 시간 (전송 중인 파일을 건드리지 않도록) */
const SWEEP_MIN_AGE_MS = 60_000;

export interface KdeconnectService {
  configured: boolean;
  settings: () => Promise<KdeconnectSettings>;
  status: () => Promise<KdeconnectStatus>;
  health: () => Promise<KdeHealth>;
  setAddresses: (addresses: string[], req?: RequestInfo | null) => Promise<void>;
  setName: (name: string, req?: RequestInfo | null) => Promise<void>;
  refresh: () => Promise<void>;
  pair: (id: string, action: PairAction, req?: RequestInfo | null) => Promise<void>;
  ping: (id: string) => Promise<void>;
  dismiss: (id: string, notificationId: string) => Promise<void>;
  /** 파일 볼륨의 파일을 폰으로 보낸다 (경로 검증 후) */
  share: (
    id: string,
    virtualPath: string,
    req?: RequestInfo | null,
    by?: "user" | "agent",
  ) => Promise<{ name: string; size: number; device: string }>;
  /** 보내기 전에 확인할 정보 (에이전트 승인 카드) */
  describeShare: (
    virtualPath: string,
    deviceId: string | null,
  ) => Promise<{ virtual: string; size: number; device: KdeDevice }>;
  sendClipboard: (id: string, text: string, req?: RequestInfo | null) => Promise<void>;
  contacts: (
    id: string,
    req?: RequestInfo | null,
  ) => Promise<{ vcf: string; count: number; stale: boolean }>;
  /** 문자 (ADR 041) */
  smsConversations: (id: string) => Promise<KdeSmsMessage[]>;
  smsThread: (id: string, threadId: number, limit: number) => Promise<KdeSmsMessage[]>;
  sendSms: (
    id: string | null,
    addresses: string[],
    text: string,
    req?: RequestInfo | null,
    by?: "user" | "agent",
  ) => Promise<{ device: string }>;
  /** 문자를 보낼 기기 (에이전트 승인 카드) */
  smsDevice: (id: string | null) => Promise<KdeDevice>;
  /** 받은 파일을 파일 볼륨으로 옮긴다 (이벤트/시작 시 정리) */
  ingest: (name: string, deviceId: string | null) => Promise<KdeReceivedFile | null>;
  /** 이벤트 처리 (테스트에서 직접 부른다) */
  handleEvent: (e: KdeBridgeEvent) => Promise<void>;
  start: () => void;
  stop: () => void;
}

/** inbox 파일 이름 검증 🔒: 경로 구분자/제어 문자/.. 없는 이름만 */
export function safeInboxName(name: string): string | null {
  if (name.length === 0 || name.length > 255) return null;
  if (name === "." || name === ".." || name.includes("/") || name.includes("\\")) return null;
  if (hasControlChar(name)) return null;
  return name.normalize("NFC");
}

/** 사용자/에이전트가 준 파일 경로를 검증한다. 경로 오류는 4xx로 바꾼다 (500 대신) */
async function resolveUserFile(root: string, virtualPath: string) {
  try {
    return await resolveSafePath(root, virtualPath, { mustExist: true });
  } catch (err) {
    if (err instanceof PathError)
      throw new AppError(
        err.code === "NOT_FOUND"
          ? ErrorCode.NotFound
          : err.code === "INVALID"
            ? ErrorCode.ValidationFailed
            : ErrorCode.Forbidden,
        err.message,
      );
    throw err;
  }
}

function mapBridgeError(err: unknown): never {
  if (err instanceof KdeBridgeError) {
    const code =
      err.status === 400
        ? ErrorCode.ValidationFailed
        : err.status === 404
          ? ErrorCode.NotFound
          : err.status === 409
            ? ErrorCode.Conflict
            : err.status === 403
              ? ErrorCode.Forbidden
              : ErrorCode.Unavailable;
    throw new AppError(code, err.message);
  }
  throw err;
}

export function createKdeconnectService(deps: {
  client: KdeconnectClient | null;
  settings: () => Promise<Record<string, unknown>>;
  audit: AuditService;
  notifications: NotificationService;
  bus: NotificationBus;
  search: Pick<ModuleSearch, "changed">;
  logger: Logger;
  filesRoot: string;
  inboxDir: string | null;
  now?: () => number;
  /** 자동화 트리거 이벤트 (12단계, ADR 050): 배터리 변화, 폰 알림 */
  emit?: (triggerId: string, event: { data: Record<string, unknown>; summary?: string }) => void;
}): KdeconnectService {
  const { client, logger } = deps;
  const now = deps.now ?? Date.now;
  const settings = async () => kdeconnectSettingsSchema.parse(await deps.settings());
  const notifs = new Map<string, Map<string, KdeNotification>>();
  const received: KdeReceivedFile[] = [];
  let clipboard: { text: string; at: string } | null = null;
  let lastStatus: KdeBridgeStatus | null = null;
  let stopEvents: (() => void) | null = null;
  let refreshTimer: NodeJS.Timeout | null = null;
  const smsTimers = new Map<string, NodeJS.Timeout>();

  const publish = (type: string, data: unknown = {}) =>
    deps.bus.broadcast({ event: "module", data: { moduleId: KDECONNECT_MODULE_ID, type, data } });

  const need = (): KdeconnectClient => {
    if (client === null)
      throw new AppError(ErrorCode.Unavailable, "폰 연결(kdeconnect) 서비스가 구성되지 않았습니다");
    return client;
  };

  /** 배터리 값이 바뀌면 자동화에 알린다 (규칙마다 기준이 달라 판단은 트리거가 한다) */
  const emitBattery = (prev: KdeBridgeStatus | null, next: KdeBridgeStatus) => {
    if (deps.emit === undefined) return;
    for (const d of next.devices) {
      if (!d.paired || d.battery === null) continue;
      const before = prev?.devices.find((x) => x.id === d.id)?.battery ?? null;
      if (
        before !== null &&
        before.charge === d.battery.charge &&
        before.charging === d.battery.charging
      )
        continue;
      deps.emit("kdeconnect.battery_low", {
        data: {
          phone: {
            device: d.name,
            charge: d.battery.charge,
            charging: d.battery.charging,
            previousCharge: before?.charge ?? null,
          },
        },
        summary: `${d.name} 배터리 ${d.battery.charge}%`,
      });
    }
  };

  const bridgeStatus = async (): Promise<KdeBridgeStatus> => {
    const s = await need().status().catch(mapBridgeError);
    emitBattery(lastStatus, s);
    lastStatus = s;
    return s;
  };
  const deviceName = (id: string | null) =>
    id === null ? null : (lastStatus?.devices.find((d) => d.id === id)?.name ?? null);

  const findDevice = async (id: string | null): Promise<KdeDevice> => {
    const s = await bridgeStatus();
    const usable = s.devices.filter((d) => d.paired && d.reachable);
    if (id === null) {
      if (usable.length === 1 && usable[0] !== undefined) return usable[0];
      throw new AppError(
        ErrorCode.Conflict,
        usable.length === 0
          ? "연결된 페어링 기기가 없습니다"
          : "연결된 기기가 여러 대입니다. 기기를 지정해 주세요",
      );
    }
    const d = s.devices.find((x) => x.id === id || x.name === id);
    if (d === undefined) throw new AppError(ErrorCode.NotFound, "기기를 찾을 수 없습니다");
    if (!d.paired) throw new AppError(ErrorCode.Conflict, "페어링된 기기가 아닙니다");
    if (!d.reachable) throw new AppError(ErrorCode.Conflict, "기기에 연결되어 있지 않습니다");
    return d;
  };

  /** 페어링된 기기의 현재 알림을 다시 읽는다 (미러링은 하지 않는다) */
  const reloadNotifications = async () => {
    if (client === null || lastStatus === null) return;
    for (const d of lastStatus.devices) {
      if (!d.paired) {
        notifs.delete(d.id);
        continue;
      }
      const list = await client.notifications(d.id).catch(() => null);
      if (list !== null) notifs.set(d.id, new Map(list.map((n) => [n.id, n])));
    }
  };

  const scheduleRefresh = () => {
    if (refreshTimer !== null) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      void bridgeStatus()
        .then(() => reloadNotifications())
        .catch(() => undefined)
        .finally(() => publish("changed"));
    }, 300);
    refreshTimer.unref();
  };

  /** 문자 기능이 켜져 있고 기기가 문자 플러그인을 쓸 수 있는가 */
  const requireSms = async (id: string | null): Promise<KdeDevice> => {
    const s = await settings();
    if (!s.sms) throw new AppError(ErrorCode.Forbidden, "문자 기능이 꺼져 있습니다 (설정)");
    const d = await findDevice(id);
    if (!d.plugins.includes("kdeconnect_sms"))
      throw new AppError(ErrorCode.Conflict, "이 기기는 문자를 지원하지 않습니다");
    return d;
  };

  const ingest = async (
    rawName: string,
    deviceId: string | null,
  ): Promise<KdeReceivedFile | null> => {
    const inbox = deps.inboxDir;
    const name = safeInboxName(rawName);
    if (inbox === null || name === null) {
      logger.warn({ deviceId }, "kdeconnect: invalid inbox file name ignored");
      return null;
    }
    const src = path.join(inbox, name);
    const st = await lstat(src).catch(() => null);
    if (st === null || !st.isFile()) return null;
    const s = await settings();
    const dir = await resolveSafePath(deps.filesRoot, s.receiveDir, { agentWrite: true });
    await mkdir(dir.real, { recursive: true });
    // 다시 확인: 만든 폴더가 루트 밖 링크가 아닌지
    const dirOk = await resolveSafePath(deps.filesRoot, s.receiveDir, {
      mustExist: true,
      agentWrite: true,
    });
    const target = await resolveSafePath(
      deps.filesRoot,
      `${dirOk.virtual === "/" ? "" : dirOk.virtual}/${name}`,
      { follow: false, agentWrite: true },
    );
    const free = await resolveConflict(target.real, "rename");
    if (free === null) return null;
    try {
      await rename(src, free.dest);
    } catch {
      // inbox와 파일 볼륨은 다른 볼륨이다
      await copyFile(src, free.dest);
      await rm(src, { force: true });
    }
    await chmod(free.dest, 0o644).catch(() => undefined);
    const virtual = `${dirOk.virtual === "/" ? "" : dirOk.virtual}/${path.basename(free.dest)}`;
    await deps.search.changed("file", [virtual]).catch(() => undefined);
    const item: KdeReceivedFile = {
      name: path.basename(free.dest),
      path: virtual,
      size: st.size,
      deviceName: deviceName(deviceId),
      at: new Date(now()).toISOString(),
    };
    received.unshift(item);
    received.splice(RECENT_FILES);
    await deps.audit.record({
      action: "kdeconnect.file.received",
      target: virtual,
      meta: { size: st.size, device: item.deviceName },
    });
    const folder = dirOk.virtual;
    await deps.notifications
      .notify({
        category: "kdeconnect.file",
        title: `${item.deviceName ?? "폰"}에서 파일을 받았습니다`,
        body: item.name,
        link: `/app/files?path=${encodeURIComponent(folder)}`,
        severity: "success",
      })
      .catch(() => undefined);
    publish("file", item);
    return item;
  };

  const handleEvent = async (e: KdeBridgeEvent) => {
    switch (e.type) {
      case "devices":
        scheduleRefresh();
        return;
      case "notification": {
        const map = notifs.get(e.deviceId) ?? new Map<string, KdeNotification>();
        const isNew = !map.has(e.notification.id);
        map.set(e.notification.id, e.notification);
        notifs.set(e.deviceId, map);
        publish("notification", { deviceId: e.deviceId, notification: e.notification });
        if (isNew)
          deps.emit?.("kdeconnect.notification", {
            data: {
              phone: {
                device: deviceName(e.deviceId) ?? e.deviceId,
                app: e.notification.appName,
                title: e.notification.title,
                text: e.notification.text || e.notification.ticker,
              },
            },
            summary: `${e.notification.appName} 알림`,
          });
        const s = await settings();
        if (isNew && s.mirrorNotifications) {
          const n = e.notification;
          const title =
            n.title === "" || n.title === n.appName ? n.appName : `${n.appName} · ${n.title}`;
          await deps.notifications
            .notify({
              category: "kdeconnect.phone",
              title: title.slice(0, 200) || "폰 알림",
              body: (n.text || n.ticker).slice(0, 1000),
              link: `/app/kdeconnect?device=${encodeURIComponent(e.deviceId)}`,
              tag: `kdeconnect.${e.deviceId}.${n.id}`,
            })
            .catch((err: unknown) => logger.warn({ err }, "kdeconnect mirror failed"));
        }
        return;
      }
      case "notificationRemoved":
        notifs.get(e.deviceId)?.delete(e.id);
        publish("notification", { deviceId: e.deviceId, removed: e.id });
        return;
      case "pairingRequest": {
        if (lastStatus === null) await bridgeStatus().catch(() => null);
        await deps.notifications
          .notify({
            category: "kdeconnect.pairing",
            title: "폰이 페어링을 요청합니다",
            body: `${deviceName(e.deviceId) ?? e.deviceId} — 폰 앱에서 확인 코드를 비교하고 수락하세요`,
            link: `/app/kdeconnect?device=${encodeURIComponent(e.deviceId)}`,
            severity: "warning",
            tag: `kdeconnect.pair.${e.deviceId}`,
          })
          .catch(() => undefined);
        scheduleRefresh();
        return;
      }
      case "file":
        await ingest(e.name, e.deviceId).catch((err: unknown) =>
          logger.warn(
            { err: err instanceof Error ? err.message : String(err) },
            "kdeconnect ingest failed",
          ),
        );
        return;
      case "sms": {
        // 짧은 시간에 몰려 오는 문자(대화 불러오기)는 대화마다 한 번만 알린다
        const k = `${e.deviceId}:${e.message.threadId}`;
        if (!smsTimers.has(k)) {
          const deviceId = e.deviceId;
          const threadId = e.message.threadId;
          const t = setTimeout(() => {
            smsTimers.delete(k);
            publish("sms", { deviceId, threadId });
          }, 300);
          t.unref();
          smsTimers.set(k, t);
        }
        return;
      }
      case "clipboard": {
        const s = await settings();
        if (!s.clipboardFromPhone) return;
        clipboard = { text: e.text, at: new Date(now()).toISOString() };
        publish("clipboard", clipboard);
        return;
      }
    }
  };

  const sweep = async () => {
    const inbox = deps.inboxDir;
    if (inbox === null) return;
    const names = await readdir(inbox).catch(() => [] as string[]);
    for (const n of names) {
      const st = await lstat(path.join(inbox, n)).catch(() => null);
      if (st === null || !st.isFile() || now() - st.mtimeMs < SWEEP_MIN_AGE_MS) continue;
      await ingest(n, null).catch(() => undefined);
    }
  };

  return {
    configured: client !== null,
    settings,
    health: async () =>
      client === null
        ? { ok: false, reason: "폰 연결(kdeconnect) 서비스가 구성되지 않았습니다" }
        : client.health(),
    status: async () => {
      if (client === null)
        return {
          configured: false,
          reachable: false,
          daemon: false,
          selfId: null,
          name: null,
          addresses: [],
          devices: [],
          notifications: {},
          clipboard: null,
          received: [...received],
          error: null,
        };
      let s: KdeBridgeStatus | null = null;
      let error: string | null = null;
      try {
        s = await client.status();
        lastStatus = s;
      } catch (err) {
        error = err instanceof Error ? err.message : "kdeconnect 서비스에 연결할 수 없습니다";
      }
      const notifications: Record<string, KdeNotification[]> = {};
      for (const [id, m] of notifs) notifications[id] = [...m.values()].toReversed();
      return {
        configured: true,
        reachable: s !== null,
        daemon: s?.daemon ?? false,
        selfId: s?.selfId ?? null,
        name: s?.name ?? null,
        addresses: s?.addresses ?? [],
        devices: s?.devices ?? [],
        notifications,
        clipboard,
        received: [...received],
        error,
      };
    },
    setAddresses: async (addresses, req) => {
      await need().setAddresses(addresses).catch(mapBridgeError);
      await deps.audit.record({
        action: "kdeconnect.addresses",
        meta: { addresses },
        req: req ?? null,
      });
      scheduleRefresh();
    },
    setName: async (name, req) => {
      await need().setName(name).catch(mapBridgeError);
      await deps.audit.record({ action: "kdeconnect.name", target: name, req: req ?? null });
      scheduleRefresh();
    },
    refresh: async () => {
      await need().refresh().catch(mapBridgeError);
    },
    pair: async (id, action, req) => {
      const before = await bridgeStatus();
      const d = before.devices.find((x) => x.id === id);
      if (d === undefined) throw new AppError(ErrorCode.NotFound, "기기를 찾을 수 없습니다");
      await need().pair(id, action).catch(mapBridgeError);
      await deps.audit.record({
        action: `kdeconnect.pair.${action}`,
        target: d.name,
        meta: { deviceId: id, verificationKey: d.verificationKey },
        req: req ?? null,
      });
      if (action === "unpair" || action === "reject") notifs.delete(id);
      scheduleRefresh();
    },
    ping: async (id) => {
      await need().ping(id, "Desk Station에서 핑").catch(mapBridgeError);
    },
    dismiss: async (id, nid) => {
      await need().dismiss(id, nid).catch(mapBridgeError);
      notifs.get(id)?.delete(nid);
      publish("notification", { deviceId: id, removed: nid });
    },
    describeShare: async (virtualPath, deviceId) => {
      const target = await resolveUserFile(deps.filesRoot, virtualPath);
      const st = await lstat(target.real);
      if (!st.isFile()) throw new AppError(ErrorCode.ValidationFailed, "파일만 보낼 수 있습니다");
      const device = await findDevice(deviceId);
      return { virtual: target.virtual, size: st.size, device };
    },
    share: async (id, virtualPath, req, by = "user") => {
      const target = await resolveUserFile(deps.filesRoot, virtualPath);
      const st = await lstat(target.real);
      if (!st.isFile()) throw new AppError(ErrorCode.ValidationFailed, "파일만 보낼 수 있습니다");
      const device = await findDevice(id);
      const r = await need().share(device.id, target.virtual).catch(mapBridgeError);
      await deps.audit.record({
        action: "kdeconnect.share",
        target: target.virtual,
        meta: { device: device.name, size: r.size, by },
        req: req ?? null,
      });
      return { ...r, device: device.name };
    },
    sendClipboard: async (id, text, req) => {
      const device = await findDevice(id);
      await need().sendClipboard(device.id, text).catch(mapBridgeError);
      // 내용은 남기지 않는다 (길이만)
      await deps.audit.record({
        action: "kdeconnect.clipboard.send",
        target: device.name,
        meta: { length: text.length },
        req: req ?? null,
      });
    },
    contacts: async (id, req) => {
      const device = await findDevice(id);
      const r = await need().contacts(device.id).catch(mapBridgeError);
      await deps.audit.record({
        action: "kdeconnect.contacts.fetch",
        target: device.name,
        meta: { count: r.vcards.length, stale: r.stale },
        req: req ?? null,
      });
      const vcf = r.vcards
        .map((v) => v.vcard.trim())
        .filter((v) => v.startsWith("BEGIN:VCARD"))
        .join("\r\n");
      return { vcf, count: r.vcards.length, stale: r.stale };
    },
    smsConversations: async (id) => {
      await requireSms(id);
      return need().smsConversations(id).catch(mapBridgeError);
    },
    smsThread: async (id, threadId, limit) => {
      await requireSms(id);
      return need().smsThread(id, threadId, limit).catch(mapBridgeError);
    },
    smsDevice: (id) => requireSms(id),
    sendSms: async (id, addresses, text, req, by = "user") => {
      const device = await requireSms(id);
      await need().sendSms(device.id, addresses, text).catch(mapBridgeError);
      // 본문은 남기지 않는다 (받는 사람과 길이만)
      await deps.audit.record({
        action: "kdeconnect.sms.send",
        target: addresses.join(", ").slice(0, 300),
        meta: { device: device.name, length: text.length, by },
        req: req ?? null,
      });
      return { device: device.name };
    },
    ingest,
    handleEvent,
    start: () => {
      if (client === null || stopEvents !== null) return;
      stopEvents = client.events({
        onEvent: (e) => void handleEvent(e).catch(() => undefined),
        onState: (up) => {
          if (up) {
            void sweep();
            scheduleRefresh();
          } else publish("changed");
        },
      });
    },
    stop: () => {
      stopEvents?.();
      stopEvents = null;
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      for (const t of smsTimers.values()) clearTimeout(t);
      smsTimers.clear();
    },
  };
}
