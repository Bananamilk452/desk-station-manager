import type { WidgetDef } from "@desk/module-sdk";
import { describe, expect, it } from "vitest";
import { addWidget, defaultLayout, normalize, pack } from "./layout.ts";

const def = (
  id: string,
  w: number,
  h: number,
  extra: Partial<WidgetDef["size"]> = {},
): WidgetDef => ({
  id,
  name: id,
  size: { w, h, ...extra },
});

describe("dashboard layout (T12.17)", () => {
  const defs = [
    def("calendar.today", 4, 3),
    def("tasks.today", 4, 3),
    def("mail.unread", 4, 3),
    def("agent.status", 4, 2),
  ];
  const available = new Map(defs.map((d) => [d.id, d]));

  it("넓은 화면은 기본 크기로 줄을 채우고, 좁으면 한 줄에 하나", () => {
    expect(pack(defs, 1440).map((x) => [x.i, x.x, x.y, x.w])).toEqual([
      ["calendar.today", 0, 0, 4],
      ["tasks.today", 4, 0, 4],
      ["mail.unread", 8, 0, 4],
      ["agent.status", 0, 3, 4],
    ]);
    expect(pack(defs, 900).map((x) => [x.x, x.y, x.w])).toEqual([
      [0, 0, 6],
      [6, 0, 6],
      [0, 3, 6],
      [6, 3, 6],
    ]);
    expect(pack(defs, 400).every((x) => x.w === 12 && x.x === 0)).toBe(true);
  });

  it("처음 보는 기기는 쓸 수 있는 기본 위젯만", () => {
    expect(defaultLayout(available, 1440).map((x) => x.i)).toEqual([
      "calendar.today",
      "tasks.today",
      "mail.unread",
      "agent.status",
    ]);
  });

  it("저장된 배치: 없어진 위젯/겹친 키를 빼고 크기를 범위로", () => {
    const m = new Map([["a.x", def("a.x", 4, 3, { minW: 3, maxW: 6, minH: 2 })]]);
    expect(
      normalize(
        [
          { i: "a.x", widget: "a.x", x: 10, y: -1, w: 1, h: 1 },
          { i: "a.x", widget: "a.x", x: 0, y: 0, w: 4, h: 3 },
          { i: "gone", widget: "gone.w", x: 0, y: 0, w: 4, h: 3 },
        ],
        m,
      ),
    ).toEqual([{ i: "a.x", widget: "a.x", x: 9, y: 0, w: 3, h: 2 }]);
  });

  it("추가는 맨 아래, 같은 위젯은 #2 키", () => {
    const items = pack(defs.slice(0, 1), 1440);
    const next = addWidget(items, defs[0] ?? def("x.y", 1, 1), 1440);
    expect(next.at(-1)).toMatchObject({ i: "calendar.today#2", widget: "calendar.today", y: 3 });
  });
});
