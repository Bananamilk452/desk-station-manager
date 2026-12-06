import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Plugin } from "vite";

// Service Worker 앱 셸 목록 주입 (T9.1). public/sw.js는 빌드 없이 복사되는 파일이라,
// 빌드가 끝난 뒤 dist/sw.js의 자리표시자를 이번 빌드의 셸 파일 목록과 버전으로 바꾼다.
// 파일 이름에 해시가 들어 있어 목록이 바뀌면 sw.js 내용도 바뀌고, 브라우저가 새 워커를 설치한다.

export const PRECACHE_PLACEHOLDER = "/* @desk-precache */ null";

const norm = (p: string) => p.replaceAll("\\", "/");

export interface ShellChunk {
  fileName: string;
  isEntry: boolean;
  facadeModuleId: string | null;
  imports: string[];
  css: string[];
}

/**
 * 첫 화면(엔트리)과 지정한 경로 모듈(로그인, 바탕화면)에 필요한 JS/CSS.
 * 앱 창(파일, 메일 등)과 글꼴 서브셋은 넣지 않는다: 처음 쓸 때 런타임 캐시에 들어간다.
 */
export function shellFiles(chunks: ShellChunk[], shellModules: string[]): string[] {
  const byName = new Map(chunks.map((c) => [c.fileName, c]));
  const out = new Set<string>();
  const visit = (c: ShellChunk) => {
    if (out.has(c.fileName)) return;
    out.add(c.fileName);
    for (const css of c.css) out.add(css);
    for (const i of c.imports) {
      const dep = byName.get(i);
      if (dep !== undefined) visit(dep);
    }
  };
  for (const c of chunks) {
    const facade = c.facadeModuleId === null ? null : norm(c.facadeModuleId);
    if (c.isEntry || (facade !== null && shellModules.some((m) => facade.endsWith(`/${m}`)))) {
      visit(c);
    }
  }
  return [...out].toSorted();
}

export function injectPrecache(
  source: string,
  build: { version: string; shell: string[] },
): string {
  if (!source.includes(PRECACHE_PLACEHOLDER)) {
    throw new Error(`sw.js has no precache placeholder (${PRECACHE_PLACEHOLDER})`);
  }
  return source.replace(PRECACHE_PLACEHOLDER, JSON.stringify(build));
}

export function swPrecache(opts: {
  /** 셸에 넣을 경로 모듈 (프로젝트 루트 기준) */
  shellModules: string[];
  /** 함께 미리 받을 public 파일 */
  staticFiles: string[];
}): Plugin {
  let outDir = "dist";
  let shell: string[] = [];
  return {
    name: "desk:sw-precache",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    generateBundle(_options, bundle) {
      const chunks: ShellChunk[] = [];
      for (const out of Object.values(bundle)) {
        if (out.type !== "chunk") continue;
        chunks.push({
          fileName: out.fileName,
          isEntry: out.isEntry,
          facadeModuleId: out.facadeModuleId,
          imports: out.imports,
          css: [...(out.viteMetadata?.importedCss ?? [])],
        });
      }
      shell = [...shellFiles(chunks, opts.shellModules), ...opts.staticFiles];
    },
    async writeBundle() {
      const swPath = resolve(outDir, "sw.js");
      const source = await readFile(swPath, "utf8");
      const version = createHash("sha256")
        .update(source)
        .update(shell.join("\n"))
        .digest("hex")
        .slice(0, 12);
      await writeFile(swPath, injectPrecache(source, { version, shell }));
      this.info(`sw.js precache ${shell.length} files, version ${version}`);
    },
  };
}
