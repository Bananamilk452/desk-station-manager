import { Badge } from "@desk/ui/components/badge";
import { Button } from "@desk/ui/components/button";
import { Input } from "@desk/ui/components/input";
import { Label } from "@desk/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@desk/ui/components/select";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { agentApi, errorMessage } from "./api.ts";

// 웹 검색 설정 (T12.29, ADR 061): 백엔드 선택, Exa 키 저장/삭제(값은 다시 보여 주지 않는다), 연결 테스트

const BACKENDS = {
  off: "끄기",
  searxng: "SearXNG (직접 운영)",
  exa: "Exa API",
} as const;
type Backend = keyof typeof BACKENDS;

const backendSchema = z.enum(["off", "searxng", "exa"]).catch("off");

export function WebSearchPanel() {
  const qc = useQueryClient();
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const settings = useQuery({
    queryKey: ["agent", "settings", "full"],
    queryFn: agentApi.settingsWithSecrets,
  });
  const backend: Backend = backendSchema.parse(settings.data?.values["webSearchBackend"]);
  const keySaved = settings.data?.secrets["exaApiKey"] === true;

  const save = useMutation({
    mutationFn: async (patch: Record<string, unknown>) => {
      const current = await agentApi.settings();
      await agentApi.saveSettings({ ...current, ...patch });
    },
    onSuccess: async () => {
      setError(null);
      setResult(null);
      setKey("");
      await qc.invalidateQueries({ queryKey: ["agent", "settings"] });
      await qc.invalidateQueries({ queryKey: ["agent", "tools"] });
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const test = useMutation({
    mutationFn: agentApi.webSearchTest,
    onSuccess: (r) => setResult(r),
    onError: (err) => setResult({ ok: false, message: errorMessage(err) }),
  });

  return (
    <div
      className="mx-4 mt-4 flex flex-col gap-3 rounded-md border p-3 text-sm"
      data-testid="web-search-panel"
    >
      <div className="flex items-center gap-2">
        <Label htmlFor="web-search-backend" className="w-24 shrink-0">
          웹 검색
        </Label>
        <Select value={backend} onValueChange={(v) => save.mutate({ webSearchBackend: v })}>
          <SelectTrigger id="web-search-backend" aria-label="웹 검색 백엔드" className="w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(BACKENDS).map(([b, label]) => (
              <SelectItem key={b} value={b}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          variant="outline"
          size="sm"
          disabled={backend === "off" || test.isPending}
          onClick={() => test.mutate()}
        >
          연결 테스트
        </Button>
        {result !== null && (
          <span className={result.ok ? "text-emerald-600" : "text-destructive"}>
            {result.message}
          </span>
        )}
      </div>
      {backend === "searxng" && (
        <p className="text-xs text-muted-foreground">
          compose <code>websearch</code> 프로필(<code>COMPOSE_PROFILES=websearch</code>)로 SearXNG를
          띄워야 합니다. 검색어는 SearXNG를 거쳐 원본 검색 엔진으로 나갑니다.
        </p>
      )}
      {backend === "exa" && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (key.trim() !== "") save.mutate({ exaApiKey: key.trim() });
          }}
        >
          <Label htmlFor="exa-key" className="w-24 shrink-0">
            Exa API 키
          </Label>
          <Badge variant={keySaved ? "default" : "outline"}>{keySaved ? "저장됨" : "없음"}</Badge>
          <Input
            id="exa-key"
            type="password"
            autoComplete="off"
            className="h-8 w-64"
            placeholder={keySaved ? "바꾸려면 새 키 입력" : "키 입력"}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <Button type="submit" size="sm" disabled={key.trim() === "" || save.isPending}>
            저장
          </Button>
          {keySaved && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => save.mutate({ exaApiKey: null })}
            >
              삭제
            </Button>
          )}
          <p className="w-full text-xs text-muted-foreground">
            키는 암호화해 저장합니다. Exa Starter 플랜은 매월 $10 무료 크레딧(이 도구가 쓰는 auto
            검색으로 약 1,400회)을 줍니다. 연결 테스트도 검색 한 번으로 계산됩니다.
          </p>
        </form>
      )}
      {error !== null && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
