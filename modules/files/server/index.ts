import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { defineServerModule, type ModuleContext } from "@desk/module-sdk/server";
import { manifest } from "../manifest.ts";
import type { TaskInfo } from "../shared/types.ts";
import { createFilesApp, type FilesServices, type FilesSettings } from "./routes.ts";
import { SmbCredentials } from "./smb.ts";
import { TaskManager } from "./tasks.ts";
import { Thumbnailer } from "./thumbs.ts";
import { Trash } from "./trash.ts";
import { Uploads } from "./uploads.ts";
import { FileWatcher } from "./watcher.ts";

// files 서버 모듈 (SPEC 7.1). 파일 볼륨은 `<DATA_DIR>/files`, SMB 자격증명은 `<DATA_DIR>/samba`(samba와 공유하는 볼륨).

export const INDEX_JOB = "index";
const DAY_MS = 24 * 60 * 60_000;

export function filesRoot(ctx: Pick<ModuleContext, "paths">): string {
  return path.join(ctx.paths.data, "files");
}

export async function readFilesSettings(ctx: ModuleContext): Promise<FilesSettings> {
  const v = await ctx.getSettings();
  return {
    trashRetentionDays: typeof v["trashRetentionDays"] === "number" ? v["trashRetentionDays"] : 30,
    watch: v["watch"] !== false,
    watchPolling: v["watchPolling"] === true,
    smbPort: typeof v["smbPort"] === "number" ? v["smbPort"] : 445,
  };
}

/** 모듈 상태. 컨텍스트마다 하나 (테스트에서 여러 개를 만들 수 있다) */
export function createFilesServices(ctx: ModuleContext): FilesServices {
  const root = filesRoot(ctx);
  const tasks = new TaskManager((t: TaskInfo) => ctx.publish("task", t));
  const uid = Number(
    process.env["SMB_UID"] ?? (typeof process.getuid === "function" ? process.getuid() : 1000),
  );
  return {
    root,
    tasks,
    trash: new Trash(root),
    uploads: new Uploads(root, tasks),
    thumbs: new Thumbnailer(ctx.paths.cache),
    smb: new SmbCredentials(path.join(ctx.paths.data, "samba"), Number.isFinite(uid) ? uid : 1000),
    settings: () => readFilesSettings(ctx),
  };
}

const state = new WeakMap<
  ModuleContext,
  { svc: FilesServices; watcher: FileWatcher | null; timer: NodeJS.Timeout | null }
>();

function servicesOf(ctx: ModuleContext) {
  let s = state.get(ctx);
  if (s === undefined) {
    s = { svc: createFilesServices(ctx), watcher: null, timer: null };
    state.set(ctx, s);
  }
  return s;
}

async function startWatcher(ctx: ModuleContext) {
  const s = servicesOf(ctx);
  await s.watcher?.stop();
  s.watcher = null;
  const settings = await readFilesSettings(ctx);
  if (!settings.watch) return;
  const watcher = new FileWatcher({
    root: s.svc.root,
    usePolling: settings.watchPolling,
    onBatch: (batch) => {
      ctx.publish("changed", batch);
      // 검색 인덱싱 (5단계 커넥터가 소비)
      ctx.jobs.enqueue(INDEX_JOB, { paths: batch.paths }).catch((err: unknown) => {
        ctx.logger.warn({ err: String(err) }, "failed to enqueue index job");
      });
    },
    onError: (err) => ctx.logger.warn({ err: String(err) }, "file watcher error"),
  });
  await watcher.start();
  s.watcher = watcher;
  ctx.logger.info({ polling: settings.watchPolling }, "file watcher started");
}

async function purgeTrash(ctx: ModuleContext) {
  const s = servicesOf(ctx);
  const { trashRetentionDays } = await readFilesSettings(ctx);
  if (trashRetentionDays <= 0) return;
  const removed = await s.svc.trash.empty({ olderThan: trashRetentionDays * DAY_MS });
  if (removed > 0) await ctx.audit({ action: "trash.purge", meta: { count: removed } });
}

export const serverModule = defineServerModule({
  manifest,
  routes: (ctx) => createFilesApp(ctx, servicesOf(ctx).svc).fetch,
  init: async (ctx) => {
    const s = servicesOf(ctx);
    await mkdir(s.svc.root, { recursive: true });
    await s.svc.uploads.cleanup();
    await purgeTrash(ctx).catch((err: unknown) =>
      ctx.logger.warn({ err: String(err) }, "trash purge failed"),
    );
    s.timer = setInterval(() => {
      void purgeTrash(ctx).catch(() => undefined);
    }, DAY_MS / 4);
    s.timer.unref();
    await startWatcher(ctx).catch((err: unknown) =>
      ctx.logger.error({ err: String(err) }, "file watcher failed to start"),
    );
  },
  onSettingsChange: async (_value, ctx) => {
    await startWatcher(ctx);
  },
  stop: async (ctx) => {
    const s = servicesOf(ctx);
    if (s.timer !== null) clearInterval(s.timer);
    s.svc.tasks.cancelAll();
    await s.watcher?.stop();
  },
  health: async (ctx) => {
    const s = servicesOf(ctx);
    try {
      await stat(s.svc.root);
      return { status: "ok" };
    } catch {
      return { status: "down", message: "파일 볼륨에 접근할 수 없습니다" };
    }
  },
});
