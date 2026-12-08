import { z } from "zod";

// 모듈 매니페스트 (SPEC 5.2, ADR 006). 매니페스트는 안정 계약이다. 필드를 바꿀 때는 ADR을 남긴다.
// 이 파일은 서버와 웹이 함께 import하는 공통 부분이다. 서버 전용 필드는 ./server, 웹 전용 필드는 ./web에 있다.

export const MODULE_SDK_API_VERSION = 10;

export const MODULE_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;
/** 알림 카테고리, 액션 ID: `<moduleId>.<name>` */
export const QUALIFIED_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}\.[a-z][a-z0-9_.-]{0,63}$/;

export type SettingsScope = "system" | "device";
export type NotificationChannel = "auto" | "toast" | "push" | "both";
export type NotificationSeverity = "info" | "success" | "warning" | "error";
export type AgentToolRisk = "read" | "write" | "destructive" | "external";

export const NOTIFICATION_CHANNELS = ["auto", "toast", "push", "both"] as const;
export const NOTIFICATION_SEVERITIES = ["info", "success", "warning", "error"] as const;
export const AGENT_TOOL_RISKS = ["read", "write", "destructive", "external"] as const;

export interface AppDef {
  defaultSize: { w: number; h: number };
  minSize?: { w: number; h: number };
  /** true면 창을 하나만 연다. 다시 실행하면 기존 창에 포커스한다. */
  singleton?: boolean;
  /**
   * 이 앱이 열 수 있는 파일 확장자 (소문자, 점 없이). 파일 관리자의 "열기"가 `{ path }` 파라미터로 앱을 연다
   * (API v2, ADR 012).
   */
  opens?: string[];
  /**
   * 모바일 셸 지원 (API v10, ADR 052). `full`은 좁은 화면 레이아웃(목록 → 상세, 큰 터치 영역)을 제공하고,
   * `basic`(기본)은 그대로 띄우면서 "데스크톱에서 열기 권장" 안내를 붙인다.
   */
  mobile?: AppMobileSupport;
}

export const APP_MOBILE_SUPPORT = ["full", "basic"] as const;
export type AppMobileSupport = (typeof APP_MOBILE_SUPPORT)[number];

/** 공유 타깃이 받는 파일 (API v10) */
export interface ShareTargetFiles {
  /** MIME 형식 (`image/*`, `application/pdf`, `*\/*`) */
  accept: string[];
  /** 파일 하나의 최대 크기 (바이트) */
  maxBytes: number;
  /** 한 번에 받는 최대 개수 */
  maxCount: number;
}

/**
 * PWA 공유 타깃 저장 위치 (API v10, ADR 052, SPEC 7.15.2). `/share` 화면이 이 목록으로 저장 위치를 보여 주고,
 * 저장은 서버 모듈의 `shareHandlers`(같은 ID)가 한다.
 */
export interface ShareTargetDef {
  /** `<moduleId>.<name>` */
  id: string;
  name: string;
  description?: string;
  /** 받는 형식. 공유 내용에 받을 수 있는 것이 하나라도 있어야 목록에 나온다 */
  accepts: { text?: boolean; url?: boolean; files?: ShareTargetFiles };
}

/** 공유 타깃 파일 크기 상한 (API v10) */
export const SHARE_MAX_FILE_BYTES = 200 * 1024 * 1024;
export const SHARE_MAX_FILES = 20;

const MIME_PATTERN = /^(\*\/\*|[a-z0-9.+-]+\/(\*|[a-z0-9.+-]+))$/;

/** MIME 형식이 accept 목록에 맞는가 (`image/*` 같은 와일드카드 포함). 형식을 모르면(빈 값) `*\/*`만 받는다 */
export function mimeAccepted(accept: readonly string[], mime: string): boolean {
  const m = mime.toLowerCase().split(";")[0]?.trim() ?? "";
  return accept.some((a) => {
    if (a === "*/*") return true;
    if (m === "") return false;
    if (a.endsWith("/*")) return m.startsWith(a.slice(0, -1));
    return a === m;
  });
}

/**
 * 모듈 설정. SPEC의 `schema: JSONSchema7` 대신 zod 스키마를 원본으로 두고, 직렬화할 때 JSON Schema로 바꾼다
 * (ADR 006). 서버는 이 zod 스키마로 저장 전에 검증한다 (SPEC 10절 3항).
 */
