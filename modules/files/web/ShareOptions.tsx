import type { ShareOptionsProps } from "@desk/module-sdk/web";
import { Button } from "@desk/ui/components/button";
import { ChevronRightIcon, CornerLeftUpIcon, FolderIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { joinPath, parentPath, pathCrumbs } from "../shared/paths.ts";
import type { FileEntry } from "../shared/types.ts";
import { filesApi } from "./api.ts";

// 공유 받기 "파일" 저장 옵션 (T13.10): 저장할 폴더 고르기 (없는 폴더는 서버가 만든다)

export default function FilesShareOptions({ value, onChange }: ShareOptionsProps) {
  const folder = typeof value["folder"] === "string" ? value["folder"] : "/Inbox";
  const [browse, setBrowse] = useState<string>(folder);
  const [dirs, setDirs] = useState<FileEntry[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    const ctrl = new AbortController();
    filesApi
      .list(browse, { hidden: false }, ctrl.signal)
      .then((r) => !cancelled && setDirs(r.entries.filter((e) => e.type === "dir")))
      .catch(() => !cancelled && setDirs([]));
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [browse]);
  const pick = (p: string) => {
    setBrowse(p);
    onChange({ ...value, folder: p });
  };
  return (
    <div className="grid gap-2 text-sm" data-testid="share-options-files">
      <p className="flex flex-wrap items-center gap-0.5 text-xs text-muted-foreground">
        저장 위치:
        <button type="button" className="rounded px-1 hover:bg-accent" onClick={() => pick("/")}>
          파일
        </button>
        {pathCrumbs(folder).map((c) => (
          <span key={c.path} className="flex items-center">
            <ChevronRightIcon className="size-3" />
            <button
              type="button"
              className="rounded px-1 font-medium text-foreground hover:bg-accent"
              onClick={() => pick(c.path)}
            >
              {c.name}
            </button>
          </span>
        ))}
      </p>
      <ul className="max-h-48 overflow-y-auto rounded-md border">
        {browse !== "/" && (
          <li>
            <button
              type="button"
              className="flex w-full items-center gap-2 px-3 py-2.5 text-left hover:bg-accent/60"
              onClick={() => pick(parentPath(browse))}
            >
              <CornerLeftUpIcon className="size-4 text-muted-foreground" /> 상위 폴더
            </button>
          </li>
        )}
        {(dirs ?? []).map((d) => (
          <li key={d.path}>
            <button
              type="button"
              className="flex w-full items-center gap-2 px-3 py-2.5 text-left hover:bg-accent/60"
              onClick={() => pick(d.path)}
            >
              <FolderIcon className="size-4 text-primary" /> {d.name}
            </button>
          </li>
        ))}
        {dirs !== null && dirs.length === 0 && (
          <li className="px-3 py-2.5 text-xs text-muted-foreground">
            하위 폴더가 없습니다 (없는 폴더는 저장할 때 만듭니다)
          </li>
        )}
      </ul>
      {folder !== "/Inbox" && (
        <Button
          variant="ghost"
          size="sm"
          className="justify-self-start"
          onClick={() => pick(joinPath("/", "Inbox"))}
        >
          기본 폴더(/Inbox)로
        </Button>
      )}
    </div>
  );
}
