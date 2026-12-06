import {
  defineTrigger,
  type AutomationEvent,
  type ModuleAutomationDefs,
} from "@desk/module-sdk/server";
import { hasControlChar } from "@desk/shared";
import { z } from "zod";
import { baseName, isAgentProtectedPath } from "../shared/paths.ts";
import type { ChangedEvent } from "../shared/types.ts";

// files 자동화 트리거 "파일 변경" (SDK v9, SPEC 7.20, T12.4). 변경 감지(chokidar) 이벤트를 받아
// 규칙의 경로 글롭(파일 볼륨 루트 기준)과 이벤트 종류로 거르고, 규칙마다 디바운스한다.
// 파일 이름/내용은 외부(SMB 등)에서 올 수 있어 외부 콘텐츠로 본다.

/**
 * 글롭 검사 🔒: `/`로 시작하는 파일 볼륨 경로만. `..`, `.` 조각, `\`, 제어 문자, 보호 폴더(`/.agent` 등)는 거부한다.
 * `*`는 한 조각 안, `**`는 여러 조각, `?`는 한 글자.
 */
export function validateGlob(glob: string): string | null {
  if (!glob.startsWith("/")) return "경로는 /로 시작해야 합니다";
  if (glob.includes("\\") || hasControlChar(glob)) return "경로에 쓸 수 없는 글자가 있습니다";
  const parts = glob.split("/").slice(1);
  if (parts.some((p) => p === "." || p === "..")) return "경로에 . 또는 ..를 쓸 수 없습니다";
  if (parts.some((p, i) => p === "" && i !== parts.length - 1)) return "빈 경로 조각이 있습니다";
  if (isAgentProtectedPath(glob.replace(/[*?].*$/, "").replace(/\/$/, "") || "/"))
    return "보호 폴더는 감시할 수 없습니다";
  return null;
}

export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i] ?? "";
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        // `/**/`는 0개 이상의 조각, 끝의 `**`는 아래 전부
        if (glob[i + 2] === "/") {
          re += "(?:[^/]+/)*";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else re += "[^/]*";
    } else if (ch === "?") re += "[^/]";
    else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "u");
}

export function globMatches(glob: string, path: string): boolean {
  if (validateGlob(glob) !== null) return false;
  const p = path.normalize("NFC");
  if (isAgentProtectedPath(p)) return false;
  const g = glob.normalize("NFC");
  // 폴더 경로만 주면 그 아래 전부
  const pattern = g.endsWith("/") ? `${g}**` : g;
  return globToRegExp(pattern).test(p);
}

const EVENTS = ["add", "change", "unlink"] as const;
const EVENT_LABEL: Record<(typeof EVENTS)[number], string> = {
  add: "생성",
  change: "수정",
  unlink: "삭제",
};

const configSchema = z.object({
  path: z
    .string()
    .min(1)
    .max(1024)
    .default("/")
    .superRefine((v, ctx) => {
      const e = validateGlob(v);
      if (e !== null) ctx.addIssue({ code: "custom", message: e });
    })
    .meta({
      title: "경로 (글롭)",
      description: "예: /Inbox/**, /Docs/*.pdf. 폴더/로 끝나면 그 아래 전부",
    }),
  events: z
    .array(z.enum(EVENTS))
    .min(1)
    .max(3)
    .default(["add", "change"])
    .meta({ title: "이벤트" }),
  debounceSec: z.number().int().min(0).max(3600).default(10).meta({
    title: "디바운스 (초)",
    description: "같은 파일의 변경을 이 시간 동안 모아 한 번만 실행한다",
  }),
});

const dataSchema = z.object({
  file: z.object({ path: z.string(), event: z.enum(EVENTS) }),
});

export function fileEvent(path: string, event: (typeof EVENTS)[number]): AutomationEvent {
  return {
    data: {
      file: {
        path,
        name: baseName(path),
        event,
        eventLabel: EVENT_LABEL[event],
        link: `/app/files?path=${encodeURIComponent(path.slice(0, path.lastIndexOf("/")) || "/")}`,
        at: new Date().toISOString(),
      },
    },
    resource: { kind: "file", id: path },
    summary: `파일 ${EVENT_LABEL[event]}: ${path}`.slice(0, 200),
  };
}

/** 감시자 배치 → 파일 이벤트 (폴더 이벤트는 뺀다) */
export function fileEventsOf(batch: ChangedEvent): AutomationEvent[] {
  return batch.paths.flatMap((p) =>
    p.event === "add" || p.event === "change" || p.event === "unlink"
      ? [fileEvent(p.path, p.event)]
      : [],
  );
}

export function filesAutomation(recent: () => AutomationEvent[]): ModuleAutomationDefs {
  return {
    triggers: [
      defineTrigger({
        id: "files.changed",
        name: "파일 변경",
        description: "파일 볼륨의 파일이 생기거나 바뀌거나 지워졌을 때 (SMB/터미널 변경 포함)",
        config: configSchema,
        variables: [
          { path: "file.path", label: "경로" },
          { path: "file.name", label: "파일 이름" },
          { path: "file.event", label: "이벤트 (add/change/unlink)" },
          { path: "file.eventLabel", label: "이벤트 이름" },
          { path: "file.link", label: "폴더 링크" },
        ],
        untrusted: true,
        matches: (c, event) => {
          const p = dataSchema.safeParse(event.data);
          if (!p.success) return false;
          return c.events.includes(p.data.file.event) && globMatches(c.path, p.data.file.path);
        },
        debounce: (c, event) => {
          const p = dataSchema.safeParse(event.data);
          return p.success ? { key: p.data.file.path, ms: c.debounceSec * 1000 } : null;
        },
        samples: (c, opts) =>
          Promise.resolve(
            recent()
              .filter((e) => {
                const p = dataSchema.safeParse(e.data);
                return (
                  p.success &&
                  c.events.includes(p.data.file.event) &&
                  globMatches(c.path, p.data.file.path)
                );
              })
              .slice(0, opts.limit),
          ),
      }),
    ],
  };
}
