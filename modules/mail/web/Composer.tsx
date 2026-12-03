import { useDeskDropTarget, useHost } from "@desk/module-sdk/web";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@desk/ui/components/select";
import { cn } from "@desk/ui/lib/utils";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import {
  BoldIcon,
  ItalicIcon,
  LinkIcon,
  ListIcon,
  ListOrderedIcon,
  PaperclipIcon,
  QuoteIcon,
  SendIcon,
  Trash2Icon,
  UnderlineIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Address, Draft, DraftPatch, Identity } from "../shared/types.ts";
import { errorMessage, formatSize, mailApi } from "./api.ts";
import { RecipientInput } from "./RecipientInput.tsx";

// 작성 화면 (T4.9, T4.10, T4.20): Tiptap 에디터, 초안 자동 저장(1.5초 디바운스), 첨부(컴퓨터/파일 관리자에서 끌어오기),
// From 드롭다운(전 계정 Identity), 보내기 전 확인 (SPEC 10절 8항).

const SAVE_DELAY = 1500;

type Fields = Pick<Draft, "identityId" | "to" | "cc" | "bcc" | "subject" | "html">;

export function Composer({
  draft: initial,
  identities,
  onClose,
  onSent,
}: {
  draft: Draft;
  identities: Identity[];
  onClose: () => void;
  onSent: () => void;
}) {
  const host = useHost();
  const [fields, setFields] = useState<Fields>({
    identityId: initial.identityId,
    to: initial.to,
    cc: initial.cc,
    bcc: initial.bcc,
    subject: initial.subject,
    html: initial.html,
  });
  const [attachments, setAttachments] = useState(initial.attachments);
  const [showCc, setShowCc] = useState(initial.cc.length > 0 || initial.bcc.length > 0);
  const [state, setState] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const [confirm, setConfirm] = useState(false);
  const [sending, setSending] = useState(false);
  const [discard, setDiscard] = useState(false);
  const pending = useRef<DraftPatch>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const dropRef = useRef<HTMLDivElement>(null);

  const flush = async (): Promise<void> => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    const patch = pending.current;
    pending.current = {};
    if (Object.keys(patch).length === 0) return;
    setState("saving");
    try {
      await mailApi.patchDraft(initial.id, patch);
      setState(Object.keys(pending.current).length === 0 ? "saved" : "dirty");
    } catch (err) {
      pending.current = { ...patch, ...pending.current };
      setState("error");
      throw err;
    }
  };

  const update = (patch: Partial<Fields>) => {
    setFields((f) => ({ ...f, ...patch }));
    pending.current = { ...pending.current, ...patch };
    setState("dirty");
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void flush().catch(() => undefined);
    }, SAVE_DELAY);
  };

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
      const patch = pending.current;
      if (Object.keys(patch).length > 0)
        void mailApi.patchDraft(initial.id, patch).catch(() => undefined);
    },
    [initial.id],
  );

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, autolink: true } }),
      Placeholder.configure({ placeholder: "내용을 입력하세요" }),
    ],
    content: initial.html,
    shouldRerenderOnTransaction: true,
    immediatelyRender: true,
    editorProps: { attributes: { "aria-label": "본문", class: "desk-mail-prose" } },
    onUpdate: ({ editor: e }) => update({ html: e.getHTML() }),
  });

  const addFiles = async (files: FileList | File[]) => {
    for (const f of Array.from(files)) {
      try {
        const d = await mailApi.upload(initial.id, f);
        setAttachments(d.attachments);
      } catch (err) {
        host.toast({
          title: `${f.name}을(를) 첨부하지 못했습니다`,
          body: errorMessage(err),
          severity: "error",
        });
      }
    }
  };

  // T4.10: 파일 관리자 창에서 끌어 온 파일 (셸 공통 드래그 프로토콜, ADR 014)
  const overFiles = useDeskDropTarget(dropRef, {
    accepts: (p) => p.items.some((i) => i.kind === "file" && !i.isDir),
    onDrop: (p) => {
      void (async () => {
        for (const item of p.items.filter((i) => !i.isDir)) {
          try {
            const d = await mailApi.attachFile(initial.id, item.path);
            setAttachments(d.attachments);
          } catch (err) {
            host.toast({
              title: `${item.name}을(를) 첨부하지 못했습니다`,
              body: errorMessage(err),
              severity: "error",
            });
          }
        }
      })();
    },
  });

  const identity = identities.find((i) => i.id === fields.identityId) ?? null;
  const recipients = fields.to.length + fields.cc.length + fields.bcc.length;

  const send = async () => {
    setSending(true);
    try {
      await flush();
      const res = await mailApi.send(initial.id);
      host.toast({
        title: "메일을 보냈습니다",
        ...(res.savedToSent ? { body: "보낸편지함에 저장됨" } : {}),
        severity: "success",
      });
      onSent();
    } catch (err) {
      host.toast({ title: "메일을 보내지 못했습니다", body: errorMessage(err), severity: "error" });
    } finally {
      setSending(false);
      setConfirm(false);
    }
  };

  return (
    <div
      ref={dropRef}
      data-testid="composer"
      className={cn(
        "relative flex h-full min-h-0 flex-col bg-background",
        overFiles && "ring-2 ring-primary ring-inset",
      )}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files.length > 0) {
          e.preventDefault();
          void addFiles(e.dataTransfer.files);
        }
      }}
    >
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <h2 className="flex-1 truncate text-sm font-semibold">
          {initial.mode === "new" ? "새 메일" : initial.mode === "forward" ? "전달" : "답장"}
        </h2>
        <span
          className="text-xs text-muted-foreground"
          data-testid="draft-state"
          data-state={state}
        >
          {state === "saved"
            ? "초안 저장됨"
            : state === "saving"
              ? "저장 중…"
              : state === "error"
                ? "저장 실패"
                : "수정됨"}
        </span>
        <Button size="sm" variant="ghost" aria-label="초안 버리기" onClick={() => setDiscard(true)}>
          <Trash2Icon />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label="작성 닫기"
          onClick={() => {
            void flush()
              .catch(() => undefined)
              .finally(onClose);
          }}
        >
          <XIcon />
        </Button>
      </div>

      <div className="flex items-center gap-2 border-b px-3 py-1.5">
        <span className="w-16 shrink-0 text-sm text-muted-foreground">보내는 사람</span>
        <Select value={fields.identityId ?? ""} onValueChange={(v) => update({ identityId: v })}>
          <SelectTrigger size="sm" className="min-w-0 flex-1" aria-label="보내는 사람">
            <SelectValue placeholder="보낼 주소를 고르세요" />
          </SelectTrigger>
          <SelectContent>
            {identities.map((i) => (
              <SelectItem key={i.id} value={i.id}>
                {i.displayName === "" ? i.address : `${i.displayName} <${i.address}>`}
                <span className="ml-2 text-xs text-muted-foreground">{viaLabel(i)}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {!showCc && (
          <Button size="sm" variant="ghost" onClick={() => setShowCc(true)}>
            참조/숨은 참조
          </Button>
        )}
      </div>
      <RecipientInput
        id="mail-to"
        label="받는 사람"
        value={fields.to}
        onChange={(to: Address[]) => update({ to })}
      />
      {showCc && (
        <>
          <RecipientInput
            id="mail-cc"
            label="참조"
            value={fields.cc}
            onChange={(cc) => update({ cc })}
          />
          <RecipientInput
            id="mail-bcc"
            label="숨은 참조"
            value={fields.bcc}
            onChange={(bcc) => update({ bcc })}
          />
        </>
      )}
      <div className="flex items-center gap-2 border-b px-3 py-1.5">
        <label htmlFor="mail-subject" className="w-16 shrink-0 text-sm text-muted-foreground">
          제목
        </label>
        <input
          id="mail-subject"
          value={fields.subject}
          maxLength={998}
          className="min-w-0 flex-1 bg-transparent py-1 text-sm outline-none"
          onChange={(e) => update({ subject: e.target.value.replace(/[\r\n]/g, " ") })}
        />
      </div>

      <Toolbar editor={editor} />
      <div
        className="desk-mail-editor min-h-0 flex-1 overflow-auto px-4 py-3"
        onClick={() => editor.chain().focus().run()}
      >
        <EditorContent editor={editor} />
      </div>

      {attachments.length > 0 && (
        <ul className="flex flex-wrap gap-2 border-t px-3 py-2" aria-label="첨부">
          {attachments.map((a) => (
            <li
              key={a.id}
              data-testid="draft-attachment"
              className="flex items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-1 text-xs"
            >
              <PaperclipIcon className="size-3" />
              <span className="max-w-48 truncate">{a.name}</span>
              <span className="text-muted-foreground">{formatSize(a.size)}</span>
              <button
                type="button"
                aria-label={`${a.name} 첨부 빼기`}
                className="opacity-60 hover:opacity-100"
                onClick={() => {
                  void mailApi
                    .removeAttachment(initial.id, a.id)
                    .then((d) => setAttachments(d.attachments))
                    .catch((err: unknown) =>
                      host.toast({
                        title: "첨부를 빼지 못했습니다",
                        body: errorMessage(err),
                        severity: "error",
                      }),
                    );
                }}
              >
                <XIcon className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center gap-2 border-t px-3 py-2">
        <Button
          onClick={() => {
            if (recipients === 0) {
              host.toast({ title: "받는 사람을 넣으세요", severity: "warning" });
              return;
            }
            if (identity === null) {
              host.toast({ title: "보내는 주소를 고르세요", severity: "warning" });
              return;
            }
            setConfirm(true);
          }}
          disabled={sending}
        >
          <SendIcon /> 보내기
        </Button>
        <Button variant="outline" onClick={() => fileInput.current?.click()}>
          <PaperclipIcon /> 첨부
        </Button>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          aria-label="첨부할 파일"
          onChange={(e) => {
            if (e.target.files !== null) void addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <span className="ml-auto text-xs text-muted-foreground">
          파일 관리자에서 끌어다 놓아도 첨부됩니다
        </span>
      </div>

      <AlertDialog open={confirm} onOpenChange={(o) => !sending && setConfirm(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>메일을 보낼까요?</AlertDialogTitle>
            <AlertDialogDescription>보낸 메일은 되돌릴 수 없습니다.</AlertDialogDescription>
          </AlertDialogHeader>
          <dl
            className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1 text-sm"
            data-testid="send-summary"
          >
            <dt className="text-muted-foreground">보내는 사람</dt>
            <dd className="truncate">{identity?.address}</dd>
            <dt className="text-muted-foreground">보내는 방식</dt>
            <dd>{identity === null ? "" : viaLabel(identity)}</dd>
            <dt className="text-muted-foreground">받는 사람</dt>
            <dd>{recipients}명</dd>
            <dt className="text-muted-foreground">첨부</dt>
            <dd>{attachments.length}개</dd>
          </dl>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={sending}>취소</AlertDialogCancel>
            <AlertDialogAction
              disabled={sending}
              onClick={(e) => {
                e.preventDefault();
                void send();
              }}
            >
              {sending ? "보내는 중…" : "보내기"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={discard} onOpenChange={setDiscard}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>초안을 버릴까요?</AlertDialogTitle>
            <AlertDialogDescription>작성 중인 내용과 첨부가 지워집니다.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                pending.current = {};
                void mailApi.deleteDraft(initial.id).finally(onClose);
              }}
            >
              버리기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export function viaLabel(i: Identity): string {
  if (i.sendVia.kind === "gmail-alias") return "Gmail 경유";
  if (i.sendVia.kind === "mailgun-api") return "Mailgun API";
  return `SMTP · ${i.sendAccountLabel}`;
}

function btn(label: string, active: boolean, run: () => void, icon: ReactNode) {
  return (
    <Button
      type="button"
      size="icon-sm"
      variant={active ? "secondary" : "ghost"}
      aria-label={label}
      aria-pressed={active}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      {icon}
    </Button>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  return (
    <div className="flex items-center gap-0.5 border-b px-2 py-1" role="toolbar" aria-label="서식">
      {btn(
        "굵게",
        editor.isActive("bold"),
        () => editor.chain().focus().toggleBold().run(),
        <BoldIcon />,
      )}
      {btn(
        "기울임",
        editor.isActive("italic"),
        () => editor.chain().focus().toggleItalic().run(),
        <ItalicIcon />,
      )}
      {btn(
        "밑줄",
        editor.isActive("underline"),
        () => editor.chain().focus().toggleUnderline().run(),
        <UnderlineIcon />,
      )}
      {btn(
        "글머리 목록",
        editor.isActive("bulletList"),
        () => editor.chain().focus().toggleBulletList().run(),
        <ListIcon />,
      )}
      {btn(
        "번호 목록",
        editor.isActive("orderedList"),
        () => editor.chain().focus().toggleOrderedList().run(),
        <ListOrderedIcon />,
      )}
      {btn(
        "인용",
        editor.isActive("blockquote"),
        () => editor.chain().focus().toggleBlockquote().run(),
        <QuoteIcon />,
      )}
      {btn(
        "링크",
        editor.isActive("link"),
        () => {
          if (editor.isActive("link")) {
            editor.chain().focus().unsetLink().run();
            return;
          }
          const href = window.prompt("링크 주소 (https://…)");
          if (href !== null && /^(https?:\/\/|mailto:)/i.test(href.trim()))
            editor.chain().focus().setLink({ href: href.trim() }).run();
        },
        <LinkIcon />,
      )}
    </div>
  );
}
