import { useDroppable } from "@dnd-kit/core";
import { useHost } from "@desk/module-sdk/web";
import { Button } from "@desk/ui/components/button";
import { cn } from "@desk/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import {
  ChevronRightIcon,
  CopyIcon,
  FolderIcon,
  HardDriveIcon,
  HistoryIcon,
  LinkIcon,
  NetworkIcon,
  StarIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";
import { filesApi } from "./api.ts";
import { isSpecial, SPECIAL_VIEWS, useFiles } from "./context.tsx";
import { DROP_PREFIX } from "./items.tsx";

// 사이드바 (T2.13): 즐겨찾기, 폴더 트리(지연 로딩, 놓기 대상), 휴지통, 네트워크 드라이브 정보

export function Sidebar() {
  const favorites = useQuery({ queryKey: ["files", "favorites"], queryFn: filesApi.favorites });
  return (
    <nav
      className="flex w-52 shrink-0 flex-col overflow-y-auto border-r bg-sidebar/70 p-2 text-sm"
      aria-label="위치"
    >
      <SectionTitle>즐겨찾기</SectionTitle>
      {(favorites.data?.items ?? []).length === 0 && (
        <p className="px-2 pb-1 text-xs text-muted-foreground">폴더 메뉴에서 추가</p>
      )}
      {(favorites.data?.items ?? []).map((f) => (
        <SidebarLink
          key={f.path}
          path={f.path}
          label={f.name}
          icon={<StarIcon className="size-4 fill-amber-300/60 text-amber-500" />}
          disabled={!f.exists}
        />
      ))}
      <SectionTitle>폴더</SectionTitle>
      <TreeNode path="/" name="파일" depth={0} defaultOpen />
      <div className="mt-2" />
      <SidebarLink
        path="trash:"
        label="휴지통"
        icon={<Trash2Icon className="size-4 text-muted-foreground" />}
      />
      <SidebarLink
        path="share:"
        label="공유 링크"
        icon={<LinkIcon className="size-4 text-muted-foreground" />}
      />
      <SidebarLink
        path="versions:"
        label="삭제된 파일의 버전"
        icon={<HistoryIcon className="size-4 text-muted-foreground" />}
      />
      <div className="flex-1" />
      <SmbInfo />
    </nav>
  );
}

function SectionTitle({ children }: { children: string }) {
  return (
    <p className="px-2 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
      {children}
    </p>
  );
}

function SidebarLink({
  path,
  label,
  icon,
  disabled = false,
}: {
  path: string;
  label: string;
  icon: React.ReactNode;
  disabled?: boolean;
}) {
  const files = useFiles();
  const special = SPECIAL_VIEWS[path];
  const isTrash = path === "trash:";
  const drop = useDroppable({
    id: `${DROP_PREFIX}side:${path}`,
    data: { path },
    disabled: special !== undefined || disabled,
  });
  const active =
    special !== undefined
      ? files.location.kind === special.loc.kind
      : files.location.kind === "dir" && files.cwd === path;
  return (
    <button
      ref={drop.setNodeRef}
      type="button"
      disabled={disabled}
      onClick={() => files.navigate(special?.loc ?? path)}
      className={cn(
        "flex h-7 items-center gap-2 rounded-md px-2 text-left hover:bg-sidebar-accent/70 disabled:opacity-50",
        active && "bg-sidebar-accent font-medium text-sidebar-accent-foreground",
        drop.isOver && "bg-primary/25 ring-1 ring-primary",
      )}
      data-testid={
        isTrash
          ? "sidebar-trash"
          : special !== undefined
            ? `sidebar-${special.loc.kind}`
            : "sidebar-favorite"
      }
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );
}

