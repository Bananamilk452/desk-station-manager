import { Checkbox } from "@desk/ui/components/checkbox";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@desk/ui/components/select";
import { Switch } from "@desk/ui/components/switch";
import { Textarea } from "@desk/ui/components/textarea";
import { cn } from "@desk/ui/lib/utils";
import { useState } from "react";

// JSON Schema(zod.toJSONSchema) → 간단한 입력 폼. 트리거 설정과 동작 입력에 쓴다.
// 문자열 칸에는 `{{trigger.x}}` 같은 변수를 쓸 수 있고, 숫자/참거짓 칸도 변수를 넣으면 글자로 둔다.

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** anyOf [x, null] → x */
function unwrap(s: Json): Json {
  const any = Array.isArray(s["anyOf"]) ? s["anyOf"].filter(isObj) : [];
  const inner = any.find((x) => x["type"] !== "null");
  return inner === undefined
    ? s
    : {
        ...inner,
        ...(s["title"] === undefined ? {} : { title: s["title"] }),
        ...(s["description"] === undefined ? {} : { description: s["description"] }),
      };
}

const LONG = /text|content|body|prompt|notes|description|diff/i;

function enumOf(s: Json): string[] | null {
  if (Array.isArray(s["enum"])) return s["enum"].filter((x): x is string => typeof x === "string");
  return null;
}

/** `oneOf: [{ const, title }]` → 이름 붙은 선택지 (예: 웹훅 보낼 곳) */
function choicesOf(s: Json): Array<{ value: string; label: string }> | null {
  if (!Array.isArray(s["oneOf"])) return null;
  return s["oneOf"].filter(isObj).flatMap((o) => {
    const v = str(o["const"]);
    return v === undefined ? [] : [{ value: v, label: str(o["title"]) ?? v }];
  });
}

export function SchemaForm({
  schema,
  value,
  onChange,
  idPrefix,
  hide = [],
  narrow = false,
}: {
  schema: Json;
  value: Json;
  onChange: (v: Json) => void;
  idPrefix: string;
  hide?: string[];
  /** 좁은 화면: 라벨을 칸 위에 둔다 */
  narrow?: boolean;
}) {
  const props = isObj(schema["properties"]) ? schema["properties"] : {};
  const required = new Set(Array.isArray(schema["required"]) ? schema["required"] : []);
  const entries = Object.entries(props).filter(([k]) => !hide.includes(k));
  if (entries.length === 0)
    return <p className="text-xs text-muted-foreground">설정할 항목이 없습니다.</p>;
  return (
    <div className="flex flex-col gap-2.5">
      {entries.map(([key, raw]) => {
        if (!isObj(raw)) return null;
        const s = unwrap(raw);
        const id = `${idPrefix}-${key}`;
        const label = str(s["title"]) ?? key;
        const desc = str(s["description"]);
        const set = (v: unknown) => {
          const next = { ...value };
          if (v === undefined) delete next[key];
          else next[key] = v;
          onChange(next);
        };
        return (
          <div
            key={key}
            className={cn(
              "grid grid-cols-[10rem_1fr] items-start gap-2 text-sm",
              narrow &&
                "grid-cols-1 gap-1 [&_input]:h-9 [&_input]:text-base [&_textarea]:text-base",
            )}
          >
            <div className={cn("pt-1.5", narrow && "pt-0")}>
              <Label htmlFor={id} className="text-xs">
                {label}
                {required.has(key) && s["default"] === undefined && (
                  <span className="text-destructive"> *</span>
                )}
              </Label>
              {desc !== undefined && (
                <p className="mt-0.5 text-[11px] leading-tight text-muted-foreground">{desc}</p>
              )}
            </div>
            <Field
              id={id}
              name={key}
              schema={s}
              value={value[key]}
              onChange={set}
              narrow={narrow}
            />
          </div>
        );
      })}
    </div>
  );
}

