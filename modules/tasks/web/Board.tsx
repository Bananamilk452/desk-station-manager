import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { cn } from "@desk/ui/lib/utils";
import { useState, type ReactNode } from "react";
import { STATUS_LABELS, type Project, type TaskItem, type TaskStatus } from "../shared/types.ts";
import { TaskRow } from "./TaskRow.tsx";

// 移몃컲 蹂대뱶 (T10.7): ?곹깭 ?? ?쒕옒洹몃줈 ?곹깭/?쒖꽌 蹂寃? 移대뱶 ?꾩뿉 ?볦쑝硫?洹??욎뿉, ??鍮?怨녹뿉 ?볦쑝硫?留??앹뿉.

const COLUMNS: TaskStatus[] = ["todo", "doing", "done"];

export interface MoveRequest {
  id: string;
  status: TaskStatus;
  afterId: string | null;
  beforeId: string | null;
}

/** ?쒕∼ ?꾩튂 ???대룞 ?붿껌 (?쒖닔 ?⑥닔) */
export function planMove(items: TaskItem[], activeId: string, overId: string): MoveRequest | null {
  const active = items.find((t) => t.id === activeId);
  if (active === undefined) return null;
  let status: TaskStatus;
  let beforeId: string | null = null;
  if (overId.startsWith("card:")) {
    const target = items.find((t) => t.id === overId.slice(5));
    if (target === undefined || target.id === activeId) return null;
    status = target.status;
    beforeId = target.id;
  } else if (overId.startsWith("col:")) {
    const s = COLUMNS.find((c) => `col:${c}` === overId);
    if (s === undefined) return null;
    status = s;
  } else return null;
  const column = items.filter((t) => t.status === status && t.id !== activeId);
  const idx = beforeId === null ? column.length : column.findIndex((t) => t.id === beforeId);
  const afterId = idx > 0 ? (column[idx - 1]?.id ?? null) : null;
  return { id: activeId, status, afterId, beforeId };
}

/** ?대룞 ?붿껌??紐⑸줉??誘몃━ 諛섏쁺?쒕떎 (?쒕쾭 ?묐떟 ???붾㈃) */
export function applyMove(items: TaskItem[], m: MoveRequest): TaskItem[] {
  const active = items.find((t) => t.id === m.id);
  if (active === undefined) return items;
  const rest = items.filter((t) => t.id !== m.id);
  const moved = { ...active, status: m.status };
  const at =
    m.beforeId !== null
      ? rest.findIndex((t) => t.id === m.beforeId)
      : m.afterId !== null
        ? rest.findIndex((t) => t.id === m.afterId) + 1
        : rest.length;
  return [
    ...rest.slice(0, at < 0 ? rest.length : at),
    moved,
    ...rest.slice(at < 0 ? rest.length : at),
  ];
}

function Card({ task, children }: { task: TaskItem; children: ReactNode }) {
  const drag = useDraggable({ id: task.id });
  const drop = useDroppable({ id: `card:${task.id}` });
  return (
    <div
      ref={(el) => {
        drag.setNodeRef(el);
        drop.setNodeRef(el);
      }}
      {...drag.listeners}
      {...drag.attributes}
      data-testid="board-card"
      className={cn(
        "rounded-lg border bg-card shadow-xs",
        drag.isDragging && "opacity-40",
        drop.isOver && !drag.isDragging && "border-t-2 border-t-primary",
      )}
    >
      {children}
    </div>
  );
}

function Column({
  status,
  count,
  children,
}: {
  status: TaskStatus;
  count: number;
  children: ReactNode;
}) {
  const drop = useDroppable({ id: `col:${status}` });
  return (
    <section
      ref={drop.setNodeRef}
      data-testid={`board-column-${status}`}
      aria-label={STATUS_LABELS[status]}
      className={cn(
        "flex min-h-0 w-72 shrink-0 flex-col rounded-xl bg-muted/50 p-2",
        drop.isOver && "ring-2 ring-primary/40",
      )}
    >
      <h3 className="mb-2 flex items-center justify-between px-1 text-sm font-medium">
        {STATUS_LABELS[status]}
        <span className="text-xs text-muted-foreground">{count}</span>
      </h3>
      <div className="flex min-h-16 flex-1 flex-col gap-1.5 overflow-y-auto">{children}</div>
    </section>
  );
}

export function Board({
  items,
  today,
  projects,
  selected,
  onSelect,
  onToggle,
  onMove,
}: {
  items: TaskItem[];
  today: string;
  projects: Map<string, Project>;
  selected: string | null;
  onSelect: (id: string) => void;
  onToggle: (t: TaskItem, done: boolean) => void;
  onMove: (m: MoveRequest) => void;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const [dragging, setDragging] = useState<string | null>(null);
  const draggingTask = items.find((t) => t.id === dragging);

  const row = (t: TaskItem) => (
    <TaskRow
      task={t}
      today={today}
      project={t.projectId === null ? undefined : projects.get(t.projectId)}
      selected={selected === t.id}
      onSelect={() => onSelect(t.id)}
      onToggle={(done) => onToggle(t, done)}
    />
  );

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={(e: DragStartEvent) => setDragging(String(e.active.id))}
      onDragCancel={() => setDragging(null)}
      onDragEnd={(e: DragEndEvent) => {
        setDragging(null);
        if (e.over === null) return;
        const m = planMove(items, String(e.active.id), String(e.over.id));
        if (m !== null) onMove(m);
      }}
    >
      <div className="flex h-full min-h-0 gap-3 overflow-x-auto p-3" data-testid="task-board">
        {COLUMNS.map((s) => {
          const col = items.filter((t) => t.status === s);
          return (
            <Column key={s} status={s} count={col.length}>
              {col.map((t) => (
                <Card key={t.id} task={t}>
                  {row(t)}
                </Card>
              ))}
            </Column>
          );
        })}
      </div>
      <DragOverlay>
        {draggingTask === undefined ? null : (
          <div className="w-68 rounded-lg border bg-card shadow-lg">{row(draggingTask)}</div>
        )}
      </DragOverlay>
    </DndContext>
  );
}
