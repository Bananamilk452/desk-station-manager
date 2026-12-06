import { gzipSync } from "node:zlib";
import type { Plugin } from "vite";

// 번들 분석 (T9.2). 빌드마다 첫 화면에 필요한 JS(엔트리 + 정적 import)의 gzip 크기를 한 줄로 알리고,
// BUNDLE_REPORT=1이면 엔트리에 들어간 패키지별 크기와 큰 청크 목록을 출력한다.
// BUNDLE_BUDGET=1이면 예산을 넘을 때 빌드를 실패시킨다 (CI).

export interface ChunkInfo {
  fileName: string;
  isEntry: boolean;
  isDynamicEntry: boolean;
  imports: string[];
  code: string;
  modules: Record<string, { renderedLength: number }>;
}

export interface BundleSummary {
  /** 엔트리와 그 정적 import 청크들 (첫 화면 로드에 필요한 JS) */
  initial: { files: string[]; bytes: number; gzipBytes: number };
  /** 엔트리 청크에 들어간 모듈을 패키지(또는 워크스페이스 디렉터리) 단위로 합친 크기 */
  entryPackages: Array<{ name: string; bytes: number }>;
  /** 크기순 청크 목록 */
  chunks: Array<{ fileName: string; bytes: number; gzipBytes: number; lazy: boolean }>;
}

const PNPM_PKG =
  /node_modules[\\/]\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/;
const NODE_PKG = /node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/;

/** 모듈 ID를 묶음 이름으로: node_modules 패키지명, 아니면 레포 기준 앞 두 단계(apps/web, modules/files 등) */
export function packageOf(id: string): string {
  const pnpm = PNPM_PKG.exec(id) ?? NODE_PKG.exec(id);
  if (pnpm?.[1] !== undefined) return pnpm[1].replaceAll("\\", "/");
  const parts = id.replaceAll("\\", "/").split("/");
  for (const root of ["apps", "modules", "packages"]) {
    const i = parts.lastIndexOf(root);
    if (i >= 0 && parts[i + 1] !== undefined) return `${root}/${parts[i + 1]}`;
  }
  return id.startsWith("\0") ? "(virtual)" : (parts.at(-1) ?? id);
}

export function summarize(chunks: ChunkInfo[]): BundleSummary {
  const byName = new Map(chunks.map((c) => [c.fileName, c]));
  const gz = new Map<string, number>();
  const gzipOf = (c: ChunkInfo) => {
    let v = gz.get(c.fileName);
    if (v === undefined) {
      v = gzipSync(c.code, { level: 9 }).length;
      gz.set(c.fileName, v);
    }
    return v;
  };

  const initialFiles = new Set<string>();
  const visit = (name: string) => {
    if (initialFiles.has(name)) return;
    const c = byName.get(name);
    if (c === undefined) return;
    initialFiles.add(name);
    for (const i of c.imports) visit(i);
  };
  for (const c of chunks) if (c.isEntry) visit(c.fileName);

  const initial = [...initialFiles].flatMap((f) => byName.get(f) ?? []);
  const packages = new Map<string, number>();
  for (const c of chunks.filter((x) => x.isEntry)) {
    for (const [id, m] of Object.entries(c.modules)) {
      const key = packageOf(id);
      packages.set(key, (packages.get(key) ?? 0) + m.renderedLength);
    }
  }

  return {
    initial: {
      files: initial.map((c) => c.fileName),
      bytes: initial.reduce((s, c) => s + Buffer.byteLength(c.code), 0),
      gzipBytes: initial.reduce((s, c) => s + gzipOf(c), 0),
    },
    entryPackages: [...packages]
      .map(([name, bytes]) => ({ name, bytes }))
      .toSorted((a, b) => b.bytes - a.bytes),
    chunks: chunks
      .map((c) => ({
        fileName: c.fileName,
        bytes: Buffer.byteLength(c.code),
        gzipBytes: gzipOf(c),
        lazy: !initialFiles.has(c.fileName),
      }))
      .toSorted((a, b) => b.bytes - a.bytes),
  };
}

const kb = (n: number) => `${(n / 1024).toFixed(1)} kB`;

export function bundleReport(opts: { initialGzipBudgetKb: number }): Plugin {
  return {
    name: "desk:bundle-report",
    apply: "build",
    generateBundle(_options, bundle) {
      const chunks: ChunkInfo[] = [];
      for (const out of Object.values(bundle)) {
        if (out.type !== "chunk") continue;
        chunks.push({
          fileName: out.fileName,
          isEntry: out.isEntry,
          isDynamicEntry: out.isDynamicEntry,
          imports: out.imports,
          code: out.code,
          modules: out.modules,
        });
      }
      const s = summarize(chunks);
      const budget = opts.initialGzipBudgetKb * 1024;
      this.info(
        `initial JS ${kb(s.initial.bytes)} (gzip ${kb(s.initial.gzipBytes)}, budget ${kb(budget)}) in ${s.initial.files.length} files`,
      );
      if (process.env["BUNDLE_REPORT"] === "1") {
        const lines = [
          "entry chunk by package:",
          ...s.entryPackages.slice(0, 30).map((p) => `  ${kb(p.bytes).padStart(10)}  ${p.name}`),
          "largest chunks:",
          ...s.chunks
            .slice(0, 20)
            .map(
              (c) =>
                `  ${kb(c.bytes).padStart(10)}  gzip ${kb(c.gzipBytes).padStart(9)}  ${c.lazy ? "lazy   " : "initial"}  ${c.fileName}`,
            ),
        ];
        this.info(lines.join("\n"));
      }
      if (process.env["BUNDLE_BUDGET"] === "1" && s.initial.gzipBytes > budget) {
        this.error(
          `initial JS gzip ${kb(s.initial.gzipBytes)} exceeds budget ${kb(budget)}. Move heavy imports behind import() (BUNDLE_REPORT=1 shows the breakdown).`,
        );
      }
    },
  };
}