function Field({
  id,
  name,
  schema,
  value,
  onChange,
  narrow,
}: {
  id: string;
  name: string;
  schema: Json;
  value: unknown;
  onChange: (v: unknown) => void;
  narrow: boolean;
}) {
  const type = schema["type"];
  const options = enumOf(schema);
  const placeholder =
    schema["default"] === undefined ? "" : (JSON.stringify(schema["default"]) ?? "");
  const choices = choicesOf(schema);
  if (choices !== null)
    return choices.length === 0 ? (
      <p className="pt-1.5 text-xs text-muted-foreground">선택할 항목이 없습니다.</p>
    ) : (
      <Select value={typeof value === "string" ? value : ""} onValueChange={(v) => onChange(v)}>
        <SelectTrigger id={id} className="h-8 w-full">
          <SelectValue placeholder="선택" />
        </SelectTrigger>
        <SelectContent>
          {choices.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  if (options !== null)
    return (
      <Select value={typeof value === "string" ? value : ""} onValueChange={(v) => onChange(v)}>
        <SelectTrigger id={id} className="h-8 w-full">
          <SelectValue placeholder={placeholder || "선택"} />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o} value={o}>
              {o}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  if (type === "boolean")
    return typeof value === "string" ? (
      <Input
        id={id}
        className="h-8"
        value={value}
        onChange={(e) => onChange(e.target.value || undefined)}
      />
    ) : (
      <Switch
        id={id}
        checked={value === true || (value === undefined && schema["default"] === true)}
        onCheckedChange={(c) => onChange(c)}
      />
    );
  if (type === "number" || type === "integer")
    return (
      <Input
        id={id}
        className="h-8"
        inputMode="numeric"
        placeholder={placeholder}
        value={value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value)}
        onChange={(e) => {
          const t = e.target.value;
          if (t === "") onChange(undefined);
          else if (/^-?\d+(\.\d+)?$/.test(t)) onChange(Number(t));
          else onChange(t);
        }}
      />
    );
  if (type === "array") {
    const items = isObj(schema["items"]) ? unwrap(schema["items"]) : {};
    const itemEnum = enumOf(items);
    const list = Array.isArray(value) ? value : [];
    if (itemEnum !== null)
      return (
        <div className="flex flex-wrap gap-3 pt-1">
          {itemEnum.map((o) => (
            <label key={o} className="flex items-center gap-1.5 text-xs">
              <Checkbox
                checked={list.includes(o)}
                onCheckedChange={(c) =>
                  onChange(c === true ? [...list, o] : list.filter((x) => x !== o))
                }
              />
              {o}
            </label>
          ))}
        </div>
      );
    if (items["type"] === "number" || items["type"] === "integer")
      return (
        <Input
          id={id}
          className="h-8"
          placeholder="쉼표로 구분"
          value={list.join(", ")}
          onChange={(e) =>
            onChange(
              e.target.value
                .split(",")
                .map((x) => x.trim())
                .filter(Boolean)
                .map((x) => (/^-?\d+$/.test(x) ? Number(x) : x)),
            )
          }
        />
      );
    if (items["type"] === "string")
      return (
        <Textarea
          id={id}
          rows={2}
          placeholder="한 줄에 하나"
          value={list.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join("\n")}
          onChange={(e) =>
            onChange(
              e.target.value
                .split("\n")
                .map((x) => x.trim())
                .filter(Boolean),
            )
          }
        />
      );
    return <JsonField id={id} value={value} onChange={onChange} />;
  }
  if (type === "object") {
    if (isObj(schema["properties"]))
      return (
        <div className="rounded-md border p-2">
          <SchemaForm
            schema={schema}
            value={isObj(value) ? value : {}}
            idPrefix={id}
            narrow={narrow}
            onChange={(v) => onChange(Object.keys(v).length === 0 ? undefined : v)}
          />
        </div>
      );
    return <JsonField id={id} value={value} onChange={onChange} />;
  }
  const text = typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value);
  const long = LONG.test(name) || text.length > 60 || text.includes("\n");
  return long ? (
    <Textarea
      id={id}
      rows={Math.min(8, Math.max(2, text.split("\n").length))}
      className="font-mono text-xs"
      placeholder={placeholder}
      value={text}
      onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)}
    />
  ) : (
    <Input
      id={id}
      className="h-8 font-mono text-xs"
      placeholder={placeholder}
      value={text}
      onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)}
    />
  );
}

function JsonField({
  id,
  value,
  onChange,
}: {
  id: string;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const [text, setText] = useState(value === undefined ? "" : JSON.stringify(value, null, 2));
  const [bad, setBad] = useState(false);
  return (
    <Textarea
      id={id}
      rows={3}
      className={`font-mono text-xs ${bad ? "border-destructive" : ""}`}
      placeholder="JSON"
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        if (e.target.value.trim() === "") {
          setBad(false);
          onChange(undefined);
          return;
        }
        try {
          const parsed: unknown = JSON.parse(e.target.value);
          setBad(false);
          onChange(parsed);
        } catch {
          setBad(true);
        }
      }}
    />
  );
}