function TreeNode({
  path,
  name,
  depth,
  defaultOpen = false,
}: {
  path: string;
  name: string;
  depth: number;
  defaultOpen?: boolean;
}) {
  const files = useFiles();
  // 현재 폴더의 조상이면 펼친다
  const onPath =
    !isSpecial(files.location) &&
    (path === "/" || files.cwd === path || files.cwd.startsWith(`${path}/`));
  const [open, setOpen] = useState(defaultOpen);
  const expanded = open || onPath;
  const children = useQuery({
    queryKey: ["files", "tree", path],
    queryFn: ({ signal }) => filesApi.list(path, { dirsOnly: true }, signal),
    enabled: expanded,
  });
  const drop = useDroppable({ id: `${DROP_PREFIX}tree:${path}`, data: { path } });
  const active = files.location.kind === "dir" && files.cwd === path;
  return (
    <div role="treeitem" aria-expanded={expanded} aria-selected={active}>
      <div
        ref={drop.setNodeRef}
        className={cn(
          "flex h-7 cursor-default items-center gap-1 rounded-md pr-2 hover:bg-sidebar-accent/70",
          active && "bg-sidebar-accent font-medium text-sidebar-accent-foreground",
          (drop.isOver || files.dropTarget === path) && "bg-primary/25 ring-1 ring-primary",
        )}
        style={{ paddingLeft: depth * 12 + 4 }}
        onClick={() => files.navigate(path)}
        data-testid="tree-node"
        data-tree-path={path}
      >
        <button
          type="button"
          aria-label={expanded ? "접기" : "펼치기"}
          className="flex size-4 items-center justify-center rounded text-muted-foreground hover:text-foreground"
          onClick={(e) => {
            e.stopPropagation();
            setOpen(!expanded);
          }}
        >
          <ChevronRightIcon
            className={cn("size-3.5 transition-transform", expanded && "rotate-90")}
          />
        </button>
        {path === "/" ? (
          <HardDriveIcon className="size-4 text-primary" />
        ) : (
          <FolderIcon className="size-4 fill-primary/20 text-primary" />
        )}
        <span className="truncate">{name}</span>
      </div>
      {expanded && (
        <div role="group">
          {(children.data?.entries ?? []).map((c) => (
            <TreeNode key={c.path} path={c.path} name={c.name} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  );
}

function SmbInfo() {
  const files = useFiles();
  const host = useHost();
  const smb = useQuery({ queryKey: ["files", "smb"], queryFn: filesApi.smb, staleTime: 60_000 });
  const hostname = typeof location === "undefined" ? "server" : location.hostname;
  const port = smb.data?.port ?? 445;
  const share = smb.data?.share ?? "files";
  const unc = `\\\\${hostname}\\${share}`;
  const url = `smb://${hostname}${port === 445 ? "" : `:${port}`}/${share}`;
  return (
    <div className="mt-3 rounded-lg border bg-background/60 p-2 text-xs" data-testid="smb-info">
      <p className="mb-1 flex items-center gap-1.5 font-medium">
        <NetworkIcon className="size-3.5 text-primary" /> 네트워크 드라이브
      </p>
      {smb.data?.configured === false ? (
        <button
          type="button"
          className="text-left text-primary underline-offset-2 hover:underline"
          onClick={() => host.openApp("settings", { tab: "network-drive" })}
        >
          설정에서 SMB 계정을 만드세요
        </button>
      ) : (
        <p className="text-muted-foreground">
          계정 <span className="font-mono text-foreground">{smb.data?.username ?? "…"}</span>
        </p>
      )}
      <div className="mt-1 flex items-center gap-1">
        <code className="min-w-0 flex-1 truncate rounded bg-muted px-1 py-0.5">{url}</code>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="SMB 주소 복사"
          onClick={() => files.actions.copyText(url, "SMB 주소")}
        >
          <CopyIcon />
        </Button>
      </div>
      {/* Windows 탐색기는 445 이외 포트를 UNC 경로로 열 수 없다 */}
      {port === 445 && (
        <div className="mt-1 flex items-center gap-1">
          <code className="min-w-0 flex-1 truncate rounded bg-muted px-1 py-0.5">{unc}</code>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Windows 경로 복사"
            onClick={() => files.actions.copyText(unc, "Windows 경로")}
          >
            <CopyIcon />
          </Button>
        </div>
      )}
    </div>
  );
}
