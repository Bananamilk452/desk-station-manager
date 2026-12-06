import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineModule, ManifestError, serializedModuleSchema, serializeManifest } from "./index.ts";

const base = { name: "Demo", version: "0.1.0", icon: "🧪" };

describe("defineModule", () => {
  it("올바른 매니페스트를 그대로 돌려준다", () => {
    const m = defineModule({
      ...base,
      id: "demo",
      app: { defaultSize: { w: 400, h: 300 }, singleton: true },
      notifications: [
        { id: "demo.done", name: "완료", defaultChannel: "auto", defaultEnabled: true },
      ],
    });
    expect(m.id).toBe("demo");
  });

  it("id 형식이 틀리면 거부한다", () => {
    expect(() => defineModule({ ...base, id: "Demo!" })).toThrow(ManifestError);
    expect(() => defineModule({ ...base, id: "a" })).toThrow(ManifestError);
  });

  it("알림 카테고리/액션은 모듈 id 접두사가 필요하다", () => {
    expect(() =>
      defineModule({
        ...base,
        id: "demo",
        notifications: [
          { id: "mail.new", name: "x", defaultChannel: "auto", defaultEnabled: true },
        ],
      }),
    ).toThrow(/demo\./);
    expect(() =>
      defineModule({
        ...base,
        id: "demo",
        actions: [{ id: "other.x", title: "x", run: { type: "open-app", appId: "demo" } }],
      }),
    ).toThrow(ManifestError);
  });

  it("settings.secrets는 스키마에 있는 필드여야 한다", () => {
    expect(() =>
      defineModule({
        ...base,
        id: "demo",
        settings: { scope: "system", schema: z.object({ a: z.string() }), secrets: ["b"] },
      }),
    ).toThrow(/secrets/);
  });
});

describe("widgets (API v9)", () => {
  const widget = { name: "오늘", size: { w: 4, h: 3, minW: 2, minH: 2 } };
  it("모듈 id 접두사와 1~12칸 크기를 검사한다", () => {
    expect(() =>
      defineModule({ ...base, id: "demo", widgets: [{ ...widget, id: "other.today" }] }),
    ).toThrow(/demo\./);
    expect(() =>
      defineModule({
        ...base,
        id: "demo",
        widgets: [{ ...widget, id: "demo.today", size: { w: 13, h: 3 } }],
      }),
    ).toThrow(ManifestError);
    expect(() =>
      defineModule({
        ...base,
        id: "demo",
        widgets: [{ ...widget, id: "demo.today", size: { w: 2, h: 3, minW: 3 } }],
      }),
    ).toThrow(/범위/);
    expect(() =>
      defineModule({
        ...base,
        id: "demo",
        widgets: [{ ...widget, id: "demo.t", link: "https://x" }],
      }),
    ).toThrow(/link/);
  });

  it("직렬화에 들어간다", () => {
    const m = defineModule({
      ...base,
      id: "demo",
      widgets: [{ ...widget, id: "demo.today", refreshSec: 30, link: "/app/demo" }],
    });
    const s = serializeManifest(m);
    expect(serializedModuleSchema.parse(JSON.parse(JSON.stringify(s))).widgets).toEqual([
      { ...widget, id: "demo.today", refreshSec: 30, link: "/app/demo" },
    ]);
  });
});

describe("serializeManifest", () => {
  it("설정 zod 스키마를 JSON Schema로 바꾸고 직렬화 스키마를 통과한다", () => {
    const m = defineModule({
      ...base,
      id: "demo",
      settings: {
        scope: "system",
        schema: z.object({
          greeting: z.string().max(40).default("안녕").describe("인사말"),
          apiKey: z.string().optional(),
        }),
        secrets: ["apiKey"],
      },
    });
    const s = serializeManifest(m);
    expect(serializedModuleSchema.parse(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(s.settings?.jsonSchema).toMatchObject({
      type: "object",
      properties: { greeting: { type: "string", maxLength: 40, default: "안녕" } },
    });
    expect(s.settings?.secrets).toEqual(["apiKey"]);
  });
});
