import type { ShareOptionsProps } from "@desk/module-sdk/web";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import { RadioGroup, RadioGroupItem } from "@desk/ui/components/radio-group";
import { useEffect, useState } from "react";
import type { NoteIndex } from "../shared/types.ts";
import { notesApi } from "./api.ts";

// 공유 받기 "메모" 저장 옵션 (T13.10): 새 메모(폴더) 또는 기존 메모에 덧붙이기

export default function NotesShareOptions({ value, onChange }: ShareOptionsProps) {
  const [index, setIndex] = useState<NoteIndex | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    let cancelled = false;
    notesApi
      .index()
      .then((i) => !cancelled && setIndex(i))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  const mode = value["mode"] === "append" ? "append" : "new";
  const path = typeof value["path"] === "string" ? value["path"] : "";
  const set = (patch: Record<string, unknown>) => onChange({ ...value, mode, ...patch });
  const notes = (index?.notes ?? [])
    .filter((n) => q.trim() === "" || n.path.toLowerCase().includes(q.trim().toLowerCase()))
    .slice(0, 50);

  return (
    <div className="grid gap-3 text-sm" data-testid="share-options-notes">
      <RadioGroup
        value={mode}
        onValueChange={(v) => set({ mode: v, path: undefined })}
        className="flex gap-4"
      >
        <label className="flex items-center gap-2">
          <RadioGroupItem value="new" /> 새 메모
        </label>
        <label className="flex items-center gap-2">
          <RadioGroupItem value="append" /> 기존 메모에 덧붙이기
        </label>
      </RadioGroup>
      {mode === "new" ? (
        <div className="grid gap-1.5">
          <Label htmlFor="share-note-folder">폴더 (볼트 기준, 비우면 맨 위)</Label>
          <select
            id="share-note-folder"
            className="h-10 rounded-md border bg-background px-2"
            value={path}
            onChange={(e) => set({ path: e.target.value === "" ? undefined : e.target.value })}
          >
            <option value="">{index?.vault ?? "/Notes"}</option>
            {(index?.folders ?? []).map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <div className="grid gap-1.5">
          <Label htmlFor="share-note-search">덧붙일 메모</Label>
          <Input
            id="share-note-search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="메모 찾기"
          />
          <ul className="max-h-48 overflow-y-auto rounded-md border" role="listbox">
            {notes.map((n) => (
              <li key={n.path}>
                <button
                  type="button"
                  role="option"
                  aria-selected={path === n.path}
                  className={
                    path === n.path
                      ? "w-full bg-accent px-3 py-2.5 text-left font-medium"
                      : "w-full px-3 py-2.5 text-left hover:bg-accent/60"
                  }
                  onClick={() => set({ path: n.path })}
                >
                  {n.title}
                  <span className="ml-2 text-xs text-muted-foreground">{n.path}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
