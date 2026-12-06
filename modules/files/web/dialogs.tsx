import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@desk/ui/components/alert-dialog";
import { Button } from "@desk/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@desk/ui/components/dialog";
import { Input } from "@desk/ui/components/input";
import { Spinner } from "@desk/ui/components/spinner";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useState, type ReactNode } from "react";
import { formatBytes } from "../shared/kinds.ts";
import type { ConflictPolicy } from "../shared/types.ts";
import { Tabs, TabsList, TabsTrigger } from "@desk/ui/components/tabs";
import { filesApi } from "./api.ts";
import { VersionsPanel } from "./history.tsx";
import { FileTypeIcon } from "./icons.tsx";
import { formatDate, kindLabel } from "./views/ListView.tsx";

// 다이얼로그: 이름 충돌(T2.8), 이름 입력, 확인(되돌릴 수 없는 동작), 정보 보기(T2.22)

type DialogState =
  | { kind: "conflict"; names: string[]; resolve: (v: ConflictPolicy | null) => void }
  | {
      kind: "prompt";
      title: string;
      label: string;
      initial: string;
      resolve: (v: string | null) => void;
    }
  | {
      kind: "confirm";
      title: string;
      body: ReactNode;
      action: string;
      resolve: (v: boolean) => void;
    }
  | { kind: "properties"; path: string; tab: "info" | "versions" };

