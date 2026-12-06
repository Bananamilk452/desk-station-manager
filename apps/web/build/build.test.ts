import { describe, expect, it } from "vitest";
import { packageOf, summarize, type ChunkInfo } from "./bundle-report.ts";
import { isCompressible } from "./precompress.ts";
import { injectPrecache, PRECACHE_PLACEHOLDER, shellFiles } from "./sw-precache.ts";

const chunk = (c: Partial<ChunkInfo> & { fileName: string }): ChunkInfo => ({
  isEntry: false,
  isDynamicEntry: false,
  imports: [],
  code: "x".repeat(100),
  modules: {},
  ...c,
});

describe("bundle report", () => {
  it("groups modules by package", () => {
    expect(
      packageOf(
        "C:/repo/node_modules/.pnpm/react-dom@19.3.1/node_modules/react-dom/cjs/react-dom.js",
      ),
    ).toBe("react-dom");
    expect(packageOf("/repo/node_modules/.pnpm/@tanstack+x@1/node_modules/@tanstack/x/a.js")).toBe(
      "@tanstack/x",
    );
    expect(packageOf("/repo/modules/files/web/FilesApp.tsx")).toBe("modules/files");
    expect(packageOf("C:\\repo\\apps\\web\\src\\main.tsx")).toBe("apps/web");
  });

  it("counts the entry and its static imports as initial, dynamic imports as lazy", () => {
    const s = summarize([
      chunk({ fileName: "index.js", isEntry: true, imports: ["vendor.js"] }),
      chunk({ fileName: "vendor.js" }),
      chunk({ fileName: "FilesApp.js", isDynamicEntry: true, code: "y".repeat(1000) }),
    ]);
    expect(s.initial.files.toSorted()).toEqual(["index.js", "vendor.js"]);
    expect(s.initial.bytes).toBe(200);
    expect(s.chunks[0]).toMatchObject({ fileName: "FilesApp.js", lazy: true });
  });
});

describe("sw precache", () => {
  const chunks = [
    {
      fileName: "assets/index.js",
      isEntry: true,
      facadeModuleId: "/r/apps/web/index.html",
      imports: ["assets/vendor.js"],
      css: ["assets/index.css"],
    },
    { fileName: "assets/vendor.js", isEntry: false, facadeModuleId: null, imports: [], css: [] },
    {
      fileName: "assets/Desktop.js",
      isEntry: false,
      facadeModuleId: "C:\\r\\apps\\web\\src\\shell\\Desktop.tsx",
      imports: ["assets/badge.js"],
      css: [],
    },
    { fileName: "assets/badge.js", isEntry: false, facadeModuleId: null, imports: [], css: [] },
    {
      fileName: "assets/FilesApp.js",
      isEntry: false,
      facadeModuleId: "/r/modules/files/web/FilesApp.tsx",
      imports: ["assets/vendor.js"],
      css: [],
    },
  ];

  it("includes the entry and shell routes with their imports, not app windows", () => {
    expect(shellFiles(chunks, ["src/shell/Desktop.tsx"])).toEqual([
      "assets/Desktop.js",
      "assets/badge.js",
      "assets/index.css",
      "assets/index.js",
      "assets/vendor.js",
    ]);
  });

  it("replaces the placeholder and refuses a sw.js without it", () => {
    const out = injectPrecache(`const BUILD = ${PRECACHE_PLACEHOLDER};`, {
      version: "abc",
      shell: ["assets/index.js"],
    });
    expect(out).toBe('const BUILD = {"version":"abc","shell":["assets/index.js"]};');
    expect(() => injectPrecache("const BUILD = null;", { version: "x", shell: [] })).toThrow(
      "no precache placeholder",
    );
  });
});

describe("precompress", () => {
  it("compresses text assets above 1 KiB only", () => {
    expect(isCompressible("dist/assets/index.js", 5000)).toBe(true);
    expect(isCompressible("dist/manifest.webmanifest", 2000)).toBe(true);
    expect(isCompressible("dist/assets/index.js", 500)).toBe(false);
    expect(isCompressible("dist/icons/icon-512.png", 50_000)).toBe(false);
    expect(isCompressible("dist/assets/font.woff2", 50_000)).toBe(false);
    expect(isCompressible("dist/assets/index.js.map", 50_000)).toBe(false);
  });
});
