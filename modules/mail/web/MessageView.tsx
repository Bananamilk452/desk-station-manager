import { useHost } from "@desk/module-sdk/web";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@desk/ui/components/dropdown-menu";
import { Spinner } from "@desk/ui/components/spinner";
import { useQuery } from "@tanstack/react-query";
import {
  FolderInputIcon,
  ForwardIcon,
  ImageOffIcon,
  MailIcon,
  PaperclipIcon,
  ReplyAllIcon,
  ReplyIcon,
  StarIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ComposeMode, Folder, MessageDetail } from "../shared/types.ts";
import { errorMessage, folderLabel, formatSize, longDate, mailApi, srcdocOf } from "./api.ts";

// 읽기 화면 (T4.6): 정화한 본문을 sandboxed iframe(스크립트 불가)으로 보여 주고, 원격 이미지는 토글로만 연다 (ADR 024).

export function MessageView({
  id,
  folders,
  inTrash,
  onCompose,
  onAction,
}: {
  id: string;
  folders: Folder[];
  inTrash: boolean;
  onCompose: (mode: ComposeMode, sourceId: string) => void;
  onAction: (
    action: "unseen" | "flag" | "unflag" | "trash" | "delete" | "move",
    folderId?: string,
  ) => Promise<void>;
}) {
  const host = useHost();
  const [remote, setRemote] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const q = useQuery({
    queryKey: ["mail", "message", id, remote],
    queryFn: () => mailApi.message(id, remote),
  });

  const [lastId, setLastId] = useState(id);
  if (id !== lastId) {
    setLastId(id);
    setRemote(false);
  }

  if (q.isPending)
    return (
      <div className="flex h-full items-center justify-center text-muted-foreground">
        <Spinner />
      </div>
    );
  if (q.isError)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
        <p>메일을 열지 못했습니다</p>
        <p className="text-xs">{errorMessage(q.error)}</p>
      </div>
    );
  const m = q.data;
  const act = (a: Parameters<typeof onAction>[0], folderId?: string) => {
    void onAction(a, folderId).catch((err: unknown) =>
      host.toast({
        title: "메일 서버에 반영하지 못했습니다",
        body: errorMessage(err),
        severity: "error",
      }),
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="message-view" data-message-id={m.id}>
      <div className="flex flex-wrap items-center gap-1 border-b px-3 py-1.5">
        <Button size="sm" variant="ghost" onClick={() => onCompose("reply", m.id)}>
          <ReplyIcon /> 답장
        </Button>
        <Button size="sm" variant="ghost" onClick={() => onCompose("replyAll", m.id)}>
          <ReplyAllIcon /> 전체 답장
        </Button>
        <Button size="sm" variant="ghost" onClick={() => onCompose("forward", m.id)}>
          <ForwardIcon /> 전달
        </Button>
        <div className="flex-1" />
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="읽지 않음으로 표시"
          onClick={() => act("unseen")}
        >
          <MailIcon />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={m.flagged ? "별표 빼기" : "별표"}
          aria-pressed={m.flagged}
          onClick={() => act(m.flagged ? "unflag" : "flag")}
        >
          <StarIcon className={m.flagged ? "fill-amber-400 text-amber-500" : ""} />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon-sm" variant="ghost" aria-label="이동">
              <FolderInputIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>폴더로 이동</DropdownMenuLabel>
            {folders
              .filter((f) => f.id !== m.folderId)
              .map((f) => (
                <DropdownMenuItem key={f.id} onSelect={() => act("move", f.id)}>
                  {folderLabel(f)}
                </DropdownMenuItem>
              ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={inTrash ? "영구 삭제" : "삭제"}
          onClick={() => (inTrash ? setConfirmDelete(true) : act("trash"))}
        >
          <Trash2Icon />
        </Button>
      </div>

      <div className="border-b px-5 py-3">
        <h2
          className="text-lg leading-snug font-semibold break-words"
          data-testid="message-subject"
        >
          {m.subject || "(제목 없음)"}
        </h2>
        <div className="mt-2 grid grid-cols-[4.5rem_1fr] gap-x-2 gap-y-0.5 text-sm">
          <span className="text-muted-foreground">보낸 사람</span>
          <span className="truncate">
            {m.from.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(", ")}
          </span>
          <span className="text-muted-foreground">받는 사람</span>
          <span className="truncate">{m.to.map((a) => a.address).join(", ")}</span>
          {m.cc.length > 0 && (
            <>
              <span className="text-muted-foreground">참조</span>
              <span className="truncate">{m.cc.map((a) => a.address).join(", ")}</span>
            </>
          )}
          <span className="text-muted-foreground">날짜</span>
          <span>{longDate(m.date)}</span>
        </div>
      </div>

      {m.blockedRemote > 0 && !remote && (
        <div
          className="flex items-center gap-2 border-b bg-muted/50 px-5 py-1.5 text-xs"
          data-testid="remote-banner"
        >
          <ImageOffIcon className="size-4 text-muted-foreground" />
          <span className="flex-1">
            원격 이미지 {m.blockedRemote}개를 차단했습니다. 보낸 사람이 메일 열람 여부를 알 수
            있습니다.
          </span>
          <Button size="xs" variant="outline" onClick={() => setRemote(true)}>
            원격 이미지 보기
          </Button>
        </div>
      )}

      <MailBody key={`${m.id}:${m.remoteAllowed ? 1 : 0}`} detail={m} />

      {m.attachments.filter((a) => !a.inline).length > 0 && (
        <ul className="flex flex-wrap gap-2 border-t px-4 py-2" aria-label="첨부 파일">
          {m.attachments
            .filter((a) => !a.inline)
            .map((a) => (
              <li key={a.index}>
                <a
                  href={mailApi.attachmentUrl(m.id, a.index)}
                  download={a.filename}
                  className="flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs hover:bg-accent"
                >
                  <PaperclipIcon className="size-3" />
                  <span className="max-w-56 truncate">{a.filename}</span>
                  <span className="text-muted-foreground">{formatSize(a.size)}</span>
                </a>
              </li>
            ))}
        </ul>
      )}

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>영구 삭제할까요?</AlertDialogTitle>
            <AlertDialogDescription>
              메일 서버에서도 지워지며 되돌릴 수 없습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction onClick={() => act("delete")}>영구 삭제</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** 본문 iframe. 스크립트 없이 같은 출처로 두고(allow-same-origin) 높이만 맞춘다. 메일이 바뀌면 key로 새로 만든다. */
function MailBody({ detail }: { detail: MessageDetail }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(200);
  useEffect(() => {
    const el = ref.current;
    if (el === null) return undefined;
    const measure = () => {
      const doc = el.contentDocument;
      if (doc?.documentElement) setHeight(Math.max(120, doc.documentElement.scrollHeight + 4));
    };
    el.addEventListener("load", measure);
    const t = setInterval(measure, 500);
    const stop = setTimeout(() => clearInterval(t), 5000);
    return () => {
      el.removeEventListener("load", measure);
      clearInterval(t);
      clearTimeout(stop);
    };
  }, []);
  return (
    <div className="min-h-0 flex-1 overflow-auto bg-white">
      <iframe
        ref={ref}
        title="메일 본문"
        data-testid="mail-body"
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={srcdocOf(detail.html)}
        className="block w-full border-0"
        style={{ height }}
      />
    </div>
  );
}