export interface ModuleSettingsDef<S extends z.ZodObject = z.ZodObject> {
  schema: S;
  uiSchema?: Record<string, unknown>;
  /** 암호화해 `secrets` 테이블에 따로 저장할 필드 이름 (최상위 필드만) */
  secrets?: string[];
  scope: SettingsScope;
}

export interface ActionDef {
  /** `<moduleId>.<name>` */
  id: string;
  title: string;
  keywords?: string[];
  icon?: string;
  run:
    | { type: "open-app"; appId: string; params?: Record<string, string> }
    | { type: "http"; method: "POST"; path: string; confirm?: string };
}

export interface NotificationCategoryDef {
  /** `<moduleId>.<name>` (예: `mail.new`) */
  id: string;
  name: string;
  description?: string;
  defaultChannel: NotificationChannel;
  defaultEnabled: boolean;
  /** 분당 최대 발송 수 (기본 30) */
  rateLimitPerMinute?: number;
}

export interface NotificationAction {
  id: string;
  title: string;
}

/** 모든 모듈은 이 형식으로만 알림을 보낸다 (SPEC 7.11). 채널은 알림 서비스가 정한다. */
export interface NotifyInput {
  category: string;
  title: string;
  body?: string;
  /** 앱 내부 딥링크 (`/app/<appId>?...` 형식 권장) */
  link?: string;
  actions?: NotificationAction[];
  severity?: NotificationSeverity;
  /** 같은 tag의 읽지 않은 알림은 하나로 묶는다 */
  tag?: string;
}

/**
 * 에이전트 도구 승인 카드 내용 (API v6, ADR 029). 직렬화할 수 있는 값만 둔다.
 * gateway가 이 값의 해시를 승인 시점에 고정하고 실행 직전에 다시 비교한다.
 */
export interface ToolPreview {
  title: string;
  summary?: string;
  /** 통합 diff 형식 (`--- a` / `+++ b` / `@@`) 또는 바뀔 내용 */
  diff?: string;
  fields?: Array<{ label: string; value: string }>;
  /** 앱 딥링크 (`/app/<appId>?...`) */
  links?: Array<{ label: string; uri: string }>;
}

/**
 * 모듈 사이에 주고받는 항목 참조 (API v7, ADR 044). `id`는 각 모듈의 외부 식별자다:
 * mail은 메시지 ID(uuid), note/file은 파일 볼륨 가상 경로(`/Notes/a.md`), event는 `<calendarId>|<uid>`(검색과 같다),
 * task는 할 일 ID.
 */
export const RESOURCE_KINDS = ["mail", "note", "event", "file", "task"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];
export interface ResourceRef {
  kind: ResourceKind;
  id: string;
}

export interface HealthStatus {
  status: "ok" | "degraded" | "down";
  message?: string;
}

/** 대시보드 그리드 열 수 (API v9, ADR 049) */
export const WIDGET_GRID_COLS = 12;

/**
 * 대시보드 위젯 (API v9, ADR 049). 컴포넌트는 웹 모듈의 `widgets[id]`가 lazy로 준다.
 * 크기는 그리드 칸(12열, 행 높이는 셸이 정한다)이다.
 */
export interface WidgetDef {
  /** `<moduleId>.<name>` */
  id: string;
  name: string;
  description?: string;
  size: { w: number; h: number; minW?: number; minH?: number; maxW?: number; maxH?: number };
  /** 새로고침 주기(초). 기본 60. 보이는 위젯만 갱신한다 */
  refreshSec?: number;
  /** 위젯을 누르면 여는 앱 딥링크 (`/app/<appId>?...`) */
  link?: string;
}

export interface ModuleManifest {
  id: string;
  name: string;
  version: string;
  /** 이모지 또는 짧은 문자열 아이콘 */
  icon: string;
  description?: string;
  app?: AppDef;
  settings?: ModuleSettingsDef;
  actions?: ActionDef[];
  notifications?: NotificationCategoryDef[];
  /** API v9 */
  widgets?: WidgetDef[];
  /** API v10 */
  shareTargets?: ShareTargetDef[];
}

export class ManifestError extends Error {
  override name = "ManifestError";
}

function cell(v: number | undefined): boolean {
  return v === undefined || (Number.isInteger(v) && v >= 1 && v <= WIDGET_GRID_COLS);
}

