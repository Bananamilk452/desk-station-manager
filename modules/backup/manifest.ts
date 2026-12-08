import { defineModule } from "@desk/module-sdk";
import { z } from "zod";

// 전체 백업 + 업그레이드 (SPEC 7.22, ADR 054, 055). 실행기는 gateway 코어(`/api/backup`)와 backup 컨테이너이고
// 이 모듈은 앱 화면, 설정, 알림 카테고리만 선언한다.

/** 5필드 cron (분 시 일 월 요일). 자세한 검사는 gateway가 cron-parser로 한다 */
const cron = z
  .string()
  .trim()
  .regex(/^(\S+\s+){4}\S+$/, "cron 5필드 (분 시 일 월 요일)");

export const backupSettingsSchema = z.object({
  scheduleEnabled: z.boolean().default(true).meta({ title: "정기 백업" }),
  schedule: cron.default("30 3 * * *").meta({
    title: "백업 시각 (cron)",
    description: "기본 매일 03:30 (소유자 시간대)",
  }),
  keepDaily: z.number().int().min(0).max(365).default(7).meta({ title: "일별 보존 (개)" }),
  keepWeekly: z.number().int().min(0).max(260).default(4).meta({ title: "주별 보존 (개)" }),
  keepMonthly: z.number().int().min(0).max(240).default(12).meta({ title: "월별 보존 (개)" }),
  pruneAfterBackup: z.boolean().default(true).meta({
    title: "백업 뒤 보존 정책 적용",
    description: "restic forget --prune",
  }),
  checkSchedule: cron.default("15 5 * * 0").meta({
    title: "저장소 검사 (cron)",
    description: "기본 매주 일요일 05:15 restic check",
  }),
  checkReadDataPercent: z.number().int().min(0).max(100).default(5).meta({
    title: "검사 때 데이터 읽기 비율 (%)",
    description: "0이면 메타데이터만 확인한다",
  }),
  includeHindsight: z.boolean().default(true).meta({
    title: "에이전트 메모리 DB 포함",
    description: "memory 프로필이 켜져 있을 때만",
  }),
  includeKdeconnect: z.boolean().default(false).meta({
    title: "폰 연결 정보 포함 (kdeconnect-state)",
    description: "페어링 정보와 인증서. 끄면 복원 뒤 폰을 다시 페어링한다",
  }),
  exportRetentionHours: z.number().int().min(1).max(168).default(24).meta({
    title: "내보낸 아카이브 보관 (시간)",
    description: "내려받기용 아카이브를 서버에 두는 시간",
  }),
  updateCheck: z.boolean().default(false).meta({
    title: "새 버전 확인",
    description: "하루 한 번 GitHub 릴리스를 조회한다 (기본 꺼짐)",
  }),
});
export type BackupSettings = z.infer<typeof backupSettingsSchema>;

export const manifest = defineModule({
  id: "backup",
  name: "백업",
  version: "0.1.0",
  icon: "💾",
  description: "restic 암호화 전체 백업, 복원, 아카이브 내보내기, 업그레이드 안내",
  app: {
    defaultSize: { w: 1080, h: 720 },
    minSize: { w: 720, h: 460 },
    singleton: true,
    mobile: "basic",
  },
  settings: { scope: "system", schema: backupSettingsSchema },
  actions: [
    {
      id: "backup.open",
      title: "백업 열기",
      keywords: ["backup", "restore", "restic", "upgrade", "백업", "복원", "업그레이드"],
      run: { type: "open-app", appId: "backup" },
    },
  ],
  notifications: [
    {
      id: "backup.failed",
      name: "백업 실패",
      description: "정기/수동 백업이나 저장소 검사가 실패했을 때",
      defaultChannel: "both",
      defaultEnabled: true,
      rateLimitPerMinute: 6,
    },
  ],
});
