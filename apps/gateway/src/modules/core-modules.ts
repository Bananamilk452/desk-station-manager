import { defineModule } from "@desk/module-sdk";
import {
  DEFAULT_MOBILE_PINNED,
  DEFAULT_SPOTLIGHT_HOTKEYS,
  llmSettingsSchema,
  SHELL_MODES,
  SPOTLIGHT_HOTKEYS,
} from "@desk/shared";
import { z } from "zod";
import { DEFAULT_ALLOWLIST, parseCidr } from "../security/ip.ts";

// gateway에 내장된 코어 모듈. 앱은 없고 설정과 알림 카테고리만 선언한다.

export const securityModule = defineModule({
  id: "security",
  name: "보안",
  version: "1.0.0",
  icon: "🔒",
  settings: {
    scope: "system",
    schema: z.object({
      ipAllowlist: z
        .array(z.string().refine((v) => parseCidr(v) !== null, "IP 또는 CIDR 형식이어야 합니다"))
        .min(1)
        .max(100)
        .default([...DEFAULT_ALLOWLIST])
        .meta({
          title: "접속 허용 대역",
          description: "접속을 허용할 IP 대역 (CIDR). 기본은 사설망/루프백",
        }),
    }),
  },
  notifications: [
    {
      id: "security.login_failed",
      name: "로그인 실패 누적",
      description: "로그인 실패가 여러 번 이어지면 알린다",
      defaultChannel: "both",
      defaultEnabled: true,
      rateLimitPerMinute: 4,
    },
    {
      id: "security.recovery_used",
      name: "복구 코드 사용",
      defaultChannel: "both",
      defaultEnabled: true,
    },
  ],
});

export const notificationsModule = defineModule({
  id: "notifications",
  name: "알림",
  version: "1.0.0",
  icon: "🔔",
  settings: {
    scope: "system",
    schema: z.object({
      alwaysBoth: z.boolean().default(false).meta({
        title: "항상 둘 다",
        description: "탭이 열려 있어도 토스트와 Push를 항상 둘 다 보낸다",
      }),
    }),
  },
  notifications: [
    {
      id: "notifications.test",
      name: "테스트 알림",
      defaultChannel: "both",
      defaultEnabled: true,
      rateLimitPerMinute: 10,
    },
  ],
});

export const windowLayoutSchema = z.object({
  appId: z.string().max(64),
  x: z.number(),
  y: z.number(),
  w: z.number().min(100).max(8000),
  h: z.number().min(80).max(8000),
  minimized: z.boolean().default(false),
  maximized: z.boolean().default(false),
  params: z.record(z.string(), z.string()).default({}),
});

export const shellModule = defineModule({
  id: "shell",
  name: "셸",
  version: "1.0.0",
  icon: "🖥️",
  settings: {
    scope: "device",
    schema: z.object({
      theme: z.enum(["system", "light", "dark"]).default("system").meta({ title: "테마" }),
      restoreLayout: z
        .boolean()
        .default(true)
        .meta({ title: "창 배치 복원", description: "다시 열 때 창 배치를 복원" }),
      layout: z.array(windowLayoutSchema).max(30).default([]),
      // T5.13: 스포트라이트 단축키 (설정 > 일반에서 고른다)
      spotlightHotkeys: z
        .array(z.enum(SPOTLIGHT_HOTKEYS))
        .max(SPOTLIGHT_HOTKEYS.length)
        .default(DEFAULT_SPOTLIGHT_HOTKEYS)
        .meta({ title: "스포트라이트 단축키" }),
      // T13.2: 셸 선택. auto는 화면 폭(768px 미만)이나 터치 전용 기기면 모바일 셸
      shellMode: z
        .enum(SHELL_MODES)
        .default("auto")
        .meta({ title: "셸", description: "auto: 화면 폭/터치로 자동 선택" }),
      // T13.3: 모바일 하단 내비게이션 고정 앱 4개 (`home`은 대시보드)
      mobilePinned: z
        .array(z.string().regex(/^[a-z][a-z0-9-]{1,31}$/))
        .max(4)
        .default([...DEFAULT_MOBILE_PINNED])
        .meta({ title: "하단 고정 앱" }),
    }),
    uiSchema: { layout: { "ui:widget": "hidden" }, mobilePinned: { "ui:widget": "hidden" } },
  },
});