/** 매니페스트 형식을 검사한다. 틀리면 ManifestError. */
export function validateManifest(m: ModuleManifest): void {
  const fail = (msg: string): never => {
    throw new ManifestError(`모듈 '${m.id}': ${msg}`);
  };
  if (!MODULE_ID_PATTERN.test(m.id)) fail("id는 소문자/숫자/하이픈 2~32자여야 합니다");
  if (m.name.trim() === "") fail("name이 비어 있습니다");
  if (m.app !== undefined) {
    const { w, h } = m.app.defaultSize;
    if (!(w >= 200 && h >= 120 && w <= 4000 && h <= 4000)) fail("app.defaultSize 범위 오류");
    for (const ext of m.app.opens ?? []) {
      if (!/^[a-z0-9]{1,16}$/.test(ext))
        fail(`app.opens의 '${ext}'는 점 없는 소문자 확장자여야 합니다`);
    }
  }
  for (const n of m.notifications ?? []) {
    if (!QUALIFIED_ID_PATTERN.test(n.id) || !n.id.startsWith(`${m.id}.`)) {
      fail(`알림 카테고리 '${n.id}'는 '${m.id}.'으로 시작해야 합니다`);
    }
  }
  for (const a of m.actions ?? []) {
    if (!QUALIFIED_ID_PATTERN.test(a.id) || !a.id.startsWith(`${m.id}.`)) {
      fail(`액션 '${a.id}'는 '${m.id}.'으로 시작해야 합니다`);
    }
  }
  if (m.settings !== undefined) {
    const keys = Object.keys(m.settings.schema.shape);
    for (const s of m.settings.secrets ?? []) {
      if (!keys.includes(s)) fail(`settings.secrets의 '${s}'가 스키마에 없습니다`);
    }
  }
  for (const w of m.widgets ?? []) {
    if (!QUALIFIED_ID_PATTERN.test(w.id) || !w.id.startsWith(`${m.id}.`))
      fail(`위젯 '${w.id}'는 '${m.id}.'으로 시작해야 합니다`);
    const s = w.size;
    if (![s.w, s.h, s.minW, s.minH, s.maxW, s.maxH].every(cell))
      fail(`위젯 '${w.id}'의 크기는 1~${WIDGET_GRID_COLS} 칸이어야 합니다`);
    if ((s.minW ?? 1) > s.w || (s.minH ?? 1) > s.h || s.w > (s.maxW ?? 12) || s.h > (s.maxH ?? 12))
      fail(`위젯 '${w.id}'의 기본 크기가 최소/최대 범위 밖입니다`);
    if (w.refreshSec !== undefined && !(w.refreshSec >= 5 && w.refreshSec <= 86_400))
      fail(`위젯 '${w.id}'의 refreshSec는 5~86400초여야 합니다`);
    if (w.link !== undefined && !w.link.startsWith("/app/"))
      fail(`위젯 '${w.id}'의 link는 /app/으로 시작해야 합니다`);
  }
  if (m.app?.mobile !== undefined && !APP_MOBILE_SUPPORT.includes(m.app.mobile))
    fail("app.mobile은 full 또는 basic이어야 합니다");
  for (const t of m.shareTargets ?? []) {
    if (!QUALIFIED_ID_PATTERN.test(t.id) || !t.id.startsWith(`${m.id}.`))
      fail(`공유 타깃 '${t.id}'는 '${m.id}.'으로 시작해야 합니다`);
    const a = t.accepts;
    if (a.text !== true && a.url !== true && a.files === undefined)
      fail(`공유 타깃 '${t.id}'가 받는 형식이 없습니다`);
    if (a.files !== undefined) {
      const f = a.files;
      if (f.accept.length === 0 || !f.accept.every((x) => MIME_PATTERN.test(x)))
        fail(`공유 타깃 '${t.id}'의 files.accept는 MIME 형식이어야 합니다`);
      if (!(Number.isInteger(f.maxBytes) && f.maxBytes >= 1 && f.maxBytes <= SHARE_MAX_FILE_BYTES))
        fail(`공유 타깃 '${t.id}'의 files.maxBytes 범위 오류`);
      if (!(Number.isInteger(f.maxCount) && f.maxCount >= 1 && f.maxCount <= SHARE_MAX_FILES))
        fail(`공유 타깃 '${t.id}'의 files.maxCount는 1~${SHARE_MAX_FILES}이어야 합니다`);
    }
  }
}

