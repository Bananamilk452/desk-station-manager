import type { AppProps } from "@desk/module-sdk/web";
import { useBackStep, useHost, useNarrow, useRefreshHandler } from "@desk/module-sdk/web";
import { Button } from "@desk/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@desk/ui/components/dropdown-menu";
import { Input } from "@desk/ui/components/input";
import { cn } from "@desk/ui/lib/utils";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  CalendarClockIcon,
  CalendarDaysIcon,
  CheckCircle2Icon,
  InboxIcon,
  KanbanSquareIcon,
  ListIcon,
  MoreHorizontalIcon,
  PlusIcon,
  SearchIcon,
  SunIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Project, TaskInput, TaskItem, TaskView } from "../shared/types.ts";
import { applyMove, Board, type MoveRequest } from "./Board.tsx";
import { dueLabel, errorMessage, PROJECT_COLORS, tasksApi } from "./api.ts";
import { QuickAdd } from "./QuickAdd.tsx";
import { TaskDetailPanel } from "./TaskDetail.tsx";
import { TaskRow } from "./TaskRow.tsx";

// 할 일 앱 (T10.6~T10.8): 오늘/예정/전체/칸반/완료, 프로젝트/태그 필터, 빠른 추가, 상세 편집

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

export default function TasksApp(props: AppProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <Tasks {...props} />
    </QueryClientProvider>
  );
}

const VIEWS: Array<{ id: TaskView; label: string; icon: ReactNode }> = [
  { id: "today", label: "오늘", icon: <SunIcon className="size-4" /> },
  { id: "upcoming", label: "예정", icon: <CalendarDaysIcon className="size-4" /> },
  { id: "all", label: "전체", icon: <InboxIcon className="size-4" /> },
  { id: "board", label: "칸반 보드", icon: <KanbanSquareIcon className="size-4" /> },
  { id: "done", label: "완료", icon: <CheckCircle2Icon className="size-4" /> },
];

function isView(v: string | undefined): v is TaskView {
  return VIEWS.some((x) => x.id === v);
}

