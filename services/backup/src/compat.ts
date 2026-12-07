import type { BackupManifest } from "./contract.ts";

// 복원 버전 호환성 (T14.10, ADR 054) 🔒. gateway(마법사/유지보수 모드)와 CLI 복원이 같은 규칙을 쓴다.

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function isSemver(v: string): boolean {
  return SEMVER.test(v.replace(/^v/, ""));
}

/** semver 비교 (a < b → 음수). 프리릴리스는 정식보다 낮다. 형식이 틀리면 null */
export function compareSemver(a: string, b: string): number | null {
  const ma = SEMVER.exec(a.replace(/^v/, ""));
  const mb = SEMVER.exec(b.replace(/^v/, ""));
  if (ma === null || mb === null) return null;
  for (let i = 1; i <= 3; i++) {
    const d = Number(ma[i]) - Number(mb[i]);
    if (d !== 0) return d;
  }
  const pa = ma[4];
  const pb = mb[4];
  if (pa === pb) return 0;
  if (pa === undefined) return 1;
  if (pb === undefined) return -1;
  const sa = pa.split(".");
  const sb = pb.split(".");
  for (let i = 0; i < Math.max(sa.length, sb.length); i++) {
    const x = sa[i];
    const y = sb[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x) ? Number(x) : null;
    const ny = /^\d+$/.test(y) ? Number(y) : null;
    if (nx !== null && ny !== null) {
      if (nx !== ny) return nx - ny;
    } else if (nx !== null) return -1;
    else if (ny !== null) return 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export interface CompatResult {
  ok: boolean;
  /** 백업이 오래되어 복원 뒤 마이그레이션을 앞으로 실행한다 */
  willMigrate: boolean;
  message: string;
}

/**
 * 새 버전 백업은 거부(마이그레이션을 되돌릴 수 없다), 이전 버전은 복원 뒤 마이그레이션.
 * 마이그레이션 기록이 갈라졌으면(같은 순번에 다른 태그) 거부한다.
 * `tags`는 이 버전이 아는 마이그레이션 태그 목록(저널 순서).
 */
export function checkCompat(
  manifest: Pick<BackupManifest, "appVersion" | "migration">,
  current: { appVersion: string; tags: readonly string[] },
): CompatResult {
  const count = current.tags.length;
  const m = manifest.migration;
  if (m.count > count)
    return {
      ok: false,
      willMigrate: false,
      message: `더 새 버전(${manifest.appVersion})에서 만든 백업입니다. 서버를 그 버전 이상으로 올린 뒤 복원하세요`,
    };
  if (m.count > 0 && (current.tags[m.count - 1] ?? null) !== m.last)
    return {
      ok: false,
      willMigrate: false,
      message: "백업의 마이그레이션 기록이 이 버전과 다릅니다 (다른 갈래의 빌드)",
    };
  const cmp = compareSemver(manifest.appVersion, current.appVersion);
  if (cmp !== null && cmp > 0)
    return {
      ok: false,
      willMigrate: false,
      message: `더 새 버전(${manifest.appVersion})에서 만든 백업입니다 (현재 ${current.appVersion})`,
    };
  const willMigrate = m.count < count;
  return {
    ok: true,
    willMigrate,
    message: willMigrate
      ? `이전 버전(${manifest.appVersion}) 백업입니다. 복원한 뒤 마이그레이션 ${count - m.count}개를 실행합니다`
      : `같은 버전(${manifest.appVersion}) 백업입니다`,
  };
}
