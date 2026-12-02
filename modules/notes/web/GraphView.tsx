import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { NoteIndex } from "../shared/types.ts";
import type { NoteGraph } from "./graph.ts";

// 그래프 뷰 (T2.33, d3-force). 노드 = 노트, 선 = 해석된 링크. 노드를 누르면 연다. 휠로 확대, 빈 곳 끌기로 이동.

interface Node extends SimulationNodeDatum {
  id: string;
  title: string;
  degree: number;
}

function pos(n: string | Node | number | undefined): { x: number; y: number } {
  return typeof n === "object" ? { x: n.x ?? 0, y: n.y ?? 0 } : { x: 0, y: 0 };
}

function idOf(n: unknown): string {
  if (typeof n === "object" && n !== null && "id" in n && typeof n.id === "string") return n.id;
  return typeof n === "string" ? n : "";
}

export function GraphView({
  index,
  graph,
  current,
  onOpen,
}: {
  index: NoteIndex;
  graph: NoteGraph;
  current: string | null;
  onOpen: (path: string) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 600, h: 400 });
  const [, setTick] = useState(0);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const [hover, setHover] = useState<string | null>(null);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (el === null) return undefined;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { nodes, links } = useMemo(() => {
    const ns: Node[] = index.notes.map((n) => ({
      id: n.path,
      title: n.title,
      degree: (graph.outgoing.get(n.path)?.size ?? 0) + (graph.incoming.get(n.path)?.size ?? 0),
    }));
    const ls: Array<SimulationLinkDatum<Node> & { source: string | Node; target: string | Node }> =
      [];
    for (const [from, tos] of graph.outgoing)
      for (const to of tos) ls.push({ source: from, target: to });
    return { nodes: ns, links: ls };
  }, [index, graph]);

  useEffect(() => {
    const sim = forceSimulation<Node>(nodes)
      .force(
        "link",
        forceLink<Node, SimulationLinkDatum<Node>>(links)
          .id((d) => d.id)
          .distance(70),
      )
      .force("charge", forceManyBody().strength(-160))
      .force("center", forceCenter(0, 0))
      .force(
        "collide",
        forceCollide<Node>().radius((d) => 8 + Math.min(10, d.degree * 1.5)),
      )
      .on("tick", () => setTick((t) => t + 1))
      .on("end", () => {
        // 다 퍼지면 화면에 맞게 확대한다
        const xs = nodes.map((n) => n.x ?? 0);
        const ys = nodes.map((n) => n.y ?? 0);
        if (xs.length === 0) return;
        const w = Math.max(...xs) - Math.min(...xs) + 120;
        const h = Math.max(...ys) - Math.min(...ys) + 120;
        const el = wrapRef.current;
        const k =
          el === null
            ? 1
            : Math.min(2.5, Math.max(0.3, Math.min(el.clientWidth / w, el.clientHeight / h)));
        const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
        const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
        setView({ x: -cx * k, y: -cy * k, k });
      });
    return () => {
      sim.stop();
    };
  }, [nodes, links]);

  const neighbors = useMemo(() => {
    const focus = hover ?? current;
    if (focus === null) return null;
    const s = new Set([
      focus,
      ...(graph.outgoing.get(focus) ?? []),
      ...(graph.incoming.get(focus) ?? []),
    ]);
    return s;
  }, [hover, current, graph]);

  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.target instanceof SVGCircleElement) return;
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (d === null) return;
    setView((v) => ({ ...v, x: d.vx + (e.clientX - d.x), y: d.vy + (e.clientY - d.y) }));
  };

  return (
    <div ref={wrapRef} className="relative h-full w-full overflow-hidden" data-testid="graph-view">
      <svg
        width={size.w}
        height={size.h}
        className="cursor-grab select-none active:cursor-grabbing"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => {
          drag.current = null;
        }}
        onWheel={(e) => {
          const k = Math.min(4, Math.max(0.2, view.k * (e.deltaY < 0 ? 1.1 : 0.9)));
          setView((v) => ({ ...v, k }));
        }}
        role="img"
        aria-label="노트 그래프"
      >
        <g transform={`translate(${size.w / 2 + view.x},${size.h / 2 + view.y}) scale(${view.k})`}>
          {links.map((l, i) => {
            const s = pos(l.source);
            const t = pos(l.target);
            const sid = idOf(l.source);
            const tid = idOf(l.target);
            const lit = neighbors !== null && neighbors.has(sid) && neighbors.has(tid);
            return (
              <line
                key={i}
                x1={s.x}
                y1={s.y}
                x2={t.x}
                y2={t.y}
                stroke={lit ? "var(--primary)" : "var(--border)"}
                strokeWidth={lit ? 1.6 : 1}
              />
            );
          })}
          {nodes.map((n) => {
            const r = 5 + Math.min(10, n.degree * 1.5);
            const dim = neighbors !== null && !neighbors.has(n.id);
            const isCurrent = n.id === current;
            return (
              <g
                key={n.id}
                transform={`translate(${n.x ?? 0},${n.y ?? 0})`}
                opacity={dim ? 0.3 : 1}
                onPointerEnter={() => setHover(n.id)}
                onPointerLeave={() => setHover(null)}
                onClick={() => onOpen(n.id)}
                className="cursor-pointer"
                data-testid="graph-node"
              >
                <circle
                  r={r}
                  fill={
                    isCurrent
                      ? "var(--primary)"
                      : "color-mix(in oklab, var(--primary) 45%, var(--muted))"
                  }
                  stroke="var(--background)"
                  strokeWidth={1.5}
                />
                <text
                  y={r + 11}
                  textAnchor="middle"
                  fontSize={11}
                  fill="var(--foreground)"
                  className="pointer-events-none"
                >
                  {n.title.length > 18 ? `${n.title.slice(0, 17)}…` : n.title}
                </text>
              </g>
            );
          })}
        </g>
      </svg>
      <p className="absolute bottom-2 left-3 text-xs text-muted-foreground">
        노트 {nodes.length}개 · 링크 {links.length}개
      </p>
    </div>
  );
}