/** llm 코어 (SPEC 7.9, ADR 034). 설정 화면은 llm-settings 앱이 `/api/llm`으로 직접 그린다 */
export const llmModule = defineModule({
  id: "llm",
  name: "LLM",
  version: "1.0.0",
  icon: "🧠",
  settings: { scope: "system", schema: llmSettingsSchema },
  notifications: [
    {
      id: "llm.budget",
      name: "LLM 예산",
      description: "월 예산의 80%, 100%에 도달했을 때",
      defaultChannel: "both",
      defaultEnabled: true,
      rateLimitPerMinute: 4,
    },
  ],
});

const folderPath = z.string().min(1).max(4096).startsWith("/");

/** 버전 히스토리 (SPEC 7.18, ADR 046, 047). 화면은 설정 앱 "파일 기록·공유" 탭 */
export const versionsSettingsSchema = z.object({
  enabled: z.boolean().default(true).meta({ title: "버전 기록" }),
  trackAllFiles: z.boolean().default(true).meta({
    title: "모든 파일 기록",
    description: "끄면 메모(.md)만 기록한다",
  }),
  maxFileMb: z.number().int().min(1).max(1024).default(50).meta({ title: "파일 크기 상한(MB)" }),
  excludeExtensions: z
    .array(z.string().regex(/^[a-z0-9]{1,16}$/, "점 없이 소문자 확장자"))
    .max(200)
    .default([
      "mp4",
      "mkv",
      "mov",
      "avi",
      "webm",
      "m4v",
      "wmv",
      "mp3",
      "flac",
      "wav",
      "m4a",
      "iso",
      "dmg",
      "img",
      "vmdk",
      "qcow2",
    ])
    .meta({ title: "제외 확장자" }),
  excludeFolderNames: z
    .array(z.string().min(1).max(255))
    .max(100)
    .default(["node_modules", ".git", ".cache", "__pycache__", ".Trash", ".trash"])
    .meta({
      title: "제외 폴더 이름",
      description: "어느 위치에 있든 이 이름의 폴더 아래는 기록하지 않는다",
    }),
  disabledFolders: z.array(folderPath).max(500).default([]).meta({ title: "기록하지 않는 폴더" }),
  baselineFolders: z.array(folderPath).max(100).default([]).meta({
    title: "기준 버전 폴더",
    description: "노트 볼트와 함께, 처음 켤 때 지금 내용을 기준 버전으로 남길 폴더",
  }),
  noteBundleMinutes: z.number().int().min(0).max(240).default(10).meta({
    title: "메모 저장 묶음 간격(분)",
  }),
  keepAllHours: z.number().int().min(1).max(720).default(24),
  hourlyDays: z.number().int().min(1).max(3650).default(7),
  dailyDays: z.number().int().min(1).max(3650).default(30),
  weeklyDays: z.number().int().min(1).max(3650).default(365),
  maxTotalGb: z.number().min(0).max(100_000).default(20).meta({
    title: "전체 용량 상한(GB)",
    description: "넘으면 오래된 버전부터 지운다. 0이면 상한 없음",
  }),
});
export type VersionsSettings = z.infer<typeof versionsSettingsSchema>;

export const versionsModule = defineModule({
  id: "versions",
  name: "버전 기록",
  version: "1.0.0",
  icon: "🕘",
  settings: { scope: "system", schema: versionsSettingsSchema },
});

/** 공유 링크 (SPEC 7.19, ADR 048). Q7: 공유 경로는 인터넷에서 받는 것이 기본 */
export const SHARE_DEFAULT_ALLOWLIST = ["0.0.0.0/0", "::/0"] as const;

export const shareSettingsSchema = z.object({
  enabled: z.boolean().default(false).meta({ title: "공유 링크" }),
  defaultExpiryDays: z.number().int().min(1).max(365).default(7),
  maxExpiryDays: z.number().int().min(1).max(365).default(30),
  ipAllowlist: z
    .array(z.string().refine((v) => parseCidr(v) !== null, "IP 또는 CIDR 형식이어야 합니다"))
    .min(1)
    .max(100)
    .default([...SHARE_DEFAULT_ALLOWLIST])
    .meta({ title: "공유 경로 허용 대역" }),
  accessLogRetentionDays: z.number().int().min(1).max(3650).default(90),
});
export type ShareSettings = z.infer<typeof shareSettingsSchema>;

export const shareModule = defineModule({
  id: "share",
  name: "공유 링크",
  version: "1.0.0",
  icon: "🔗",
  settings: { scope: "system", schema: shareSettingsSchema },
  notifications: [
    {
      id: "share.accessed",
      name: "공유 링크 다운로드",
      description: "알림을 켠 공유 링크로 누군가 파일을 받았을 때",
      defaultChannel: "both",
      defaultEnabled: true,
      rateLimitPerMinute: 6,
    },
  ],
});