function Tasks({ params, windowId }: AppProps) {
  const host = useHost();
  const qc = useQueryClient();
  // 좁은 화면 (T13.6): 보기 목록 → 할 일 목록 → 상세를 한 화면씩
  const [rootRef, narrow] = useNarrow();
  const [showNav, setShowNav] = useState(false);
  const quickRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<TaskView>(isView(params["view"]) ? params["view"] : "today");
  const [project, setProject] = useState<string | undefined>(params["project"]);
  const [tag, setTag] = useState<string | undefined>(undefined);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string | null>(params["task"] ?? null);
  const [addingProject, setAddingProject] = useState(false);
  const [optimistic, setOptimistic] = useState<TaskItem[] | null>(null);

  // 딥링크가 바뀌면 (알림 클릭, 다른 앱의 연결된 할 일) 따라간다
  const [lastParams, setLastParams] = useState(params);
  if (params !== lastParams) {
    setLastParams(params);
    if (params["task"] !== undefined) setSelected(params["task"]);
    if (isView(params["view"])) setView(params["view"]);
  }
  useEffect(() => {
    if (params["quick"] === "1") quickRef.current?.focus();
  }, [params]);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["tasks"] });
    void qc.invalidateQueries({ queryKey: ["task"] });
    void qc.invalidateQueries({ queryKey: ["projects"] });
    void qc.invalidateQueries({ queryKey: ["tags"] });
  };
  useEffect(() => host.events.subscribe("tasks", "changed", refresh));

  const listQuery = {
    view,
    ...(project === undefined ? {} : { project }),
    ...(tag === undefined ? {} : { tag }),
    ...(search.trim() === "" ? {} : { q: search.trim() }),
  };
  const list = useQuery({
    queryKey: ["tasks", listQuery],
    queryFn: () => tasksApi.list(listQuery),
    placeholderData: (prev) => prev,
  });
  const projectsQ = useQuery({ queryKey: ["projects"], queryFn: tasksApi.projects });
  const tagsQ = useQuery({ queryKey: ["tags"], queryFn: tasksApi.tags });
  const projects = useMemo(() => projectsQ.data?.items ?? [], [projectsQ.data]);
  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const [fallbackToday] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
  const today = list.data?.today ?? fallbackToday;
  const items = optimistic ?? list.data?.items ?? [];

  const fail = (title: string) => (err: unknown) =>
    host.toast({ title, body: errorMessage(err), severity: "error" });
  const toggle = useMutation({
    mutationFn: async ({ t, done }: { t: TaskItem; done: boolean }) => {
      if (!done) return { next: null, task: await tasksApi.reopen(t.id) };
      return tasksApi.complete(t.id);
    },
    onSuccess: (r) => {
      refresh();
      if (r.next !== null)
        host.toast({
          title: "다음 회차를 만들었습니다",
          body: `${r.next.title} · ${dueLabel(r.next, today)}`,
          severity: "success",
        });
    },
    onError: fail("바꾸지 못했습니다"),
  });
  const move = useMutation({
    mutationFn: (m: MoveRequest) =>
      tasksApi.move(m.id, { status: m.status, afterId: m.afterId, beforeId: m.beforeId }),
    onSettled: () => {
      setOptimistic(null);
      refresh();
    },
    onError: fail("옮기지 못했습니다"),
  });
  const addProject = useMutation({
    mutationFn: (name: string) =>
      tasksApi.createProject(name, PROJECT_COLORS[projects.length % PROJECT_COLORS.length]),
    onSuccess: (p) => {
      setAddingProject(false);
      setProject(p.id);
      setView("all");
      refresh();
    },
    onError: fail("프로젝트를 만들지 못했습니다"),
  });
  const removeProject = useMutation({
    mutationFn: (id: string) => tasksApi.removeProject(id),
    onSuccess: () => {
      setProject(undefined);
      refresh();
    },
    onError: fail("프로젝트를 지우지 못했습니다"),
  });

  const defaults: Partial<TaskInput> = {
    ...(project !== undefined && project !== "none" ? { projectId: project } : {}),
    ...(tag === undefined ? {} : { tags: [tag] }),
    ...(view === "today" ? { dueDate: today } : {}),
  };
  const currentProject = project === undefined ? undefined : projectMap.get(project);
  const title =
    currentProject !== undefined
      ? currentProject.name
      : (VIEWS.find((v) => v.id === view)?.label ?? "할 일");

  useBackStep(narrow && showNav, () => setShowNav(false));
  useBackStep(narrow && selected !== null, () => setSelected(null));
  useRefreshHandler(windowId, () => qc.invalidateQueries());
  const pane = !narrow ? "all" : selected !== null ? "detail" : showNav ? "nav" : "list";
  // 좁은 화면에서는 보기를 고르면 목록으로 돌아간다
  const picked = () => setShowNav(false);

  const row = (t: TaskItem) => (
    <TaskRow
      key={t.id}
      task={t}
      today={today}
      project={t.projectId === null ? undefined : projectMap.get(t.projectId)}
      selected={selected === t.id}
      onSelect={() => setSelected(t.id)}
      onToggle={(done) => toggle.mutate({ t, done })}
    />
  );

  return (
    <div
      ref={rootRef}
      className="flex h-full min-h-0"
      data-testid="tasks-app"
      data-narrow={narrow}
      data-pane={pane}
    >
      <aside
        className={cn(
          "flex w-52 shrink-0 flex-col gap-3 overflow-y-auto border-r bg-sidebar p-2",
          narrow && "w-full border-r-0 [&_button]:min-h-10",
          narrow && pane !== "nav" && "hidden",
        )}
        aria-label="할 일 보기"
      >
        <nav className="space-y-0.5">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              data-testid={`tasks-view-${v.id}`}
              className={cn(
                "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-sidebar-accent/60",
                view === v.id && project === undefined && "bg-sidebar-accent font-medium",
              )}
              onClick={() => {
                setView(v.id);
                setProject(undefined);
                setTag(undefined);
                picked();
              }}
            >
              {v.icon}
              {v.label}
            </button>
          ))}
        </nav>
        <section>
          <h3 className="mb-1 flex items-center justify-between px-2 text-xs font-medium text-muted-foreground">
            프로젝트
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="프로젝트 추가"
              onClick={() => setAddingProject(true)}
            >
              <PlusIcon />
            </Button>
          </h3>
          {addingProject && (
            <Input
              autoFocus
              className="mb-1 h-7"
              placeholder="프로젝트 이름"
              aria-label="새 프로젝트 이름"
              onBlur={() => setAddingProject(false)}
              onKeyDown={(e) => {
                const v = e.currentTarget.value.trim();
                if (e.key === "Enter" && !e.nativeEvent.isComposing && v !== "")
                  addProject.mutate(v);
                if (e.key === "Escape") setAddingProject(false);
              }}
            />
          )}
          <ul className="space-y-0.5">
            {projects
              .filter((p) => !p.archived)
              .map((p) => (
                <ProjectItem
                  key={p.id}
                  project={p}
                  active={project === p.id}
                  onClick={() => {
                    setProject(p.id);
                    if (view !== "board") setView("all");
                    picked();
                  }}
                  onRemove={() => removeProject.mutate(p.id)}
                />
              ))}
          </ul>
        </section>
        {(tagsQ.data?.items.length ?? 0) > 0 && (
          <section>
            <h3 className="mb-1 px-2 text-xs font-medium text-muted-foreground">태그</h3>
            <div className="flex flex-wrap gap-1 px-1">
              {tagsQ.data?.items.map((t) => (
                <button
                  key={t}
                  type="button"
                  className={cn(
                    "rounded-full border px-2 py-0.5 text-xs hover:bg-sidebar-accent/60",
                    tag === t && "border-primary bg-primary/10 text-primary",
                  )}
                  onClick={() => {
                    setTag(tag === t ? undefined : t);
                    picked();
                  }}
                >
                  #{t}
                </button>
              ))}
            </div>
          </section>
        )}
      </aside>

      <main className={cn("flex min-w-0 flex-1 flex-col", narrow && pane !== "list" && "hidden")}>
        <header className="flex items-center gap-2 border-b px-3 py-2">
          {narrow && (
            <Button
              size="icon"
              variant="ghost"
              aria-label="보기 고르기"
              data-testid="tasks-nav-button"
              onClick={() => setShowNav(true)}
            >
              <ListIcon />
            </Button>
          )}
          <h2 className="min-w-0 truncate text-base font-semibold">
            {currentProject !== undefined && (
              <span
                className="mr-1.5 inline-block size-2.5 rounded-full"
                style={{ background: currentProject.color }}
              />
            )}
            {title}
            {tag !== undefined && (
              <span className="ml-2 text-sm font-normal text-primary">#{tag}</span>
            )}
          </h2>
          <span className="text-xs text-muted-foreground">{items.length}</span>
          <span className="flex-1" />
          {currentProject !== undefined && (
            <Button
              size="sm"
              variant={view === "board" ? "secondary" : "ghost"}
              onClick={() => setView(view === "board" ? "all" : "board")}
            >
              <KanbanSquareIcon />
              칸반
            </Button>
          )}
          <div className={cn("relative", narrow ? "w-32" : "w-48")}>
            <SearchIcon className="absolute top-2 left-2 size-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="검색"
              aria-label="할 일 검색"
              className="h-8 pl-7"
            />
          </div>
        </header>
        {view !== "done" && (
          <QuickAdd
            projects={projects}
            today={today}
            defaults={defaults}
            inputRef={quickRef}
            onCreated={(id) => {
              refresh();
              if (view === "board") setSelected(id);
            }}
          />
        )}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {view === "board" ? (
            <Board
              items={items}
              today={today}
              projects={projectMap}
              selected={selected}
              onSelect={setSelected}
              onToggle={(t, done) => toggle.mutate({ t, done })}
              onMove={(m) => {
                setOptimistic(applyMove(items, m));
                move.mutate(m);
              }}
            />
          ) : (
            <TaskGroups view={view} items={items} today={today} row={row} />
          )}
          {list.isSuccess && items.length === 0 && (
            <p className="p-6 text-center text-sm text-muted-foreground">
              {view === "today" ? "오늘 할 일이 없습니다 🌸" : "할 일이 없습니다."}
            </p>
          )}
        </div>
      </main>

      {selected !== null && (
        <TaskDetailPanel
          key={selected}
          id={selected}
          projects={projects}
          onSelect={setSelected}
          onClose={() => setSelected(null)}
          fullWidth={narrow}
        />
      )}
    </div>
  );
}

