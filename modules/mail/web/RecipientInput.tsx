import { cn } from "@desk/ui/lib/utils";
import { XIcon } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { formatAddress, splitAddresses, type Address } from "../shared/types.ts";
import { mailApi } from "./api.ts";

// 받는 사람 입력 (T4.10): 칩 + 연락처 자동완성 (contacts 모듈 조회 API, T3.33)

interface Suggestion {
  name: string;
  address: string;
}

export function RecipientInput({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: Address[];
  onChange: (next: Address[]) => void;
}) {
  const [text, setText] = useState("");
  const [items, setItems] = useState<Suggestion[]>([]);
  const [active, setActive] = useState(0);
  const [invalid, setInvalid] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    const q = text.trim();
    if (q.length < 1) return undefined;
    const n = ++seq.current;
    const t = setTimeout(() => {
      void mailApi.lookup(q).then((res) => {
        if (n !== seq.current) return;
        const taken = new Set(value.map((v) => v.address.toLowerCase()));
        setItems(
          res.items
            .filter((c) => c.email !== null && !taken.has(c.email.toLowerCase()))
            .map((c) => ({ name: c.name, address: c.email ?? "" })),
        );
        setActive(0);
      });
    }, 150);
    return () => clearTimeout(t);
  }, [text, value]);

  // 입력이 비면 이전 조회 결과는 보이지 않는다
  const shown = text.trim() === "" ? [] : items;

  const add = (list: Address[]) => {
    const taken = new Set(value.map((v) => v.address.toLowerCase()));
    onChange([...value, ...list.filter((a) => !taken.has(a.address.toLowerCase()))]);
  };

  const commit = (): boolean => {
    if (text.trim() === "") return false;
    const { valid, invalid: bad } = splitAddresses(text);
    add(valid);
    setInvalid(bad.length > 0 ? bad.join(", ") : null);
    setText(bad.join(", "));
    setItems([]);
    return true;
  };

  const pick = (s: Suggestion) => {
    add([{ name: s.name, address: s.address }]);
    setText("");
    setItems([]);
    setInvalid(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (shown.length > 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      setActive((i) => (i + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length);
      return;
    }
    if (e.key === "Enter" || e.key === "," || e.key === ";" || e.key === "Tab") {
      const s = shown[active];
      if (s !== undefined && e.key !== ",") {
        e.preventDefault();
        pick(s);
        return;
      }
      if (commit() && e.key !== "Tab") e.preventDefault();
      return;
    }
    if (e.key === "Backspace" && text === "" && value.length > 0) onChange(value.slice(0, -1));
    if (e.key === "Escape") setItems([]);
  };

  return (
    <div className="relative flex min-h-9 items-start gap-2 border-b px-3 py-1.5">
      <label htmlFor={id} className="w-16 shrink-0 pt-1 text-sm text-muted-foreground">
        {label}
      </label>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
        {value.map((a) => (
          <span
            key={a.address}
            data-testid="recipient-chip"
            className="inline-flex max-w-full items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-xs"
            title={formatAddress(a)}
          >
            <span className="truncate">
              {a.name === "" ? a.address : `${a.name} <${a.address}>`}
            </span>
            <button
              type="button"
              aria-label={`${a.address} 빼기`}
              className="rounded-full opacity-60 hover:opacity-100"
              onClick={() => onChange(value.filter((v) => v.address !== a.address))}
            >
              <XIcon className="size-3" />
            </button>
          </span>
        ))}
        <input
          id={id}
          aria-label={label}
          value={text}
          autoComplete="off"
          className={cn(
            "min-w-[10rem] flex-1 bg-transparent py-0.5 text-sm outline-none",
            invalid !== null && "text-destructive",
          )}
          onChange={(e) => {
            setText(e.target.value);
            setInvalid(null);
          }}
          onKeyDown={onKeyDown}
          onBlur={() => {
            setTimeout(() => setItems([]), 150);
            commit();
          }}
        />
      </div>
      {shown.length > 0 && (
        <ul
          role="listbox"
          className="absolute top-full left-20 z-20 mt-1 w-80 overflow-hidden rounded-md border bg-popover text-sm shadow-md"
        >
          {shown.map((s, i) => (
            <li
              key={s.address}
              role="option"
              aria-selected={i === active}
              className={cn("cursor-pointer px-3 py-1.5", i === active && "bg-accent")}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(s);
              }}
            >
              <div className="font-medium">{s.name}</div>
              <div className="text-xs text-muted-foreground">{s.address}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