/** 대시보드 위젯 배치 (SPEC 7.21, ADR 051). 기기마다 따로 저장한다 */
export const dashboardItemSchema = z.object({
  /** 위젯 인스턴스 키 (`<widgetId>` 또는 `<widgetId>#2`) */
  i: z.string().min(3).max(120),
  widget: z.string().min(3).max(100),
  x: z.number().int().min(0).max(11),
  y: z.number().int().min(0).max(500),
  w: z.number().int().min(1).max(12),
  h: z.number().int().min(1).max(12),
});

export const dashboardModule = defineModule({
  id: "dashboard",
  name: "대시보드",
  version: "1.0.0",
  icon: "🏠",
  settings: {
    scope: "device",
    schema: z.object({
      enabled: z.boolean().default(true).meta({ title: "바탕화면 위젯" }),
      hideContent: z.boolean().default(false).meta({
        title: "내용 가리기",
        description: "메일 제목, 일정 이름 같은 내용을 숨기고 개수만 보여 준다",
      }),
      /** 없으면(처음 보는 기기) 화면 크기에 맞는 기본 배치 */
      layout: z.array(dashboardItemSchema).max(40).nullable().default(null),
    }),
    uiSchema: { layout: { "ui:widget": "hidden" } },
  },
});

/** 빠른 메모 `/api/capture` (SPEC 7.15.2, ADR 053). iOS 단축어가 API 토큰으로 부른다 */
export const captureSettingsSchema = z.object({
  noteInbox: z
    .string()
    .max(1024)
    .regex(/^\/[^\\]*\.md$/i, "/로 시작하고 .md로 끝나는 파일 볼륨 경로")
    .default("/Inbox/빠른 메모.md")
    .meta({ title: "받은 메모", description: "빠른 메모를 덧붙일 메모 (없으면 만든다)" }),
  taskProject: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .default("받은 할 일")
    .meta({ title: "받은 할 일 프로젝트", description: "없으면 만든다" }),
  fileFolder: folderPath.default("/Inbox").meta({ title: "받은 파일 폴더" }),
  maxFileMb: z.number().int().min(1).max(200).default(25).meta({ title: "파일 크기 상한(MB)" }),
  ipAllowlist: z
    .array(z.string().refine((v) => parseCidr(v) !== null, "IP 또는 CIDR 형식이어야 합니다"))
    .min(1)
    .max(100)
    .default([...DEFAULT_ALLOWLIST])
    .meta({
      title: "빠른 메모 허용 대역",
      description: "/api/capture를 받을 IP 대역. 휴대폰 데이터망에서 쓰려면 넓혀야 한다",
    }),
});
export type CaptureSettings = z.infer<typeof captureSettingsSchema>;

export const captureModule = defineModule({
  id: "capture",
  name: "빠른 메모",
  version: "1.0.0",
  icon: "📥",
  settings: { scope: "system", schema: captureSettingsSchema },
});

/** `/share` 화면의 최근 저장 위치 (기기별, T13.10) */
export const shareTargetSettingsSchema = z.object({
  lastTarget: z.string().max(100).nullable().default(null),
  /** 저장 위치별 최근 옵션 */
  lastOptions: z.record(z.string().max(100), z.record(z.string(), z.unknown())).default({}),
});

export const shareTargetModule = defineModule({
  id: "share-target",
  name: "공유 받기",
  version: "1.0.0",
  icon: "📤",
  settings: {
    scope: "device",
    schema: shareTargetSettingsSchema,
    uiSchema: { lastTarget: { "ui:widget": "hidden" }, lastOptions: { "ui:widget": "hidden" } },
  },
});

/** 시스템 이벤트 (14단계, ADR 055). 업그레이드 결과와 새 버전 알림 */
export const systemModule = defineModule({
  id: "system",
  name: "시스템",
  version: "1.0.0",
  icon: "⚙️",
  notifications: [
    {
      id: "system.upgrade",
      name: "업그레이드",
      description: "업그레이드 결과(성공/롤백)와 새 버전 알림",
      defaultChannel: "both",
      defaultEnabled: true,
      rateLimitPerMinute: 4,
    },
  ],
});

export const CORE_MODULES = [
  securityModule,
  notificationsModule,
  shellModule,
  llmModule,
  versionsModule,
  shareModule,
  dashboardModule,
  captureModule,
  shareTargetModule,
  systemModule,
];
