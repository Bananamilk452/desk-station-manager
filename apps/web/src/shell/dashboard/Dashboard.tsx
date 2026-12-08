import "react-grid-layout/css/styles.css";
import type { WidgetDef } from "@desk/module-sdk";
import { apiRequest, HostContext, type WidgetProps } from "@desk/module-sdk/web";
import { settingsResponseSchema } from "@desk/shared";
import { Button } from "@desk/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@desk/ui/components/dropdown-menu";
import { Switch } from "@desk/ui/components/switch";
import { cn } from "@desk/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  GripVerticalIcon,
  PlusIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import {
  Component,
  createElement,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode,
} from "react";
import ReactGridLayout, { verticalCompactor, type Layout } from "react-grid-layout";
import { z } from "zod";
import { modulesQuery } from "../../api/queries.ts";
import { deviceHeaders } from "../../lib/device.ts";
import { webModuleMap } from "../../modules/registry.ts";
import { hostApi } from "../host.ts";
import { parseAppLink } from "../links.ts";
import {
  addWidget,
  defaultLayout,
  moveInList,
  normalize,
  readingOrder,
  type DashItem,
} from "./layout.ts";
import { useDashboardStore } from "./store.ts";

// 바탕화면 대시보드 (SPEC 7.21, T12.16~T12.20, ADR 051). 창 뒤에 깔린다.
// 기기별 배치(`dashboard` device 설정), 편집 모드(이동/리사이즈/추가/제거/초기화), 위젯 lazy 로딩 + 에러 바운더리,
// 보이는 위젯만 갱신, 위젯 딥링크, 내용 가리기.

const ROW_HEIGHT = 76;

const itemSchema = z.object({
  i: z.string(),
  widget: z.string(),
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
});
const valuesSchema = z.object({
  enabled: z.boolean().catch(true),
  hideContent: z.boolean().catch(false),
  layout: z.array(itemSchema).nullable().catch(null),
});

/** 위젯 ID → lazy 컴포넌트 (모듈 로드 때 한 번 만든다) */
const LAZY_WIDGETS = new Map<string, LazyExoticComponent<ComponentType<WidgetProps>>>(
  [...webModuleMap.values()].flatMap((m) =>
    Object.entries(m.widgets ?? {}).map(([id, entry]) => [id, lazy(entry)] as const),
  ),
);

class WidgetErrorBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  override state = { error: null as string | null };
  static getDerivedStateFromError(err: unknown) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
  override render() {
    if (this.state.error !== null)
      return (
        <div className="flex h-full flex-col items-start gap-1 text-xs">
          <p className="text-destructive">위젯을 그리지 못했습니다</p>
          <p className="line-clamp-2 text-muted-foreground">{this.state.error}</p>
          <Button size="sm" variant="outline" onClick={() => this.setState({ error: null })}>
            다시 시도
          </Button>
        </div>
      );
    return this.props.children;
  }
}

