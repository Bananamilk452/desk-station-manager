import {
  pathPolicy,
  toggleAiPolicy,
  useAiPolicies,
  type AiPolicyItem as AiPolicy,
} from "@desk/module-ai-actions/web/AiPolicies";
import { apiRequest, useHost } from "@desk/module-sdk/web";
import { settingsResponseSchema } from "@desk/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@desk/ui/components/context-menu";
import {
  ArchiveIcon,
  ClipboardPasteIcon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  FilePlusIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  HistoryIcon,
  InfoIcon,
  LinkIcon,
  PackageOpenIcon,
  PencilIcon,
  ScissorsIcon,
  StarIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { extName } from "../shared/paths.ts";
import type { FileEntry } from "../shared/types.ts";
import { useFileClipboard } from "./clipboard.ts";
import { useFiles } from "./context.tsx";
import { historyApi } from "./history.tsx";

// 컨텍스트 메뉴 (T2.16, Radix). 항목 위에서 열면 그 항목(선택에 없으면 선택을 바꾼다), 빈 곳이면 폴더 메뉴.

/** 폴더의 AI 처리 금지 켜기/끄기 (T10.22). 상위 폴더가 막고 있으면 체크된 채로 보인다 */
function AiPolicyItem({ path, items }: { path: string; items: AiPolicy[] }) {
  const host = useHost();
  const current = pathPolicy(items, path);
  return (
    <ContextMenuCheckboxItem
      checked={current !== undefined}
      data-testid="files-ai-toggle"
      onSelect={() => void toggleAiPolicy(host, { kind: "path", target: path }, current)}
    >
      AI 처리 금지 (하위 폴더 포함)
    </ContextMenuCheckboxItem>
  );
}

/** 폴더별 버전 기록 끄기 (T11.7). 상위 폴더가 끄고 있으면 체크된 채로 보인다 */
function VersionFolderItem({ path }: { path: string }) {
  const host = useHost();
  const qc = useQueryClient();
  const settings = useQuery({
    queryKey: ["settings", "versions"],
    queryFn: () => apiRequest("/api/settings/versions", { schema: settingsResponseSchema }),
    staleTime: 30_000,
  });
  const raw = settings.data?.values["disabledFolders"];
  const list = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  const by = list.find((d) => d === "/" || path === d || path.startsWith(`${d}/`));
  return (
    <ContextMenuCheckboxItem
      checked={by !== undefined}
      data-testid="files-versions-toggle"
      onSelect={() => {
        if (by !== undefined && by !== path) {
          host.toast({
            title: "상위 폴더에서 끄고 있습니다",
            body: `${by}의 버전 기록을 켜야 합니다`,
            severity: "warning",
          });
          return;
        }
        void historyApi
          .setFolder(path, by === undefined)
          .then(() => {
            void qc.invalidateQueries({ queryKey: ["settings", "versions"] });
            host.toast({
              title: by === undefined ? "버전 기록을 껐습니다" : "버전 기록을 켰습니다",
              body: path,
              severity: "success",
            });
          })
          .catch((err: unknown) =>
            host.toast({
              title: "바꾸지 못했습니다",
              body: err instanceof Error ? err.message : String(err),
              severity: "error",
            }),
          );
      }}
    >
      버전 기록 끄기 (하위 폴더 포함)
    </ContextMenuCheckboxItem>
  );
}

export function FileContextMenu({
  children,
  dir,
  onUploadClick,
}: {
  children: ReactNode;
  /** 빈 곳 메뉴가 가리키는 폴더 */
  dir: string;
  onUploadClick: () => void;
}) {
  const files = useFiles();
  const clipboard = useFileClipboard();
  const policies = useAiPolicies();
  const [target, setTarget] = useState<FileEntry | null>(null);
  const entries = files.entries;

  const onContextMenu = (e: React.MouseEvent) => {
    const el =
      e.target instanceof HTMLElement ? e.target.closest<HTMLElement>("[data-path]") : null;
    const path = el?.dataset["path"];
    const entry = path === undefined ? null : (entries.find((x) => x.path === path) ?? null);
    setTarget(entry);
    if (entry !== null && !files.selection.selected.has(entry.path)) {
      files.select(entry.path, { shift: false, toggle: false });
    }
  };

  const selected =
    target === null
      ? []
      : files.selection.selected.has(target.path)
        ? [...files.selection.selected]
        : [target.path];
  const isFav = target !== null && files.favorites.includes(target.path);

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild onContextMenu={onContextMenu}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56" data-testid="files-context-menu">
        {target === null ? (
          <>
            <ContextMenuItem onSelect={() => files.actions.newFolder(dir)}>
              <FolderPlusIcon /> 새 폴더
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => files.actions.newFile(dir)}>
              <FilePlusIcon /> 새 텍스트 파일
            </ContextMenuItem>
            <ContextMenuItem onSelect={onUploadClick}>
              <UploadIcon /> 업로드
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem
              disabled={clipboard === null}
              onSelect={() => void files.actions.paste(dir)}
            >
              <ClipboardPasteIcon /> 붙여넣기 <ContextMenuShortcut>Ctrl+V</ContextMenuShortcut>
            </ContextMenuItem>
            <ContextMenuSeparator />
            <AiPolicyItem path={dir} items={policies.items} />
            <VersionFolderItem path={dir} />
            {dir !== "/" && (
              <ContextMenuItem onSelect={() => files.actions.share(dir, true)}>
                <LinkIcon /> 이 폴더 공유 링크 만들기
              </ContextMenuItem>
            )}
            <ContextMenuItem onSelect={() => files.actions.properties(dir)}>
              <InfoIcon /> 폴더 정보
            </ContextMenuItem>
          </>
        ) : (
          <>
            <ContextMenuItem onSelect={() => files.open(target)}>
              <FolderOpenIcon /> 열기 <ContextMenuShortcut>Enter</ContextMenuShortcut>
            </ContextMenuItem>
            {target.type === "file" && (
              <ContextMenuItem onSelect={() => files.quicklook(target.path)}>
                <EyeIcon /> 퀵룩 <ContextMenuShortcut>Space</ContextMenuShortcut>
              </ContextMenuItem>
            )}
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={() => files.actions.copy(selected)}>
              <CopyIcon /> 복사 <ContextMenuShortcut>Ctrl+C</ContextMenuShortcut>
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => files.actions.cut(selected)}>
              <ScissorsIcon /> 잘라내기 <ContextMenuShortcut>Ctrl+X</ContextMenuShortcut>
            </ContextMenuItem>
            {target.type === "dir" && clipboard !== null && (
              <ContextMenuItem onSelect={() => void files.actions.paste(target.path)}>
                <ClipboardPasteIcon /> 이 폴더에 붙여넣기
              </ContextMenuItem>
            )}
            <ContextMenuItem
              disabled={selected.length !== 1}
              onSelect={() => files.startRename(target.path)}
            >
              <PencilIcon /> 이름 바꾸기 <ContextMenuShortcut>F2</ContextMenuShortcut>
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={() => files.actions.download(selected)}>
              <DownloadIcon />{" "}
              {selected.length > 1 || target.type === "dir" ? "ZIP으로 다운로드" : "다운로드"}
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => files.actions.compress(selected)}>
              <ArchiveIcon /> 압축하기
            </ContextMenuItem>
            {extName(target.name) === "zip" && (
              <>
                <ContextMenuItem onSelect={() => void files.actions.extract(target.path, "folder")}>
                  <PackageOpenIcon /> 폴더로 압축 풀기
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => void files.actions.extract(target.path, "here")}>
                  <PackageOpenIcon /> 여기에 압축 풀기
                </ContextMenuItem>
              </>
            )}
            {target.type === "dir" && (
              <ContextMenuItem onSelect={() => void files.actions.toggleFavorite(target.path)}>
                <StarIcon /> {isFav ? "즐겨찾기에서 빼기" : "즐겨찾기에 추가"}
              </ContextMenuItem>
            )}
            {target.type === "dir" && <AiPolicyItem path={target.path} items={policies.items} />}
            {target.type === "dir" && <VersionFolderItem path={target.path} />}
            <ContextMenuSeparator />
            {(target.type === "file" || target.type === "dir") && (
              <ContextMenuItem
                disabled={selected.length !== 1}
                onSelect={() => files.actions.share(target.path, target.type === "dir")}
                data-testid="files-share"
              >
                <LinkIcon /> 공유 링크 만들기
              </ContextMenuItem>
            )}
            {target.type === "file" && (
              <ContextMenuItem
                onSelect={() => files.actions.versions(target.path)}
                data-testid="files-versions"
              >
                <HistoryIcon /> 버전 기록
              </ContextMenuItem>
            )}
            <ContextMenuItem onSelect={() => files.actions.properties(target.path)}>
              <InfoIcon /> 정보 보기
            </ContextMenuItem>
            <ContextMenuItem
              variant="destructive"
              onSelect={() => void files.actions.trash(selected)}
            >
              <Trash2Icon /> 휴지통으로 이동 <ContextMenuShortcut>Del</ContextMenuShortcut>
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
