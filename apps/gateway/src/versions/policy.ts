import { extName, isReservedPath, isSameOrInside } from "@desk/module-files/shared/paths";
import type { VersionsSettings } from "../modules/core-modules.ts";

// 버전 기록 대상 판단 (T11.7). 경로는 정규화된 파일 볼륨 가상 경로다.

const MB = 1024 * 1024;
const NOTE_EXT = new Set(["md", "markdown"]);

export type TrackDecision = { ok: true } | { ok: false; reason: string };

const norm = (p: string) =>
  `/${p
    .normalize("NFC")
    .split("/")
    .filter((s) => s !== "")
    .join("/")}`;

export function trackDecision(
  virtual: string,
  size: number | null,
  s: VersionsSettings,
): TrackDecision {
  if (!s.enabled) return { ok: false, reason: "버전 기록이 꺼져 있습니다" };
  if (virtual === "/" || isReservedPath(virtual))
    return { ok: false, reason: "내부 폴더는 기록하지 않습니다" };
  const ext = extName(virtual);
  if (!s.trackAllFiles && !NOTE_EXT.has(ext))
    return { ok: false, reason: "메모(.md)만 기록하도록 설정되어 있습니다" };
  if (ext !== "" && s.excludeExtensions.includes(ext))
    return { ok: false, reason: `제외한 확장자입니다 (.${ext})` };
  const segments = virtual.split("/").filter(Boolean);
  const names = new Set(s.excludeFolderNames.map((n) => n.normalize("NFC")));
  if (segments.slice(0, -1).some((seg) => names.has(seg)))
    return { ok: false, reason: "제외한 폴더 안의 파일입니다" };
  const disabled = s.disabledFolders.map(norm).find((d) => isSameOrInside(d, virtual));
  if (disabled !== undefined)
    return { ok: false, reason: `버전 기록을 끈 폴더입니다 (${disabled})` };
  if (size !== null && size > s.maxFileMb * MB)
    return { ok: false, reason: `크기 상한(${s.maxFileMb}MB)보다 큽니다` };
  return { ok: true };
}

/** 이 폴더(또는 상위)가 기록 꺼짐인가. 어느 항목 때문인지 돌려준다 */
export function disabledBy(virtual: string, s: VersionsSettings): string | null {
  return s.disabledFolders.map(norm).find((d) => isSameOrInside(d, virtual)) ?? null;
}

export { norm as normalizeFolder };