function ProjectItem({
  project,
  active,
  onClick,
  onRemove,
}: {
  project: Project;
  active: boolean;
  onClick: () => void;
  onRemove: () => void;
}) {
  return (
    <li
      className={cn(
        "group flex items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-sidebar-accent/60",
        active && "bg-sidebar-accent font-medium",
      )}
    >
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
        onClick={onClick}
      >
        <span className="size-2.5 shrink-0 rounded-full" style={{ background: project.color }} />
        <span className="truncate">{project.name}</span>
        <span className="ml-auto text-xs text-muted-foreground">{project.openCount || ""}</span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="icon-xs"
            variant="ghost"
            className="opacity-0 group-hover:opacity-100"
            aria-label={`${project.name} 메뉴`}
          >
            <MoreHorizontalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem className="text-destructive" onSelect={onRemove}>
            프로젝트 지우기 (할 일은 남김)
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

/** 오늘(지난 마감/오늘), 예정(날짜별) 묶음. 그 밖에는 한 목록 */
function TaskGroups({
  view,
  items,
  today,
  row,
}: {
  view: TaskView;
  items: TaskItem[];
  today: string;
  row: (t: TaskItem) => ReactNode;
}) {
  const groups: Array<{ key: string; label: string; items: TaskItem[] }> = [];
  if (view === "today") {
    const overdue = items.filter((t) => t.dueDate !== null && t.dueDate < today);
    const rest = items.filter((t) => !(t.dueDate !== null && t.dueDate < today));
    if (overdue.length > 0) groups.push({ key: "overdue", label: "지난 마감", items: overdue });
    if (rest.length > 0) groups.push({ key: "today", label: "오늘", items: rest });
  } else if (view === "upcoming") {
    for (const t of items) {
      const key = t.dueDate ?? "";
      const g = groups.at(-1);
      if (g?.key === key) g.items.push(t);
      else
        groups.push({ key, label: dueLabel({ dueDate: key, dueTime: null }, today), items: [t] });
    }
  } else groups.push({ key: "all", label: "", items });
  return (
    <div className="space-y-3 p-2" data-testid="task-list">
      {groups.map((g) => (
        <section key={g.key}>
          {g.label !== "" && (
            <h3
              className={cn(
                "mb-1 flex items-center gap-1 px-2 text-xs font-medium text-muted-foreground",
                g.key === "overdue" && "text-destructive",
              )}
            >
              {g.key === "overdue" && <CalendarClockIcon className="size-3" />}
              {g.label}
              <span className="font-normal">· {g.items.length}</span>
            </h3>
          )}
          <div className="space-y-0.5">{g.items.map(row)}</div>
        </section>
      ))}
    </div>
  );
}
