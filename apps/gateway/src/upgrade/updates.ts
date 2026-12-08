import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { desc, eq, schema, type Database } from "@desk/db";
import type { UpdateInfo } from "@desk/shared";
import { z } from "zod";
import type { AuditService } from "../core/audit.ts";
import type { Logger } from "../logger.ts";
import type { NotificationService } from "../notifications/service.ts";
import { compareSemver, isSemver } from "../version.ts";
import { readAppVersion, writeAppVersion } from "./pre-migrate.ts";

// 업그레이드 기록과 새 버전 확인 (T14.14, T14.15, ADR 055).
// - 기동 때 지난 버전과 다르면 `system.upgrade` 알림/감사 로그 (호스트 스크립트가 남긴 롤백 보고가 있으면 그것을 쓴다)
// - 새 버전 확인은 선택(기본 꺼짐): 하루 한 번 GitHub 릴리스 API를 조회한다. 릴리스 노트는 텍스트로만 보여 준다.

export const UPDATE_CHECK_JOB = "system.update_check";
export const UPGRADE_REPORT_FILE = "upgrade-report.json";
export const DEFAULT_RELEASE_REPO = "Bananamilk452/desk-station-manager";

export const upgradeReportSchema = z.object({
  status: z.enum(["rolled_back", "failed", "succeeded"]),
  from: z.string().max(64),
  to: z.string().max(64),
  message: z.string().max(2000).default(""),
  at: z.string().max(64),
});
export type UpgradeReport = z.infer<typeof upgradeReportSchema>;

const releaseSchema = z.object({
  tag_name: z.string().max(100),
  name: z.string().max(300).nullable().optional(),
  body: z.string().max(200_000).nullable().optional(),
  html_url: z.string().url().max(500),
  published_at: z.string().nullable().optional(),
  draft: z.boolean().optional(),
  prerelease: z.boolean().optional(),
});

export interface UpdateService {
  /** 기동 때 한 번: 업그레이드/롤백 기록 */
  recordStartup: () => Promise<void>;
  info: () => Promise<UpdateInfo>;
  check: () => Promise<UpdateInfo>;
}

interface CachedLatest {
  version: string;
  name: string;
  notes: string;
  url: string;
  publishedAt: string | null;
}

export function createUpdateService(deps: {
  db: Database;
  audit: AuditService;
  notifications: NotificationService;
  logger: Logger;
  configDir: string;
  appVersion: string;
  enabled: () => Promise<boolean>;
  repo: string;
  fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
}): UpdateService {
  const f = deps.fetchFn ?? fetch;
  let latest: CachedLatest | null = null;
  let checkedAt: string | null = null;
  let error: string | null = null;
  let notifiedFor: string | null = null;

  const history = async (): Promise<UpdateInfo["history"]> => {
    const rows = await deps.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "system.upgrade"))
      .orderBy(desc(schema.auditLog.id))
      .limit(10);
    return rows.map((r) => {
      const m = r.meta ?? {};
      const str = (k: string) => (typeof m[k] === "string" ? m[k] : null);
      return {
        at: r.at.toISOString(),
        from: str("from"),
        to: str("to"),
        success: r.success,
        message: str("message"),
      };
    });
  };

  const info = async (): Promise<UpdateInfo> => {
    const enabled = await deps.enabled();
    const cmp = latest === null ? null : compareSemver(latest.version, deps.appVersion);
    return {
      current: deps.appVersion,
      enabled,
      latest,
      updateAvailable: cmp !== null && cmp > 0,
      checkedAt,
      error,
      history: await history(),
    };
  };

  const check = async (): Promise<UpdateInfo> => {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(deps.repo)) {
      error = "릴리스 저장소 이름 형식 오류";
      return info();
    }
    try {
      const res = await f(`https://api.github.com/repos/${deps.repo}/releases/latest`, {
        headers: {
          accept: "application/vnd.github+json",
          "user-agent": "desk-station-update-check",
        },
        redirect: "follow",
        signal: AbortSignal.timeout(15_000),
      });
      checkedAt = new Date().toISOString();
      if (res.status === 404) {
        latest = null;
        error = "게시된 릴리스가 없습니다";
        return info();
      }
      if (!res.ok) throw new Error(`GitHub 응답 ${res.status}`);
      const r = releaseSchema.parse(await res.json());
      const version = r.tag_name.replace(/^v/, "");
      if (!isSemver(version)) throw new Error("릴리스 태그가 semver 형식이 아닙니다");
      latest = {
        version,
        name: r.name ?? r.tag_name,
        notes: (r.body ?? "").slice(0, 20_000),
        url: r.html_url,
        publishedAt: r.published_at ?? null,
      };
      error = null;
      const cmp = compareSemver(version, deps.appVersion);
      if (cmp !== null && cmp > 0 && notifiedFor !== version) {
        notifiedFor = version;
        await deps.notifications
          .notify({
            category: "system.upgrade",
            title: `새 버전 ${version}이 나왔습니다`,
            body: `지금 ${deps.appVersion}. 백업 앱의 업그레이드 탭에서 릴리스 노트와 업그레이드 방법을 확인하세요`,
            severity: "info",
            tag: `system.update.${version}`,
            link: "/app/backup?tab=upgrade",
          })
          .catch(() => undefined);
      }
    } catch (err) {
      checkedAt = new Date().toISOString();
      error = err instanceof Error ? err.message.slice(0, 200) : "확인 실패";
      deps.logger.warn({ err: error }, "update check failed");
    }
    return info();
  };

  return {
    info,
    check,
    recordStartup: async () => {
      const reportPath = path.join(deps.configDir, UPGRADE_REPORT_FILE);
      const raw = await readFile(reportPath, "utf8").catch(() => null);
      const prev = await readAppVersion(deps.configDir);
      if (raw !== null) {
        const parsed = upgradeReportSchema.safeParse(JSON.parse(raw));
        await rm(reportPath, { force: true });
        if (parsed.success) {
          const r = parsed.data;
          const ok = r.status === "succeeded";
          await deps.audit.record({
            action: "system.upgrade",
            success: ok,
            meta: {
              from: r.from,
              to: r.to,
              status: r.status,
              message: r.message || null,
              via: "script",
            },
          });
          await deps.notifications
            .notify({
              category: "system.upgrade",
              title: ok
                ? `업그레이드 완료: ${r.from} → ${r.to}`
                : `업그레이드 실패, ${r.from}(으)로 되돌렸습니다`,
              body: r.message || (ok ? "" : `${r.to} 업그레이드가 헬스 체크를 통과하지 못했습니다`),
              severity: ok ? "success" : "error",
              tag: "system.upgrade",
              link: "/app/backup?tab=upgrade",
            })
            .catch(() => undefined);
          await writeAppVersion(deps.configDir, deps.appVersion);
          return;
        }
      }
      if (prev !== null && prev !== deps.appVersion) {
        await deps.audit.record({
          action: "system.upgrade",
          meta: { from: prev, to: deps.appVersion, status: "succeeded", via: "startup" },
        });
        await deps.notifications
          .notify({
            category: "system.upgrade",
            title: `${deps.appVersion}(으)로 업그레이드했습니다`,
            body: `이전 버전 ${prev}`,
            severity: "success",
            tag: "system.upgrade",
            link: "/app/backup?tab=upgrade",
          })
          .catch(() => undefined);
      }
      await writeAppVersion(deps.configDir, deps.appVersion);
    },
  };
}
