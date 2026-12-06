import { z } from "zod";

// 8단계: kdeconnect (SPEC 7.13, ADR 040) 공용 스키마.
// services/kdeconnect 브리지 ↔ gateway ↔ 웹이 같은 형식을 쓴다. 브리지 응답도 gateway가 이 스키마로 검증한다.

/** D-Bus 경로에 쓰이는 기기 ID (kdeconnectd가 [A-Za-z0-9_] 밖의 글자를 `_`로 바꾼다) */
export const KDE_DEVICE_ID = /^[A-Za-z0-9_]{16,64}$/;
/** 알림 공개 ID (kdeconnectd가 1부터 매기는 번호) */
export const KDE_NOTIFICATION_ID = /^[0-9]{1,10}$/;

/** 제어 문자(U+0000~U+001F, U+007F)가 있는가 */
export function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 32 || c === 127) return true;
  }
  return false;
}

export const kdeconnectSettingsSchema = z.object({
  mirrorNotifications: z.boolean().default(true).meta({
    title: "폰 알림 미러링",
    description: "페어링한 폰의 알림을 알림 센터(kdeconnect.phone)에 함께 띄운다",
  }),
  receiveDir: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine(
      (v) => v.startsWith("/") && !v.includes("\\") && !hasControlChar(v),
      "/로 시작하는 파일 볼륨 경로여야 합니다",
    )
    .default("/폰에서 받은 파일")
    .meta({ title: "받은 파일 폴더", description: "폰에서 보낸 파일을 둘 파일 볼륨 폴더" }),
  clipboardFromPhone: z.boolean().default(true).meta({
    title: "폰 클립보드 받기",
    description: "폰에서 복사한 글을 폰 앱에 보여 준다 (서버에 저장하지 않고 메모리에만 둔다)",
  }),
  agentTools: z.boolean().default(true).meta({
    title: "에이전트 폰 도구",
    description:
      "에이전트가 파일을 폰으로 보내는 send_phone_file, 문자를 보내는 send_sms. 호출마다 승인 + 본인 확인이 필요하다",
  }),
  sms: z.boolean().default(true).meta({
    title: "문자",
    description: "폰 문자 대화를 보고 보낸다. 끄면 문자 API와 send_sms가 막힌다",
  }),
});
export type KdeconnectSettings = z.infer<typeof kdeconnectSettingsSchema>;

export const KDE_PAIR_STATES = ["notPaired", "requested", "requestedByPeer", "paired"] as const;
export type KdePairState = (typeof KDE_PAIR_STATES)[number];

export const kdeBatterySchema = z.object({
  /** 0~100, 모르면 -1 */
  charge: z.number().int().min(-1).max(100),
  charging: z.boolean(),
});

export const kdeDeviceSchema = z.object({
  id: z.string().regex(KDE_DEVICE_ID),
  name: z.string().max(64),
  type: z.string().max(32),
  reachable: z.boolean(),
  paired: z.boolean(),
  pairState: z.enum(KDE_PAIR_STATES),
  /** 페어링 확인 코드 (양쪽 화면에서 같은지 본다). 페어링 중이거나 페어링됐을 때만 */
  verificationKey: z.string().max(64).nullable(),
  addresses: z.array(z.string().max(64)).max(16),
  battery: kdeBatterySchema.nullable(),
  plugins: z.array(z.string().max(64)).max(64),
});
export type KdeDevice = z.infer<typeof kdeDeviceSchema>;

export const kdeNotificationSchema = z.object({
  id: z.string().regex(KDE_NOTIFICATION_ID),
  appName: z.string().max(200),
  title: z.string().max(1000),
  text: z.string().max(10_000),
  ticker: z.string().max(10_000),
  dismissable: z.boolean(),
});
export type KdeNotification = z.infer<typeof kdeNotificationSchema>;

/** 브리지 GET /status */
export const kdeBridgeStatusSchema = z.object({
  daemon: z.boolean(),
  selfId: z.string().max(64).nullable(),
  name: z.string().max(64).nullable(),
  addresses: z.array(z.string().max(64)).max(16),
  devices: z.array(kdeDeviceSchema).max(64),
});
export type KdeBridgeStatus = z.infer<typeof kdeBridgeStatusSchema>;

// ── 문자 (ADR 041) ──

/** 안드로이드 문자 종류: 1 받은 문자, 2 보낸 문자, 3 임시, 4 보낼 편지함, 5 실패, 6 대기 */
export const SMS_OUTGOING_TYPES: readonly number[] = [2, 3, 4, 5, 6];

export const kdeSmsMessageSchema = z.object({
  threadId: z.number().int(),
  id: z.number().int(),
  body: z.string().max(20_000),
  addresses: z.array(z.string().max(64)).max(32),
  /** ms epoch */
  date: z.number(),
  type: z.number().int(),
  read: z.boolean(),
  outgoing: z.boolean(),
});
export type KdeSmsMessage = z.infer<typeof kdeSmsMessageSchema>;

/** 문자 받는 사람: 전화번호(숫자, +, 공백, -, 괄호) 또는 단축 번호. 숫자 3~20자리 🔒 */
export const smsAddressSchema = z
  .string()
  .trim()
  .max(32)
  .refine((v) => {
    if (!/^\+?[0-9 ()-]+$/.test(v)) return false;
    const digits = v.replace(/\D/g, "").length;
    return digits >= 3 && digits <= 20;
  }, "전화번호 형식이 아닙니다");

export const smsSendSchema = z.object({
  addresses: z.array(smsAddressSchema).min(1).max(10),
  text: z.string().min(1).max(2000),
});