/** 화면에 보이는가 (IntersectionObserver + 탭 가시성). 보이지 않는 위젯은 폴링을 멈춘다 (T12.18) */
function useVisible(ref: React.RefObject<HTMLElement | null>): boolean {
  const [inView, setInView] = useState(true);
  const [pageVisible, setPageVisible] = useState(
    typeof document === "undefined" ? true : document.visibilityState === "visible",
  );
  useEffect(() => {
    const el = ref.current;
    if (el === null || typeof IntersectionObserver === "undefined") return undefined;
    const io = new IntersectionObserver((entries) =>
      setInView(entries.some((e) => e.isIntersecting)),
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  useEffect(() => {
    const on = () => setPageVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return inView && pageVisible;
}

/** 요소 너비 (나중에 붙는 요소도 따라간다: 설정을 읽기 전에는 그리드를 그리지 않으므로 콜백 ref로 잰다) */
function useElementWidth(): [(el: HTMLDivElement | null) => void, number] {
  const [width, setWidth] = useState(0);
  const ro = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    ro.current?.disconnect();
    ro.current = null;
    if (el === null) return;
    setWidth(el.clientWidth);
    const obs = new ResizeObserver(() => setWidth(el.clientWidth));
    obs.observe(el);
    ro.current = obs;
  }, []);
  return [ref, width];
}

function openLink(link: string) {
  const t = parseAppLink(link);
  if (t !== null) hostApi.openApp(t.appId, t.params);
}

function WidgetFrame({
  item,
  def,
  editing,
  hidden,
  onRemove,
  onMove,
}: {
  item: DashItem;
  def: WidgetDef;
  editing: boolean;
  hidden: boolean;
  onRemove: () => void;
  /** 목록형(모바일) 편집: 위/아래로 옮기기. 없으면 끌어서 옮긴다 */
  onMove?: ((dir: -1 | 1) => void) | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const visible = useVisible(ref);
  const Comp = LAZY_WIDGETS.get(def.id) ?? null;
  const icon = webModuleMap.get(def.id.slice(0, def.id.indexOf(".")))?.manifest.icon;
  return (
    <div
      ref={ref}
      data-testid="widget"
      data-widget={def.id}
      className={cn(
        "flex h-full flex-col overflow-hidden rounded-xl border bg-background/80 shadow-sm backdrop-blur-md",
        editing && "ring-2 ring-primary/40",
      )}
    >
      <div className="flex shrink-0 items-center gap-1.5 px-3 pt-2 pb-1 text-xs font-medium text-muted-foreground">
        {editing && onMove === undefined && (
          <GripVerticalIcon
            className="widget-drag size-3.5 cursor-move"
            aria-label="끌어서 옮기기"
          />
        )}
        <span>{icon}</span>
        {def.link !== undefined && !editing ? (
          <button
            type="button"
            className="truncate hover:text-foreground hover:underline"
            onClick={() => openLink(def.link ?? "")}
          >
            {def.name}
          </button>
        ) : (
          <span className={cn("truncate", editing && "widget-drag cursor-move")}>{def.name}</span>
        )}
        {editing && onMove !== undefined && (
          <span className="ml-auto flex gap-1">
            <button
              type="button"
              aria-label={`${def.name} 위로`}
              className="touch-target flex items-center justify-center rounded hover:bg-accent"
              onClick={() => onMove(-1)}
            >
              <ArrowUpIcon className="size-4" />
            </button>
            <button
              type="button"
              aria-label={`${def.name} 아래로`}
              className="touch-target flex items-center justify-center rounded hover:bg-accent"
              onClick={() => onMove(1)}
            >
              <ArrowDownIcon className="size-4" />
            </button>
          </span>
        )}
        {editing && (
          <button
            type="button"
            aria-label={`${def.name} 제거`}
            className={cn(
              "rounded p-0.5 hover:bg-destructive/15 hover:text-destructive",
              onMove === undefined ? "ml-auto" : "touch-target flex items-center justify-center",
            )}
            onClick={onRemove}
          >
            <XIcon className={onMove === undefined ? "size-3.5" : "size-4"} />
          </button>
        )}
      </div>
      <div
        className={cn(
          "min-h-0 flex-1 overflow-hidden px-3 pb-2",
          editing && "pointer-events-none opacity-70",
        )}
      >
        <WidgetErrorBoundary>
          <Suspense fallback={<p className="text-xs text-muted-foreground">불러오는 중…</p>}>
            {Comp === null ? (
              <p className="text-xs text-muted-foreground">위젯 코드가 없습니다</p>
            ) : (
              createElement(Comp, {
                widgetId: item.i,
                hidden,
                visible: visible && !editing,
                refreshMs: (def.refreshSec ?? 60) * 1000,
                openLink,
              })
            )}
          </Suspense>
        </WidgetErrorBoundary>
      </div>
    </div>
  );
}

async function saveValues(values: z.infer<typeof valuesSchema>) {
  await apiRequest("/api/settings/dashboard", {
    method: "PUT",
    body: { values },
    headers: deviceHeaders(),
  });
}

/**
 * `grid`: 데스크톱 바탕화면(끌어서 배치). `list`: 모바일 셸 홈(T13.6) — 한 줄에 하나씩 세로로 쌓고, 편집은 위/아래 버튼으로
 * 한다(터치 끌기는 스크롤과 겹친다).
 */
export default function Dashboard({ variant = "grid" }: { variant?: "grid" | "list" }) {
  const modules = useQuery(modulesQuery);
  const { editing, setEditing } = useDashboardStore();
  const [containerRef, width] = useElementWidth();
  const mounted = width > 0;
  const [values, setValues] = useState<z.infer<typeof valuesSchema> | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // 서버 목록(GET /api/modules)과 웹 모듈 양쪽에 있는 위젯만
  const available = useMemo(() => {
    const m = new Map<string, WidgetDef>();
    for (const mod of modules.data ?? [])
      for (const w of mod.widgets ?? []) {
        if (webModuleMap.get(mod.id)?.widgets?.[w.id] === undefined) continue;
        const size: WidgetDef["size"] = { w: w.size.w, h: w.size.h };
        if (w.size.minW !== undefined) size.minW = w.size.minW;
        if (w.size.minH !== undefined) size.minH = w.size.minH;
        if (w.size.maxW !== undefined) size.maxW = w.size.maxW;
        if (w.size.maxH !== undefined) size.maxH = w.size.maxH;
        m.set(w.id, {
          id: w.id,
          name: w.name,
          size,
          ...(w.refreshSec === undefined ? {} : { refreshSec: w.refreshSec }),
          ...(w.link === undefined ? {} : { link: w.link }),
        });
      }
    return m;
  }, [modules.data]);

  useEffect(() => {
    let cancelled = false;
    apiRequest("/api/settings/dashboard", {
      schema: settingsResponseSchema,
      headers: deviceHeaders(),
    })
      .then((r) => {
        if (!cancelled) setValues(valuesSchema.parse(r.values));
      })
      .catch(() => {
        if (!cancelled) setValues({ enabled: true, hideContent: false, layout: null });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const persist = useCallback((next: z.infer<typeof valuesSchema>) => {
    setValues(next);
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void saveValues(next).catch(() => undefined), 700);
  }, []);
  useEffect(() => () => clearTimeout(saveTimer.current), []);

  const viewport = typeof window === "undefined" ? 1440 : window.innerWidth;
  const items: DashItem[] = useMemo(() => {
    if (values === null || available.size === 0) return [];
    return values.layout === null
      ? defaultLayout(available, viewport)
      : normalize(values.layout, available);
  }, [values, available, viewport]);

  if (values === null || !values.enabled) return null;

  const layout: Layout = items.map((it) => {
    const d = available.get(it.widget);
    return {
      i: it.i,
      x: it.x,
      y: it.y,
      w: it.w,
      h: it.h,
      ...(d?.size.minW === undefined ? {} : { minW: d.size.minW }),
      ...(d?.size.minH === undefined ? {} : { minH: d.size.minH }),
      ...(d?.size.maxW === undefined ? {} : { maxW: d.size.maxW }),
      ...(d?.size.maxH === undefined ? {} : { maxH: d.size.maxH }),
    };
  });

  const onLayoutChange = (next: Layout) => {
    if (!editing) return;
    const byKey = new Map(items.map((x) => [x.i, x.widget]));
    persist({
      ...values,
      layout: next.flatMap((l) => {
        const widget = byKey.get(l.i);
        return widget === undefined ? [] : [{ i: l.i, widget, x: l.x, y: l.y, w: l.w, h: l.h }];
      }),
    });
  };

  return (
    <HostContext.Provider value={hostApi}>
      <div
        className={variant === "list" ? "min-h-full" : "absolute inset-0 overflow-auto"}
        data-testid="dashboard"
        data-variant={variant}
        data-editing={editing}
      >
        {editing && (
          <div
            className={cn(
              "sticky top-0 z-10 mx-auto mt-2 flex items-center gap-2 border bg-background/90 px-3 py-1.5 text-sm shadow backdrop-blur",
              variant === "list"
                ? "mx-3 flex-wrap justify-center rounded-xl"
                : "w-fit rounded-full",
            )}
            data-testid="dashboard-toolbar"
          >
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline">
                  <PlusIcon /> 위젯 추가
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="max-h-80 overflow-auto">
                {[...available.values()].map((d) => (
                  <DropdownMenuItem
                    key={d.id}
                    onSelect={() => persist({ ...values, layout: addWidget(items, d, viewport) })}
                  >
                    <span className="mr-1">
                      {webModuleMap.get(d.id.slice(0, d.id.indexOf(".")))?.manifest.icon}
                    </span>
                    {d.name}
                    {items.some((x) => x.widget === d.id) && (
                      <span className="ml-auto text-xs text-muted-foreground">추가됨</span>
                    )}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <Button size="sm" variant="ghost" onClick={() => persist({ ...values, layout: null })}>
              <RotateCcwIcon /> 기본 배치로
            </Button>
            <label className="flex items-center gap-1.5 text-xs">
              <Switch
                checked={values.hideContent}
                onCheckedChange={(c) =>
                  persist({ ...values, hideContent: c, layout: values.layout ?? items })
                }
                aria-label="내용 가리기"
              />
              내용 가리기
            </label>
            <Button size="sm" onClick={() => setEditing(false)}>
              <CheckIcon /> 완료
            </Button>
          </div>
        )}
        {variant === "list" && (
          <div className="flex flex-col gap-3 px-3 pt-3 pb-6" data-testid="dashboard-list">
            {readingOrder(items).map((it) => {
              const def = available.get(it.widget);
              if (def === undefined) return null;
              // 폰 화면에서는 줄 높이를 줄이고 4줄까지만 (나머지는 위젯 안에서 스크롤)
              const h = Math.min(it.h, 4);
              return (
                <div key={it.i} style={{ height: h * 60 + (h - 1) * 8 }}>
                  <WidgetFrame
                    item={it}
                    def={def}
                    editing={editing}
                    hidden={values.hideContent}
                    onRemove={() =>
                      persist({ ...values, layout: items.filter((x) => x.i !== it.i) })
                    }
                    onMove={(dir) => persist({ ...values, layout: moveInList(items, it.i, dir) })}
                  />
                </div>
              );
            })}
          </div>
        )}
        <div
          ref={variant === "grid" ? containerRef : undefined}
          className={variant === "grid" ? "mx-2 pt-2 pb-24" : "hidden"}
        >
          {variant === "grid" && mounted && (
            <ReactGridLayout
              width={width}
              layout={layout}
              gridConfig={{ cols: 12, rowHeight: ROW_HEIGHT, margin: [14, 14] }}
              dragConfig={{ enabled: editing, handle: ".widget-drag", threshold: 3 }}
              resizeConfig={{ enabled: editing, handles: ["se"] }}
              compactor={verticalCompactor}
              onLayoutChange={onLayoutChange}
            >
              {items.flatMap((it) => {
                const def = available.get(it.widget);
                return def === undefined
                  ? []
                  : [
                      <div key={it.i}>
                        <WidgetFrame
                          item={it}
                          def={def}
                          editing={editing}
                          hidden={values.hideContent}
                          onRemove={() =>
                            persist({ ...values, layout: items.filter((x) => x.i !== it.i) })
                          }
                        />
                      </div>,
                    ];
              })}
            </ReactGridLayout>
          )}
        </div>
      </div>
    </HostContext.Provider>
  );
}
