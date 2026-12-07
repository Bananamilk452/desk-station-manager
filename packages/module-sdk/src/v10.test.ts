import { describe, expect, it } from "vitest";
import { defineModule, mimeAccepted, serializedModuleSchema, serializeManifest } from "./index.ts";

// 모듈 SDK v10 (ADR 052): app.mobile, shareTargets

const base = { name: "Demo", version: "0.1.0", icon: "🧪" };
const target = {
  id: "demo.save",
  name: "데모",
  accepts: { text: true, files: { accept: ["image/*"], maxBytes: 1024, maxCount: 2 } },
};

describe("app.mobile", () => {
  it("accepts full/basic and serializes it", () => {
    const m = defineModule({
      ...base,
      id: "demo",
      app: { defaultSize: { w: 400, h: 300 }, mobile: "full" },
    });
    expect(serializeManifest(m).app?.mobile).toBe("full");
  });
});

describe("shareTargets", () => {
  it("requires the module prefix, at least one format, MIME patterns and limits", () => {
    expect(() =>
      defineModule({ ...base, id: "demo", shareTargets: [{ ...target, id: "x.save" }] }),
    ).toThrow(/demo\./);
    expect(() =>
      defineModule({ ...base, id: "demo", shareTargets: [{ ...target, accepts: {} }] }),
    ).toThrow(/받는 형식/);
    expect(() =>
      defineModule({
        ...base,
        id: "demo",
        shareTargets: [
          { ...target, accepts: { files: { accept: ["images"], maxBytes: 1, maxCount: 1 } } },
        ],
      }),
    ).toThrow(/MIME/);
    expect(() =>
      defineModule({
        ...base,
        id: "demo",
        shareTargets: [
          { ...target, accepts: { files: { accept: ["*/*"], maxBytes: 1, maxCount: 50 } } },
        ],
      }),
    ).toThrow(/maxCount/);
  });

  it("serializes share targets", () => {
    const m = defineModule({ ...base, id: "demo", shareTargets: [target] });
    const s = serializedModuleSchema.parse(JSON.parse(JSON.stringify(serializeManifest(m))));
    expect(s.shareTargets).toEqual([target]);
  });

  it("matches MIME wildcards", () => {
    expect(mimeAccepted(["image/*"], "image/png")).toBe(true);
    expect(mimeAccepted(["image/*"], "IMAGE/JPEG; q=1")).toBe(true);
    expect(mimeAccepted(["image/*"], "application/pdf")).toBe(false);
    expect(mimeAccepted(["image/*"], "")).toBe(false);
    expect(mimeAccepted(["*/*"], "")).toBe(true);
    expect(mimeAccepted(["application/pdf"], "application/pdf")).toBe(true);
  });
});