/** 브리지 → gateway 이벤트 (WS /events, JSON 텍스트 프레임) */
export const kdeBridgeEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("devices") }),
  z.object({
    type: z.literal("notification"),
    deviceId: z.string().regex(KDE_DEVICE_ID),
    notification: kdeNotificationSchema,
  }),
  z.object({
    type: z.literal("notificationRemoved"),
    deviceId: z.string().regex(KDE_DEVICE_ID),
    id: z.string().regex(KDE_NOTIFICATION_ID),
  }),
  z.object({ type: z.literal("pairingRequest"), deviceId: z.string().regex(KDE_DEVICE_ID) }),
  /** 받은 파일 (inbox 볼륨 기준 파일 이름) */
  z.object({
    type: z.literal("file"),
    deviceId: z.string().regex(KDE_DEVICE_ID).nullable(),
    name: z.string().min(1).max(255),
  }),
  /** 폰에서 온 클립보드 (데스크가 넣은 값은 보내지 않는다) */
  z.object({ type: z.literal("clipboard"), text: z.string().max(1_000_000) }),
  /** 문자 대화가 생기거나 바뀜 (새 문자, 보낸 문자, 기록 불러오기) */
  z.object({
    type: z.literal("sms"),
    deviceId: z.string().regex(KDE_DEVICE_ID),
    message: kdeSmsMessageSchema,
  }),
]);
export type KdeBridgeEvent = z.infer<typeof kdeBridgeEventSchema>;

/** 브리지 POST /devices/:id/contacts 응답 */
export const kdeContactsSchema = z.object({
  vcards: z
    .array(z.object({ uid: z.string().max(200), vcard: z.string().max(200_000) }))
    .max(20_000),
  /** 시간 안에 폰이 응답하지 않아 캐시만 돌려줬다 */
  stale: z.boolean(),
});
export type KdeContacts = z.infer<typeof kdeContactsSchema>;

export const kdeReceivedFileSchema = z.object({
  name: z.string(),
  /** 파일 볼륨 가상 경로 */
  path: z.string(),
  size: z.number(),
  deviceName: z.string().nullable(),
  at: z.string(),
});
export type KdeReceivedFile = z.infer<typeof kdeReceivedFileSchema>;

/** gateway GET /api/kdeconnect/status */
export const kdeconnectStatusSchema = z.object({
  configured: z.boolean(),
  /** 브리지(kdeconnect 컨테이너)에 닿는가 */
  reachable: z.boolean(),
  daemon: z.boolean(),
  selfId: z.string().nullable(),
  name: z.string().nullable(),
  addresses: z.array(z.string()),
  devices: z.array(kdeDeviceSchema),
  notifications: z.record(z.string(), z.array(kdeNotificationSchema)),
  clipboard: z.object({ text: z.string(), at: z.string() }).nullable(),
  received: z.array(kdeReceivedFileSchema),
  error: z.string().nullable(),
});
export type KdeconnectStatus = z.infer<typeof kdeconnectStatusSchema>;

// ── 주소 검증 (폰 tailnet IP) 🔒 ──

function ipv4Parts(s: string): number[] | null {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return null;
  const p = s.split(".").map(Number);
  return p.every((n) => n >= 0 && n <= 255) ? p : null;
}

const splitWords = (h: string): string[] => (h === "" ? [] : h.split(":"));

function ipv6Words(s: string): number[] | null {
  if (!/^[0-9a-fA-F:]+$/.test(s) || s.length > 39) return null;
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = splitWords(halves[0] ?? "");
  const tail = halves.length === 2 ? splitWords(halves[1] ?? "") : [];
  if ([...head, ...tail].some((w) => !/^[0-9a-fA-F]{1,4}$/.test(w))) return null;
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? fill !== 0 : fill < 1) return null;
  return [...head, ...Array<string>(fill).fill("0"), ...tail].map((w) => parseInt(w, 16));
}

/** Tailscale 주소 (100.64.0.0/10, fd7a:115c:a1e0::/48) */
export function isTailnetAddress(addr: string): boolean {
  const a = addr.startsWith("::ffff:") ? addr.slice(7) : addr;
  const v4 = ipv4Parts(a);
  if (v4 !== null) return v4[0] === 100 && ((v4[1] ?? 0) & 0xc0) === 64;
  const v6 = ipv6Words(a);
  return v6 !== null && v6[0] === 0xfd7a && v6[1] === 0x115c && v6[2] === 0xa1e0;
}

/**
 * 폰 주소로 등록할 수 있는가: IP 리터럴만(호스트명 X), tailnet(100.64/10, fd7a:115c:a1e0::/48) 또는 사설망
 * (10/8, 172.16/12, 192.168/16, fc00::/7). 공인/루프백/링크 로컬/멀티캐스트/브로드캐스트는 거부한다
 * (kdeconnectd가 이 주소로 UDP identity를 보내므로 인터넷의 임의 호스트를 겨누지 못하게).
 */
export function isAllowedPhoneAddress(addr: string): boolean {
  if (isTailnetAddress(addr)) return true;
  const v4 = ipv4Parts(addr);
  if (v4 !== null) {
    const [a = 0, b = 0, , d = 0] = v4;
    if (d === 0 || d === 255) return false;
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  const v6 = ipv6Words(addr);
  if (v6 === null) return false;
  return ((v6[0] ?? 0) & 0xfe00) === 0xfc00;
}

export const phoneAddressSchema = z
  .string()
  .trim()
  .max(39)
  .refine(isAllowedPhoneAddress, "폰의 tailnet IP(100.x.y.z) 또는 사설망 IP만 등록할 수 있습니다");
