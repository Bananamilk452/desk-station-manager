import { useDroppable } from "@dnd-kit/core";
import { Button } from "@desk/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@desk/ui/components/dropdown-menu";
import { Input } from "@desk/ui/components/input";
import { ToggleGroup, ToggleGroupItem } from "@desk/ui/components/toggle-group";
import { cn } from "@desk/ui/lib/utils";
import {
  ArrowDownUpIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  ColumnsIcon,
  FolderPlusIcon,
  HardDriveIcon,
  LayoutGridIcon,
  ListIcon,
  MenuIcon,
  SearchIcon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { parentPath, pathCrumbs } from "../shared/paths.ts";
import { isSpecial, specialLabel, useFiles } from "./context.tsx";
import { DROP_PREFIX } from "./items.tsx";
import type { SortKey } from "./selection.ts";

// 상단 막대 (T2.14): 뒤로/앞으로/위로, 브레드크럼 + 주소 직접 입력, 검색, 정렬, 보기 전환

export function Toolbar({
  onUpload,
  right,
  onMenu,
}: {
  onUpload: () => void;
  right?: ReactNode;
  /** 좁은 화면: 사이드바(즐겨찾기, 휴지통 등) 열기. 뒤로/앞으로 대신 셸의 뒤로 가기를 쓴다 */
  onMenu?: (() => void) | undefined;
}) {
  const files = useFiles();
  const inTrash = isSpecial(files.location);
  const touch = files.touch;
  return (
    <div
      className="flex h-11 shrink-0 items-center gap-1 border-b px-2"
      data-testid="files-toolbar"
    >
      {onMenu !== undefined && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="위치"
          data-testid="files-sidebar-button"
          onClick={onMenu}
        >
          <MenuIcon />
        </Button>
      )}
      {!touch && (
        <>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="뒤로"
            disabled={!files.canBack}
            onClick={files.back}
          >
            <ArrowLeftIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="앞으로"
            disabled={!files.canForward}
            onClick={files.forward}
          >
            <ArrowRightIcon />
          </Button>
        </>
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="상위 폴더"
        disabled={inTrash || files.cwd === "/"}
        onClick={() => files.navigate(parentPath(files.cwd))}
      >
        <ArrowUpIcon />
      </Button>
      <AddressBar />
      {!touch && <SearchBox />}
      {!inTrash && (
        <>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="새 폴더"
            onClick={() => files.actions.newFolder(files.cwd)}
          >
            <FolderPlusIcon />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="업로드" onClick={onUpload}>
            <UploadIcon />
          </Button>
          {!touch && <SortMenu />}
          {!touch && (
            <ToggleGroup
              type="single"
              size="sm"
              variant="outline"
              value={files.view}
              onValueChange={(v) => {
                if (v === "list" || v === "icons" || v === "columns") files.setView(v);
              }}
              aria-label="보기"
            >
              <ToggleGroupItem value="list" aria-label="목록 보기">
                <ListIcon />
              </ToggleGroupItem>
              <ToggleGroupItem value="icons" aria-label="아이콘 보기">
                <LayoutGridIcon />
              </ToggleGroupItem>
              <ToggleGroupItem value="columns" aria-label="컬럼 보기">
                <ColumnsIcon />
              </ToggleGroupItem>
            </ToggleGroup>
          )}
        </>
      )}
      {right}
    </div>
  );
}

function AddressBar() {
  const files = useFiles();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const loc = files.location;
  if (editing) {
    return (
      <form
        className="min-w-0 flex-1"
        onSubmit={(e) => {
          e.preventDefault();
          setEditing(false);
          const v = value.trim();
          files.navigate(v === "" ? "/" : v.startsWith("/") ? v : `/${v}`);
        }}
      >
        <Input
          autoFocus
          aria-label="경로"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => setEditing(false)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setEditing(false);
          }}
          className="h-8 font-mono text-xs"
        />
      </form>
    );
  }
  return (
    <div
      className="flex h-8 min-w-0 flex-1 cursor-text items-center gap-0.5 overflow-hidden rounded-md border bg-background/60 px-1.5 text-sm"
      onClick={() => {
        if (isSpecial(loc)) return;
        setValue(files.cwd);
        setEditing(true);
      }}
      data-testid="breadcrumb"
    >
      {isSpecial(loc) ? (
        <span className="px-1 font-medium">{specialLabel(loc)}</span>
      ) : (
        <>
          <Crumb path="/" label={<HardDriveIcon className="size-3.5" aria-label="파일 (루트)" />} />
          {pathCrumbs(files.cwd).map((c) => (
            <span key={c.path} className="flex min-w-0 items-center gap-0.5">
              <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <Crumb path={c.path} label={c.name} />
            </span>
          ))}
          {loc.kind === "search" && (
            <span className="ml-1 shrink-0 rounded bg-primary/15 px-1.5 text-xs text-primary">
              “{loc.query}” 검색 결과
            </span>
          )}
        </>
      )}
    </div>
  );
}

function Crumb({ path, label }: { path: string; label: ReactNode }) {
  const files = useFiles();
  const drop = useDroppable({ id: `${DROP_PREFIX}crumb:${path}`, data: { path } });
  return (
    <button
      ref={drop.setNodeRef}
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        files.navigate(path);
      }}
      className={cn(
        "flex h-6 min-w-0 items-center truncate rounded px-1 hover:bg-accent",
        drop.isOver && "bg-primary/25 ring-1 ring-primary",
      )}
    >
      {label}
    </button>
  );
}

function SearchBox() {
  const files = useFiles();
  const [value, setValue] = useState(files.location.kind === "search" ? files.location.query : "");
  return (
    <form
      className="relative w-48 shrink-0"
      onSubmit={(e) => {
        e.preventDefault();
        const q = value.trim();
        if (q === "") files.navigate(files.cwd);
        else files.navigate({ kind: "search", path: files.cwd, query: q });
      }}
    >
      <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="이 폴더에서 검색"
        aria-label="파일 이름 검색"
        className="h-8 pr-7 pl-7 text-xs"
      />
      {value !== "" && (
        <button
          type="button"
          aria-label="검색 지우기"
          className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
          onClick={() => {
            setValue("");
            files.navigate(files.cwd);
          }}
        >
          <XIcon className="size-3.5" />
        </button>
      )}
    </form>
  );
}

const SORT_LABELS: Record<SortKey, string> = {
  name: "이름",
  mtime: "수정한 날짜",
  size: "크기",
  type: "종류",
};
const SORT_KEYS: SortKey[] = ["name", "mtime", "size", "type"];

function SortMenu() {
  const files = useFiles();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="정렬">
          <ArrowDownUpIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuLabel>정렬 기준</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={files.sort.key}
          onValueChange={(v) => {
            const key = SORT_KEYS.find((k) => k === v);
            if (key !== undefined) files.setSort({ ...files.sort, key });
          }}
        >
          {SORT_KEYS.map((k) => (
            <DropdownMenuRadioItem key={k} value={k}>
              {SORT_LABELS[k]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={files.sort.dir}
          onValueChange={(v) =>
            files.setSort({ ...files.sort, dir: v === "desc" ? "desc" : "asc" })
          }
        >
          <DropdownMenuRadioItem value="asc">오름차순</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="desc">내림차순</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={files.showHidden}
          onCheckedChange={(v) => files.setShowHidden(v)}
        >
          숨김 파일 보기
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
