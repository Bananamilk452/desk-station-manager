import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import type { Plugin } from "vite";

// 정적 파일 미리 압축 (T9.2). gateway serveStatic({ precompressed: true })가 Accept-Encoding에 맞춰
// .br/.gz를 골라 보낸다. 요청마다 압축하지 않고, 리버스 프록시 없이 gateway가 직접 서빙할 때도 압축된다.

const COMPRESSIBLE = new Set([".js", ".mjs", ".css", ".html", ".svg", ".json", ".webmanifest"]);
const MIN_BYTES = 1024;

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);

export function isCompressible(file: string, size: number): boolean {
  return size >= MIN_BYTES && COMPRESSIBLE.has(extname(file).toLowerCase());
}

async function* walk(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(p);
    else if (entry.isFile()) yield p;
  }
}

async function compressFile(file: string): Promise<void> {
  const data = await readFile(file);
  const [gz, br] = await Promise.all([
    gzipAsync(data, { level: 9 }),
    brotliAsync(data, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: 11,
        [constants.BROTLI_PARAM_SIZE_HINT]: data.length,
      },
    }),
  ]);
  await Promise.all([writeFile(`${file}.gz`, gz), writeFile(`${file}.br`, br)]);
}

export function precompress(): Plugin {
  let outDir = "dist";
  return {
    name: "desk:precompress",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    // closeBundle: public 복사와 sw.js 주입(writeBundle)이 끝난 뒤
    async closeBundle() {
      const files: string[] = [];
      for await (const file of walk(outDir)) {
        if (isCompressible(file, (await stat(file)).size)) files.push(file);
      }
      // zlib 비동기 작업은 libuv 스레드 풀에서 돈다
      await Promise.all(files.map(compressFile));
      this.info(`precompressed ${files.length} files (.br, .gz)`);
    },
  };
}