/** 매니페스트를 정의한다. 타입 추론과 형식 검사를 함께 한다. */
export function defineModule<const M extends ModuleManifest>(manifest: M): M {
  validateManifest(manifest);
  return manifest;
}

// ── 직렬화 (GET /api/modules) ─────────────────────────────

export const serializedModuleSchema = z.object({
  id: z.string(),
  name: z.string(),
  version: z.string(),
  icon: z.string(),
  description: z.string().optional(),
  app: z
    .object({
      defaultSize: z.object({ w: z.number(), h: z.number() }),
      minSize: z.object({ w: z.number(), h: z.number() }).optional(),
      singleton: z.boolean().optional(),
      opens: z.array(z.string()).optional(),
      mobile: z.enum(APP_MOBILE_SUPPORT).optional(),
    })
    .optional(),
  settings: z
    .object({
      jsonSchema: z.record(z.string(), z.unknown()),
      uiSchema: z.record(z.string(), z.unknown()).optional(),
      secrets: z.array(z.string()),
      scope: z.enum(["system", "device"]),
    })
    .optional(),
  actions: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        keywords: z.array(z.string()).optional(),
        icon: z.string().optional(),
        run: z.discriminatedUnion("type", [
          z.object({
            type: z.literal("open-app"),
            appId: z.string(),
            params: z.record(z.string(), z.string()).optional(),
          }),
          z.object({
            type: z.literal("http"),
            method: z.literal("POST"),
            path: z.string(),
            confirm: z.string().optional(),
          }),
        ]),
      }),
    )
    .optional(),
  notifications: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        description: z.string().optional(),
        defaultChannel: z.enum(NOTIFICATION_CHANNELS),
        defaultEnabled: z.boolean(),
      }),
    )
    .optional(),
  widgets: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        description: z.string().optional(),
        size: z.object({
          w: z.number(),
          h: z.number(),
          minW: z.number().optional(),
          minH: z.number().optional(),
          maxW: z.number().optional(),
          maxH: z.number().optional(),
        }),
        refreshSec: z.number().optional(),
        link: z.string().optional(),
      }),
    )
    .optional(),
  shareTargets: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        description: z.string().optional(),
        accepts: z.object({
          text: z.boolean().optional(),
          url: z.boolean().optional(),
          files: z
            .object({ accept: z.array(z.string()), maxBytes: z.number(), maxCount: z.number() })
            .optional(),
        }),
      }),
    )
    .optional(),
  health: z
    .object({ status: z.enum(["ok", "degraded", "down"]), message: z.string().optional() })
    .optional(),
});

export type SerializedModule = z.infer<typeof serializedModuleSchema>;

/** 매니페스트에서 직렬화 가능한 부분만 뽑는다. 설정 스키마는 JSON Schema로 바꾼다. */
export function serializeManifest(m: ModuleManifest): SerializedModule {
  const out: SerializedModule = { id: m.id, name: m.name, version: m.version, icon: m.icon };
  if (m.description !== undefined) out.description = m.description;
  if (m.app !== undefined) out.app = m.app;
  if (m.settings !== undefined) {
    const jsonSchema: Record<string, unknown> = z.toJSONSchema(m.settings.schema, {
      io: "input",
      unrepresentable: "any",
    });
    out.settings = {
      jsonSchema,
      secrets: m.settings.secrets ?? [],
      scope: m.settings.scope,
      ...(m.settings.uiSchema === undefined ? {} : { uiSchema: m.settings.uiSchema }),
    };
  }
  if (m.actions !== undefined) out.actions = m.actions;
  if (m.notifications !== undefined) {
    out.notifications = m.notifications.map((n) => ({
      id: n.id,
      name: n.name,
      defaultChannel: n.defaultChannel,
      defaultEnabled: n.defaultEnabled,
      ...(n.description === undefined ? {} : { description: n.description }),
    }));
  }
  if (m.widgets !== undefined) out.widgets = m.widgets.map((w) => ({ ...w, size: { ...w.size } }));
  if (m.shareTargets !== undefined)
    out.shareTargets = m.shareTargets.map((t) => ({
      ...t,
      accepts: {
        ...t.accepts,
        ...(t.accepts.files === undefined
          ? {}
          : { files: { ...t.accepts.files, accept: [...t.accepts.files.accept] } }),
      },
    }));
  return out;
}
