import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import {
  defineServerModule,
  type AutomationEvent,
  type ModuleContext,
  type ResourceInfo,
} from "@desk/module-sdk/server";
import { fileEventsOf, filesAutomation } from "./automation.ts";
import { manifest } from "../manifest.ts";
import { parentPath } from "../shared/paths.ts";
import type { ChangedEvent, TaskInfo } from "../shared/types.ts";
import { filesAgentTools } from "./agent-tools.ts";
import { docsAgentTools } from "./docs-tools.ts";
import { filesEditTools } from "./edit-tools.ts";
import { createFilesApp, type FilesServices, type FilesSettings } from "./routes.ts";
import { resolveSafePath, toVirtualPath } from "./safe-path.ts";
import { filesShareHandler } from "./share.ts";
import { filesConnector, searchChangesOf } from "./search.ts";
import { SmbCredentials } from "./smb.ts";
import { TaskManager } from "./tasks.ts";
import { Thumbnailer } from "./thumbs.ts";
import { Trash } from "./trash.ts";
import { Uploads } from "./uploads.ts";
import { FileWatcher } from "./watcher.ts";

// files 서버 모듈 (SPEC 7.1). 파일 볼륨은 `<DATA_DIR>/files`, SMB 자격증명은 `<DATA_DIR>/samba`(samba와 공유하는 볼륨).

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

const RECENT_EVENTS = 50;

const state = new WeakMap<
  ModuleContext,
  {
    svc: FilesServices;
    watcher: FileWatcher | null;
    timer: NodeJS.Timeout | null;
    recent: AutomationEvent[];
  }
>();

function servicesOf(ctx: ModuleContext) {
  let s = state.get(ctx);
  if (s === undefined) {
    s = { svc: createFilesServices(ctx), watcher: null, timer: null, recent: [] };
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
      // 외부(SMB 등) 변경의 버전 기록 (T11.6). gateway가 경로별로 디바운스한다
      ctx.versions.changed(batch.paths);
      // 자동화 트리거 "파일 변경" (SDK v9). 최근 이벤트는 드라이런 샘플로 남긴다
      for (const e of fileEventsOf(batch)) {
        s.recent.unshift(e);
        ctx.automation.emit("files.changed", e);
      }
      s.recent.splice(RECENT_EVENTS);
      // 검색 인덱싱 (T5.7): gateway 인덱서가 작업 큐에서 처리한다. `.md`는 notes 커넥터에도 알린다.
      void notifySearch(ctx, batch).catch((err: unknown) => {
        ctx.logger.warn({ err: String(err) }, "failed to enqueue search indexing");
      });
    },
    onError: (err) => ctx.logger.warn({ err: String(err) }, "file watcher error"),
  });
  await watcher.start();
  s.watcher = watcher;
  ctx.logger.info({ polling: settings.watchPolling }, "file watcher started");
}

export async function notifySearch(ctx: ModuleContext, batch: ChangedEvent): Promise<void> {
  const { changed, removedDirs, notes } = searchChangesOf(batch);
  for (const dir of removedDirs) {
    await ctx.search.removePrefix("file", `${dir}/`);
    await ctx.search.removePrefix("note", `${dir}/`);
  }
  // 폴더가 통째로 들어오면(이동/복원) 그 아래도 다시 훑어야 하므로 소스를 맞춘다
  if (batch.paths.some((p) => p.event === "addDir")) {
    await ctx.search.resync("file");
    await ctx.search.resync("note");
  }
  await ctx.search.changed("file", changed);
  if (notes.length > 0) await ctx.search.changed("note", notes);
  // 지워진 파일/폴더에서 나온 파생 데이터(AI 액션 캐시)를 지운다 (T10.17)
  await ctx.resources.removed([
    ...removedDirs.map((d) => ({ kind: "file" as const, prefix: d })),
    ...batch.paths
      .filter((p) => p.event === "unlink")
      .map((p) => ({ kind: "file" as const, id: p.path })),
  ]);
}

/** 파일 항목 (모듈 SDK v7): 할 일 링크 검증. ID는 파일 볼륨 가상 경로 */
async function describeFile(ctx: ModuleContext, id: string): Promise<ResourceInfo | null> {
  const root = filesRoot(ctx);
  const r = await resolveSafePath(root, id, { mustExist: true }).catch(() => null);
  if (r === null) return null;
  const real = (await toVirtualPath(root, r.real)) ?? r.virtual;
  return {
    ref: { kind: "file", id: r.virtual },
    title: r.virtual === "/" ? "/" : (r.virtual.split("/").at(-1) ?? r.virtual),
    uri: `/app/files?path=${encodeURIComponent(parentPath(r.virtual))}`,
    scope: { type: "path", path: real.normalize("NFC") },
  };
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
  searchSources: (ctx) => [
    { id: "files", name: "파일", connector: filesConnector(filesRoot(ctx)) },
  ],
  agentTools: (ctx) => [
    ...filesAgentTools(ctx, filesRoot(ctx)),
    // 텍스트 편집, 폴더 만들기, 이동, 휴지통 (T6.62~T6.64, ADR 062)
    ...filesEditTools(ctx, { root: filesRoot(ctx), trash: servicesOf(ctx).svc.trash }),
    // Office/PDF 문서 도구와 create_document (docrunner가 있을 때만, T6.34, T6.60)
    ...docsAgentTools(ctx, { root: filesRoot(ctx), trash: servicesOf(ctx).svc.trash }),
  ],
  resources: (ctx) => [{ kind: "file", describe: (id) => describeFile(ctx, id) }],
  // 모듈 SDK v9: 자동화 트리거 (ADR 049)
  automation: (ctx) => filesAutomation(() => servicesOf(ctx).recent),
  // 모듈 SDK v10: 공유 타깃 "파일" (ADR 052, 053)
  shareHandlers: (ctx) => [filesShareHandler(ctx, filesRoot(ctx))],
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
