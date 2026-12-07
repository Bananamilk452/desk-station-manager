import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { RestoreProgress } from "@desk/shared";
import { z } from "zod";

// 유지보수 모드 (T14.8, ADR 054). 전체 복원 동안 웹은 안내 화면만, API는 상태 확인 외에 503(MAINTENANCE).
// 복원 도중 gateway가 죽으면 다음 기동 때 표시 파일을 보고 "복원 중단" 상태로 잠근 채 시작한다(반쯤 바뀐 데이터로 쓰지 않게).

export const MAINTENANCE_FILE = "maintenance.json";
export const RESTORE_NOTICE_FILE = "restore-notice.json";

const markerSchema = z.object({
  reason: z.enum(["restore", "restore_interrupted"]),
  since: z.string(),
});

const noticeSchema = z.object({
  at: z.string(),
  fromVersion: z.string(),
  originChanged: z.boolean(),
  reindex: z.boolean().default(true),
});
export type RestoreNotice = z.infer<typeof noticeSchema>;

export interface MaintenanceState {
  reason: "restore" | "restore_interrupted";
  since: string;
}

export interface MaintenanceService {
  state: () => MaintenanceState | null;
  progress: () => RestoreProgress;
  setProgress: (p: Partial<RestoreProgress>) => void;
  /** 유지보수 모드에 들어간다. 표시 파일을 남기고 워커/동기화를 멈춘다 */
  enter: () => Promise<void>;
  /** 표시 파일을 다시 쓴다 (config 볼륨을 바꾼 직후) */
  persist: () => void;
  /** 복원이 실패했지만 데이터는 아직 바뀌지 않았을 때만 부른다 */
  leave: () => Promise<void>;
  /** 복원을 마쳤다: 표시 파일을 지우고 다음 기동 안내를 남긴다 */
  complete: (notice: Omit<RestoreNotice, "reindex">) => void;
  /** 직전 복원 안내 (한 번 읽으면 reindex 표시는 지운다) */
  notice: () => RestoreNotice | null;
  clearNotice: () => void;
  /** 다음 기동 때 재인덱싱을 할지. 부르면 표시를 지운다 */
  takeReindex: () => boolean;
}

function read<T>(p: string, schema: z.ZodType<T>): T | null {
  try {
    const r = schema.safeParse(JSON.parse(readFileSync(p, "utf8")));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

export function createMaintenanceService(deps: {
  configDir: string;
  /** 워커, 모듈 동기화, 검색, 폰 연결 등 쓰기를 만드는 것들을 멈춘다 */
  stopBackground: () => Promise<void>;
  /** 멈춘 것을 다시 켠다 (복원 실패 시) */
  resumeBackground: () => Promise<void>;
}): MaintenanceService {
  const file = path.join(deps.configDir, MAINTENANCE_FILE);
  const noticeFile = path.join(deps.configDir, RESTORE_NOTICE_FILE);

  // 기동 때 표시 파일이 남아 있으면 복원이 중간에 끊긴 것이다
  const leftover = read(file, markerSchema);
  let state: MaintenanceState | null =
    leftover === null ? null : { reason: "restore_interrupted", since: leftover.since };
  let progress: RestoreProgress = {
    phase: leftover === null ? "idle" : "failed",
    message:
      leftover === null
        ? ""
        : "이전 복원이 끝나지 않았습니다. CLI로 다시 복원하세요 (docs/backup.md)",
    error: null,
    startedAt: leftover?.since ?? null,
  };
  let notice = read(noticeFile, noticeSchema);

  return {
    state: () => state,
    progress: () => progress,
    setProgress: (p) => {
      progress = { ...progress, ...p };
    },
    enter: async () => {
      const since = new Date().toISOString();
      writeFileSync(file, JSON.stringify({ reason: "restore", since }), { mode: 0o600 });
      state = { reason: "restore", since };
      await deps.stopBackground();
    },
    persist: () => {
      if (state !== null)
        writeFileSync(file, JSON.stringify({ reason: "restore", since: state.since }), {
          mode: 0o600,
        });
    },
    leave: async () => {
      rmSync(file, { force: true });
      state = null;
      await deps.resumeBackground();
    },
    complete: (n) => {
      writeFileSync(noticeFile, JSON.stringify({ ...n, reindex: true }), { mode: 0o600 });
      rmSync(file, { force: true });
    },
    notice: () => notice,
    clearNotice: () => {
      notice = null;
      rmSync(noticeFile, { force: true });
    },
    takeReindex: () => {
      if (notice === null || !notice.reindex) return false;
      notice = { ...notice, reindex: false };
      writeFileSync(noticeFile, JSON.stringify(notice), { mode: 0o600 });
      return true;
    },
  };
}
