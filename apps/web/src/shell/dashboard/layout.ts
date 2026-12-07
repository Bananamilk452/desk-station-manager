import { WIDGET_GRID_COLS, type WidgetDef } from "@desk/module-sdk";

// 대시보드 배치 (SPEC 7.21, T12.17, ADR 051). 순수 함수만 둔다 (테스트 대상).

export interface DashItem {
  /** 인스턴스 키 (`<widgetId>` 또는 `<widgetId>#2`) */
  i: string;
  widget: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 처음 보는 기기의 기본 위젯 순서 (T12.19) */
export const DEFAULT_WIDGETS = [
  "calendar.today",
  "tasks.today",
  "mail.unread",
  "agent.status",
  "llm-settings.cost",
  "kdeconnect.battery",
  "monitor.backup",
  "automation.recent",
  "monitor.system",
];

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** 화면 폭에 맞춘 위젯 너비: 좁으면 한 줄에 하나/둘 */
export function widthFor(def: WidgetDef, viewportWidth: number): number {
  if (viewportWidth < 700) return WIDGET_GRID_COLS;
  if (viewportWidth < 1100) return clamp(6, def.size.minW ?? 1, def.size.maxW ?? WIDGET_GRID_COLS);
  return def.size.w;
}

/** 왼쪽 위부터 줄을 채워 놓는다 */
export function pack(defs: WidgetDef[], viewportWidth: number): DashItem[] {
  const out: DashItem[] = [];
  let x = 0;
  let y = 0;
  let rowH = 0;
  for (const d of defs) {
    const w = widthFor(d, viewportWidth);
    if (x + w > WIDGET_GRID_COLS) {
      x = 0;
      y += rowH;
      rowH = 0;
    }
    out.push({ i: d.id, widget: d.id, x, y, w, h: d.size.h });
    x += w;
    rowH = Math.max(rowH, d.size.h);
  }
  return out;
}

export function defaultLayout(
  available: Map<string, WidgetDef>,
  viewportWidth: number,
): DashItem[] {
  const defs = DEFAULT_WIDGETS.flatMap((id) => {
    const d = available.get(id);
    return d === undefined ? [] : [d];
  });
  return pack(defs, viewportWidth);
}

/** 저장된 배치를 지금 쓸 수 있는 위젯과 크기 범위에 맞춘다 (없어진 위젯, 겹친 키, 범위 밖 크기 정리) */
export function normalize(saved: DashItem[], available: Map<string, WidgetDef>): DashItem[] {
  const seen = new Set<string>();
  const out: DashItem[] = [];
  for (const it of saved) {
    const d = available.get(it.widget);
    if (d === undefined || seen.has(it.i)) continue;
    seen.add(it.i);
    const w = clamp(Math.round(it.w), d.size.minW ?? 1, d.size.maxW ?? WIDGET_GRID_COLS);
    out.push({
      i: it.i,
      widget: it.widget,
      w,
      h: clamp(Math.round(it.h), d.size.minH ?? 1, d.size.maxH ?? 12),
      x: clamp(Math.round(it.x), 0, WIDGET_GRID_COLS - w),
      y: Math.max(0, Math.round(it.y)),
    });
  }
  return out;
}

/** 화면에 보이는 순서 (위 → 아래, 왼쪽 → 오른쪽). 모바일 목록형 대시보드가 쓴다 (T13.6) */
export function readingOrder(items: DashItem[]): DashItem[] {
  return items.toSorted((a, b) => a.y - b.y || a.x - b.x);
}

/** 목록 순서대로 한 줄에 하나씩(전체 폭) 다시 쌓는다 */
export function stack(items: DashItem[]): DashItem[] {
  let y = 0;
  return items.map((it) => {
    const out = { ...it, x: 0, y, w: WIDGET_GRID_COLS };
    y += it.h;
    return out;
  });
}

/** 목록형 편집: i번째 위젯을 위(-1)/아래(+1)로 옮긴다 */
export function moveInList(items: DashItem[], key: string, dir: -1 | 1): DashItem[] {
  const list = readingOrder(items);
  const i = list.findIndex((x) => x.i === key);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return stack(list);
  const next = [...list];
  const [moved] = next.splice(i, 1);
  if (moved !== undefined) next.splice(j, 0, moved);
  return stack(next);
}

/** 위젯을 맨 아래에 더한다. 같은 위젯이 이미 있으면 `#2`, `#3` 키를 붙인다 */
export function addWidget(items: DashItem[], def: WidgetDef, viewportWidth: number): DashItem[] {
  let i = def.id;
  for (let n = 2; items.some((x) => x.i === i); n++) i = `${def.id}#${n}`;
  const bottom = items.reduce((m, x) => Math.max(m, x.y + x.h), 0);
  return [
    ...items,
    { i, widget: def.id, x: 0, y: bottom, w: widthFor(def, viewportWidth), h: def.size.h },
  ];
}