export function useDialogs() {
  const [state, setState] = useState<DialogState | null>(null);

  const askConflict = useCallback(
    (names: string[]) =>
      new Promise<ConflictPolicy | null>((resolve) =>
        setState({ kind: "conflict", names, resolve }),
      ),
    [],
  );
  const prompt = useCallback(
    (title: string, label: string, initial: string) =>
      new Promise<string | null>((resolve) =>
        setState({ kind: "prompt", title, label, initial, resolve }),
      ),
    [],
  );
  const confirm = useCallback(
    (title: string, body: ReactNode, action: string) =>
      new Promise<boolean>((resolve) =>
        setState({ kind: "confirm", title, body, action, resolve }),
      ),
    [],
  );
  const properties = useCallback(
    (path: string, tab: "info" | "versions" = "info") =>
      setState({ kind: "properties", path, tab }),
    [],
  );

  const close = () => setState(null);
  let node: ReactNode = null;
  if (state?.kind === "conflict") {
    const done = (v: ConflictPolicy | null) => {
      state.resolve(v);
      close();
    };
    node = (
      <Dialog open onOpenChange={(o) => !o && done(null)}>
        <DialogContent data-testid="conflict-dialog">
          <DialogHeader>
            <DialogTitle>같은 이름의 항목이 있습니다</DialogTitle>
            <DialogDescription>
              {state.names.length === 1
                ? `'${state.names[0]}'이(가) 대상 폴더에 이미 있습니다.`
                : `${state.names.length}개 항목이 대상 폴더에 이미 있습니다: ${state.names.slice(0, 3).join(", ")}${state.names.length > 3 ? " …" : ""}`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:justify-between">
            <Button variant="ghost" onClick={() => done(null)}>
              취소
            </Button>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => done("skip")}>
                건너뛰기
              </Button>
              <Button variant="outline" onClick={() => done("rename")}>
                둘 다 유지
              </Button>
              <Button variant="destructive" onClick={() => done("overwrite")}>
                덮어쓰기
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  } else if (state?.kind === "prompt") {
    node = <PromptDialog key={state.title} state={state} onClose={close} />;
  } else if (state?.kind === "confirm") {
    const done = (v: boolean) => {
      state.resolve(v);
      close();
    };
    node = (
      <AlertDialog open onOpenChange={(o) => !o && done(false)}>
        <AlertDialogContent data-testid="confirm-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>{state.title}</AlertDialogTitle>
            <AlertDialogDescription>{state.body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => done(false)}>취소</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => done(true)}>
              {state.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  } else if (state?.kind === "properties") {
    node = <PropertiesDialog path={state.path} initialTab={state.tab} onClose={close} />;
  }
  return { node, askConflict, prompt, confirm, properties };
}

function PromptDialog({
  state,
  onClose,
}: {
  state: { title: string; label: string; initial: string; resolve: (v: string | null) => void };
  onClose: () => void;
}) {
  const [value, setValue] = useState(state.initial);
  const done = (v: string | null) => {
    state.resolve(v);
    onClose();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && done(null)}>
      <DialogContent className="sm:max-w-sm">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (value.trim() !== "") done(value.trim());
          }}
        >
          <DialogHeader>
            <DialogTitle>{state.title}</DialogTitle>
          </DialogHeader>
          <Input
            autoFocus
            aria-label={state.label}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onFocus={(e) => {
              const dot = e.target.value.lastIndexOf(".");
              e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length);
            }}
            className="my-4"
          />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => done(null)}>
              취소
            </Button>
            <Button type="submit">확인</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PropertiesDialog({
  path,
  initialTab,
  onClose,
}: {
  path: string;
  initialTab: "info" | "versions";
  onClose: () => void;
}) {
  const stat = useQuery({
    queryKey: ["files", "stat", path],
    queryFn: () => filesApi.stat(path, true),
  });
  const s = stat.data;
  const [tab, setTab] = useState(initialTab);
  // 버전 탭은 파일에만 있다 (T11.9)
  const isFile = s?.type === "file";
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className={isFile && tab === "versions" ? "sm:max-w-xl" : "sm:max-w-md"}
        data-testid="properties-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {s !== undefined && <FileTypeIcon entry={s} className="size-5" />}
            {s?.name === "" ? "파일 (루트)" : (s?.name ?? "정보")}
          </DialogTitle>
          <DialogDescription className="font-mono text-xs break-all">{path}</DialogDescription>
        </DialogHeader>
        {isFile && (
          <Tabs value={tab} onValueChange={(v) => setTab(v === "versions" ? "versions" : "info")}>
            <TabsList>
              <TabsTrigger value="info">정보</TabsTrigger>
              <TabsTrigger value="versions" data-testid="properties-versions-tab">
                버전
              </TabsTrigger>
            </TabsList>
          </Tabs>
        )}
        {s === undefined ? (
          <div className="flex justify-center p-6">
            <Spinner className="size-6 text-primary" />
          </div>
        ) : isFile && tab === "versions" ? (
          <VersionsPanel path={s.path} onRestored={() => void stat.refetch()} />
        ) : (
          <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-2 text-sm">
            <dt className="text-muted-foreground">종류</dt>
            <dd>
              {kindLabel(s)}{" "}
              {s.mime !== "inode/directory" && (
                <span className="text-xs text-muted-foreground">({s.mime})</span>
              )}
            </dd>
            <dt className="text-muted-foreground">크기</dt>
            <dd>
              {s.contents !== undefined
                ? `${formatBytes(s.contents.bytes)} (파일 ${s.contents.files.toLocaleString()}개, 폴더 ${s.contents.dirs.toLocaleString()}개${s.contents.partial ? ", 일부만 계산" : ""})`
                : `${formatBytes(s.size)} (${s.size.toLocaleString()} 바이트)`}
            </dd>
            <dt className="text-muted-foreground">수정한 날짜</dt>
            <dd>{formatDate(s.mtime)}</dd>
            <dt className="text-muted-foreground">만든 날짜</dt>
            <dd>{formatDate(s.ctime)}</dd>
            <dt className="text-muted-foreground">권한</dt>
            <dd className="font-mono text-xs">{s.mode}</dd>
            {s.broken === true && (
              <>
                <dt className="text-muted-foreground">링크</dt>
                <dd className="text-destructive">파일 볼륨 밖을 가리키거나 대상이 없는 링크</dd>
              </>
            )}
          </dl>
        )}
        <DialogFooter>
          <Button onClick={onClose}>닫기</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
