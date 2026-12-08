import { useHost } from "@desk/module-sdk/web";
import type { LlmOverview, ModelPriceItem } from "@desk/shared";
import { Alert, AlertDescription } from "@desk/ui/components/alert";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@desk/ui/components/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@desk/ui/components/table";
import { cn } from "@desk/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { InfoIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import {
  errorMessage,
  llmApi,
  OVERVIEW_KEY,
  parseNumber,
  PRICES_KEY,
  type PriceInput,
} from "./api.ts";

// 단가 탭 (T6.12): 모델별 1M 토큰 단가. 스냅샷 값을 사용자 값으로 덮어쓸 수 있다.

type Editing = { price: ModelPriceItem | null; providerId?: string; modelId?: string } | null;

function num(v: number | null): string {
  return v === null ? "-" : String(v);
}

function numberField(id: string, label: string, value: string, set: (v: string) => void) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        inputMode="decimal"
        value={value}
        onChange={(e) => set(e.target.value)}
        className="tabular-nums"
      />
    </div>
  );
}

function PriceTerm({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="flex justify-between gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{num(value)}</dd>
    </div>
  );
}

export function PricesTab({ overview, narrow }: { overview: LlmOverview; narrow: boolean }) {
  const host = useHost();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Editing>(null);
  const [filter, setFilter] = useState("");
  const prices = useQuery({ queryKey: PRICES_KEY, queryFn: llmApi.prices });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: PRICES_KEY });
    void qc.invalidateQueries({ queryKey: OVERVIEW_KEY });
  };
  const remove = useMutation({
    mutationFn: (id: string) => llmApi.deletePrice(id),
    onSuccess: refresh,
    onError: (err) =>
      host.toast({ title: "지우지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const providerLabel = (id: string) => overview.registry.find((r) => r.id === id)?.label ?? id;
  const q = filter.trim().toLowerCase();
  const items = (prices.data?.items ?? []).filter(
    (p) =>
      q === "" || p.modelId.toLowerCase().includes(q) || p.providerId.toLowerCase().includes(q),
  );
  const unpriced = overview.providers.flatMap((p) =>
    p.models
      .filter((m) => !m.priced)
      .map((m) => ({ providerId: p.providerId, modelId: m.modelId })),
  );

  return (
    <div className="grid gap-3">
      <Alert>
        <InfoIcon />
        <AlertDescription>
          단위: 100만(1M) 토큰당 가격. 출처: models.dev (MIT) 2026-12-03 스냅샷, 200k 초과 구간 단가
          미반영 — 추정치입니다. 실제 청구액은 provider 콘솔에서 확인하세요.
        </AlertDescription>
      </Alert>
      {unpriced.length > 0 && (
        <div className="rounded-md border border-amber-500/50 p-3 text-sm">
          <p className="mb-2 font-medium">단가가 없는 등록 모델</p>
          <div className="flex flex-wrap gap-1.5">
            {unpriced.map((u) => (
              <Button
                key={`${u.providerId}/${u.modelId}`}
                size={narrow ? "sm" : "xs"}
                variant="outline"
                className={cn(
                  narrow && "h-auto min-h-11 max-w-full whitespace-normal wrap-anywhere",
                )}
                onClick={() =>
                  setEditing({ price: null, providerId: u.providerId, modelId: u.modelId })
                }
              >
                <PlusIcon />
                {providerLabel(u.providerId)} / {u.modelId}
              </Button>
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className={cn("space-y-1.5", narrow ? "min-w-0 flex-1" : "w-64")}>
          <Label htmlFor="llm-price-filter">모델 검색</Label>
          <Input
            id="llm-price-filter"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="provider 또는 모델 ID"
          />
        </div>
        <Button
          size={narrow ? "default" : "sm"}
          className={cn(narrow && "touch-target")}
          onClick={() => setEditing({ price: null })}
        >
          <PlusIcon />
          {narrow ? "추가" : "단가 추가"}
        </Button>
      </div>
      {prices.isError && <p className="text-sm text-destructive">{errorMessage(prices.error)}</p>}
      {narrow ? (
        // 좁은 화면 (모바일): 9열 표 대신 카드 행
        <ul className="divide-y rounded-md border">
          {items.map((p) => (
            <li
              key={p.id}
              className="flex items-start gap-2 py-2 pr-1 pl-3"
              data-testid="llm-price-row"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <span>{providerLabel(p.providerId)}</span>
                  {p.source === "user" ? (
                    <Badge>사용자</Badge>
                  ) : (
                    <Badge variant="secondary">스냅샷</Badge>
                  )}
                  <span>{p.currency}</span>
                </div>
                <p className="font-mono text-xs wrap-anywhere">{p.modelId}</p>
                <dl className="grid grid-cols-2 gap-x-3 text-xs tabular-nums">
                  <PriceTerm label="입력" value={p.input} />
                  <PriceTerm label="출력" value={p.output} />
                  <PriceTerm label="캐시 읽기" value={p.cacheRead} />
                  <PriceTerm label="캐시 쓰기" value={p.cacheWrite} />
                </dl>
              </div>
              <div className="flex shrink-0">
                <Button
                  size="icon"
                  variant="ghost"
                  className="touch-target"
                  aria-label={`${p.modelId} 단가 수정`}
                  onClick={() => setEditing({ price: p })}
                >
                  <PencilIcon />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="touch-target"
                  aria-label={`${p.modelId} 단가 지우기`}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(p.id)}
                >
                  <Trash2Icon />
                </Button>
              </div>
            </li>
          ))}
          {prices.isSuccess && items.length === 0 && (
            <li className="py-8 text-center text-sm text-muted-foreground">단가가 없습니다.</li>
          )}
        </ul>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Provider</TableHead>
              <TableHead>모델</TableHead>
              <TableHead className="text-right">입력</TableHead>
              <TableHead className="text-right">출력</TableHead>
              <TableHead className="text-right">캐시 읽기</TableHead>
              <TableHead className="text-right">캐시 쓰기</TableHead>
              <TableHead>통화</TableHead>
              <TableHead>출처</TableHead>
              <TableHead className="w-20" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((p) => (
              <TableRow key={p.id} data-testid="llm-price-row">
                <TableCell>{providerLabel(p.providerId)}</TableCell>
                <TableCell className="max-w-64 truncate font-mono text-xs">{p.modelId}</TableCell>
                <TableCell className="text-right tabular-nums">{num(p.input)}</TableCell>
                <TableCell className="text-right tabular-nums">{num(p.output)}</TableCell>
                <TableCell className="text-right tabular-nums">{num(p.cacheRead)}</TableCell>
                <TableCell className="text-right tabular-nums">{num(p.cacheWrite)}</TableCell>
                <TableCell>{p.currency}</TableCell>
                <TableCell>
                  {p.source === "user" ? (
                    <Badge>사용자</Badge>
                  ) : (
                    <Badge variant="secondary">스냅샷</Badge>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`${p.modelId} 단가 수정`}
                    onClick={() => setEditing({ price: p })}
                  >
                    <PencilIcon />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`${p.modelId} 단가 지우기`}
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(p.id)}
                  >
                    <Trash2Icon />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
            {prices.isSuccess && items.length === 0 && (
              <TableRow>
                <TableCell colSpan={9} className="py-8 text-center text-muted-foreground">
                  단가가 없습니다.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      )}
      {editing !== null && (
        <PriceDialog
          overview={overview}
          editing={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function PriceDialog({
  overview,
  editing,
  onClose,
  onSaved,
}: {
  overview: LlmOverview;
  editing: NonNullable<Editing>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const host = useHost();
  const p = editing.price;
  const [providerId, setProviderId] = useState(
    p?.providerId ?? editing.providerId ?? overview.registry[0]?.id ?? "",
  );
  const [modelId, setModelId] = useState(p?.modelId ?? editing.modelId ?? "");
  const [input, setInput] = useState(p === null ? "" : String(p.input));
  const [output, setOutput] = useState(p === null ? "" : String(p.output));
  const [cacheRead, setCacheRead] = useState(p?.cacheRead == null ? "" : String(p.cacheRead));
  const [cacheWrite, setCacheWrite] = useState(p?.cacheWrite == null ? "" : String(p.cacheWrite));
  const [currency, setCurrency] = useState(p?.currency ?? "USD");

  const build = (): PriceInput | string => {
    const i = parseNumber(input);
    const o = parseNumber(output);
    const cr = parseNumber(cacheRead);
    const cw = parseNumber(cacheWrite);
    if (providerId === "" || modelId.trim() === "") return "provider와 모델을 정하세요";
    if (i == null || o == null) return "입력/출력 단가는 0 이상의 숫자여야 합니다";
    if (cr === undefined || cw === undefined)
      return "캐시 단가는 비우거나 0 이상의 숫자여야 합니다";
    if (!/^[A-Z]{3}$/.test(currency)) return "통화는 USD 같은 3글자 코드입니다";
    return {
      providerId,
      modelId: modelId.trim(),
      input: i,
      output: o,
      cacheRead: cr,
      cacheWrite: cw,
      currency,
    };
  };
  const built = build();

  const save = useMutation({
    mutationFn: (body: PriceInput) => llmApi.savePrice(body),
    onSuccess: () => {
      host.toast({ title: "단가를 저장했습니다", severity: "success" });
      onSaved();
    },
    onError: (err) =>
      host.toast({ title: "저장하지 못했습니다", body: errorMessage(err), severity: "error" }),
  });

  const registered = overview.providers
    .filter((x) => x.providerId === providerId)
    .flatMap((x) => x.models.map((m) => m.modelId));

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{p === null ? "단가 추가" : "단가 수정"}</DialogTitle>
          <DialogDescription>
            100만 토큰당 가격입니다. 저장하면 사용자 값으로 표시되고 스냅샷보다 우선합니다.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (typeof built !== "string") save.mutate(built);
          }}
        >
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="llm-price-provider">Provider</Label>
              <Select value={providerId} onValueChange={setProviderId} disabled={p !== null}>
                <SelectTrigger id="llm-price-provider" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {overview.registry.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="llm-price-model">모델 ID</Label>
              <Input
                id="llm-price-model"
                list="llm-price-models"
                className="font-mono"
                value={modelId}
                onChange={(e) => setModelId(e.target.value)}
                disabled={p !== null}
                spellCheck={false}
              />
              <datalist id="llm-price-models">
                {registered.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {numberField("llm-price-input", "입력 (1M 토큰)", input, setInput)}
            {numberField("llm-price-output", "출력 (1M 토큰)", output, setOutput)}
            {numberField("llm-price-cache-read", "캐시 읽기 (선택)", cacheRead, setCacheRead)}
            {numberField("llm-price-cache-write", "캐시 쓰기 (선택)", cacheWrite, setCacheWrite)}
          </div>
          <div className="w-32 space-y-1.5">
            <Label htmlFor="llm-price-currency">통화</Label>
            <Input
              id="llm-price-currency"
              value={currency}
              maxLength={3}
              onChange={(e) => setCurrency(e.target.value.toUpperCase())}
            />
          </div>
          {typeof built === "string" && <p className="text-xs text-muted-foreground">{built}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              취소
            </Button>
            <Button type="submit" disabled={typeof built === "string" || save.isPending}>
              저장
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
