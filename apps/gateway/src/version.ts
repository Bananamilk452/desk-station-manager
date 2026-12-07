import { readFileSync } from "node:fs";

// 앱 버전 (T14.11). 이미지 태그(`DESK_VERSION`)와 같은 semver이고, 릴리스 워크플로가 태그와 package.json이 같은지 확인한다.

function readVersion(): string {
  try {
    const raw: unknown = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    );
    if (
      typeof raw === "object" &&
      raw !== null &&
      "version" in raw &&
      typeof raw.version === "string"
    )
      return raw.version;
  } catch {
    // 아래 기본값
  }
  return "0.0.0";
}

export const APP_VERSION = readVersion();

export { compareSemver, isSemver } from "@desk/backup/compat";
