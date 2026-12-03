import { useHost } from "@desk/module-sdk/web";
import type { LlmProvider, RegistryEntry } from "@desk/shared";
import { Badge } from "@desk/ui/components/badge";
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
import { Label } from "@desk/ui/components/label";
import { Textarea } from "@desk/ui/components/textarea";
import { cn } from "@desk/ui/lib/utils";
import { useMutation } from "@tanstack/react-query";
import { ExternalLinkIcon, SearchIcon } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { errorMessage, llmApi } from "./api.ts";

// provider 추가/수정 (T6.10). 키 저장은 재인증이 필요하다. 시크릿 값은 서버가 돌려주지 않는다.

export const KIND_LABEL: Record<RegistryEntry["kind"], string> = {
  official: "공식",
  community: "커뮤니티",
  compatible: "OpenAI 호환",
};
const KIND_ORDER: RegistryEntry["kind"][] = ["official", "community", "compatible"];

const headersSchema = z.record(z.string(), z.string());

function validateHeaders(text: string): string | null {
  if (text.trim() === "") return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return headersSchema.safeParse(parsed).success
      ? null
      : '{"이름": "값"} 형태의 JSON 객체여야 합니다';
  } catch {
    return "JSON 형식이 아닙니다";
  }
}

export function ProviderDialog({
  registry,
  provider,
  onClose,
  onCreated,
  onSaved,
}: {
  registry: RegistryEntry[];
  /** null이면 새로 추가 */
  provider: LlmProvider | null;
  onClose: () => void;
  onCreated: (id: string, entry: RegistryEntry, label: string) => void;
  onSaved: () => void;
}) {
  const initial =
    provider === null ? null : (registry.find((r) => r.id === provider.providerId) ?? null);
  const [entry, setEntry] = useState<RegistryEntry | null>(initial);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        {entry === null ? (
          provider === null ? (
            <RegistryPicker registry={registry} onPick={setEntry} />
          ) : (
            <DialogHeader>
              <DialogTitle>알 수 없는 provider</DialogTitle>
              <DialogDescription>
                {provider.providerId}는 이 버전에서 지원하지 않습니다. 지우고 다시 추가하세요.
              </DialogDescription>
            </DialogHeader>
          )
        ) : (
          <ProviderForm
            entry={entry}
            provider={provider}
            onBack={provider === null ? () => setEntry(null) : null}
            onCreated={onCreated}
            onSaved={onSaved}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function RegistryPicker({
  registry,
  onPick,
}: {
  registry: RegistryEntry[];
  onPick: (e: RegistryEntry) => void;
}) {
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const matches = registry.filter(
    (r) =>
      query === "" ||
      r.label.toLowerCase().includes(query) ||
      r.id.toLowerCase().includes(query) ||
      r.package.toLowerCase().includes(query),
  );
  return (
    <>
      <DialogHeader>
        <DialogTitle>LLM provider 추가</DialogTitle>
        <DialogDescription>연결할 provider를 고르세요.</DialogDescription>
      </DialogHeader>
      <div className="space-y-1.5">
        <Label htmlFor="llm-registry-search">provider 검색</Label>
        <div className="relative">
          <SearchIcon className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            id="llm-registry-search"
            className="pl-8"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="OpenAI, Anthropic, Ollama…"
            autoFocus
          />
        </div>
      </div>
      <div className="max-h-[55vh] space-y-4 overflow-y-auto">
        {KIND_ORDER.map((kind) => {
          const group = matches.filter((r) => r.kind === kind);
          if (group.length === 0) return null;
          return (
            <section key={kind}>
              <h4 className="mb-1.5 text-xs font-medium text-muted-foreground">
                {KIND_LABEL[kind]}
              </h4>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {group.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    className="rounded-md border p-2 text-left text-sm hover:bg-muted"
                    onClick={() => onPick(r)}
                    data-testid="llm-registry-item"
                  >
                    <span className="font-medium">{r.label}</span>
                    <span className="block truncate font-mono text-xs text-muted-foreground">
                      {r.package}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          );
        })}
        {matches.length === 0 && (
          <p className="py-6 text-center text-sm text-muted-foreground">
            맞는 provider가 없습니다.
          </p>
        )}
      </div>
    </>
  );
}

function ProviderForm({
  entry,
  provider,
  onBack,
  onCreated,
  onSaved,
}: {
  entry: RegistryEntry;
  provider: LlmProvider | null;
  onBack: (() => void) | null;
  onCreated: (id: string, entry: RegistryEntry, label: string) => void;
  onSaved: () => void;
}) {
  const host = useHost();
  const [label, setLabel] = useState(provider?.label ?? entry.label);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      entry.fields.map((f) => [f.name, f.secret ? "" : (provider?.config[f.name] ?? "")]),
    ),
  );
  const secretsSet = new Set(provider?.secretsSet ?? []);
  const value = (name: string) => values[name] ?? "";

  const problems = entry.fields.flatMap((f) => {
    const v = value(f.name).trim();
    if (f.required && v === "" && !(f.secret && secretsSet.has(f.name)))
      return [`${f.label}을(를) 입력하세요`];
    if (f.kind === "headers") {
      const err = validateHeaders(v);
      return err === null ? [] : [`${f.label}: ${err}`];
    }
    return [];
  });

  const save = useMutation({
    mutationFn: async () => {
      if (provider === null) {
        const filled = Object.fromEntries(
          Object.entries(values).filter(([, v]) => v.trim() !== ""),
        );
        return host.withReauth(() =>
          llmApi.createProvider({ providerId: entry.id, label: label.trim(), values: filled }),
        );
      }
      await host.withReauth(() =>
        llmApi.updateProvider(provider.id, { label: label.trim(), values }),
      );
      return null;
    },
    onSuccess: (res) => {
      host.toast({ title: "provider를 저장했습니다", severity: "success" });
      if (res === null) onSaved();
      else onCreated(res.id, entry, label.trim());
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (problems.length === 0) save.mutate();
      }}
    >
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          {provider === null ? `${entry.label} 연결` : `${provider.label} 수정`}
          <Badge variant="outline">{KIND_LABEL[entry.kind]}</Badge>
        </DialogTitle>
        <DialogDescription>
          키는 마스터 키로 암호화해 저장하고 다시 보여 주지 않습니다.{" "}
          <a
            href={entry.docs}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-0.5 text-primary underline-offset-4 hover:underline"
          >
            문서 <ExternalLinkIcon className="size-3" />
          </a>
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-1.5">
        <Label htmlFor="llm-provider-label">이름</Label>
        <Input
          id="llm-provider-label"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          maxLength={100}
        />
      </div>
      {entry.fields.map((f) => {
        const id = `llm-field-${f.name}`;
        const stored = f.secret && secretsSet.has(f.name);
        const placeholder = stored ? "저장됨 (비워 두면 그대로 유지)" : f.placeholder;
        const onChange = (v: string) => setValues((prev) => ({ ...prev, [f.name]: v }));
        return (
          <div key={f.name} className="space-y-1.5">
            <Label htmlFor={id}>
              {f.label}
              {f.required && <span className="text-destructive">*</span>}
            </Label>
            {f.kind === "headers" || f.kind === "multiline" ? (
              <Textarea
                id={id}
                className={cn("min-h-20", f.kind === "headers" && "font-mono text-xs")}
                value={value(f.name)}
                onChange={(e) => onChange(e.target.value)}
                placeholder={
                  placeholder ?? (f.kind === "headers" ? '{"X-Header": "value"}' : undefined)
                }
                spellCheck={false}
              />
            ) : (
              <Input
                id={id}
                type={f.secret ? "password" : f.kind === "url" ? "url" : "text"}
                autoComplete={f.secret ? "new-password" : "off"}
                spellCheck={false}
                value={value(f.name)}
                onChange={(e) => onChange(e.target.value)}
                placeholder={placeholder}
              />
            )}
            {f.help !== undefined && <p className="text-xs text-muted-foreground">{f.help}</p>}
          </div>
        );
      })}
      {problems.length > 0 && (
        <ul className="text-xs text-muted-foreground">
          {problems.map((p) => (
            <li key={p}>• {p}</li>
          ))}
        </ul>
      )}
      <DialogFooter>
        {onBack !== null && (
          <Button type="button" variant="ghost" className="mr-auto" onClick={onBack}>
            다른 provider 고르기
          </Button>
        )}
        <Button
          type="submit"
          disabled={save.isPending || problems.length > 0 || label.trim() === ""}
        >
          저장 (본인 확인)
        </Button>
      </DialogFooter>
    </form>
  );
}
