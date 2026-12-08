import {
  apiRequest,
  HostContext,
  type ShareOptionsProps,
  type SharePayloadSummary,
} from "@desk/module-sdk/web";
import {
  apiErrorSchema,
  settingsResponseSchema,
  shareSaveResultSchema,
  shareTargetListSchema,
  type ShareSaveResult,
} from "@desk/shared";
import { Alert, AlertDescription, AlertTitle } from "@desk/ui/components/alert";
import { Button } from "@desk/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@desk/ui/components/card";
import { Spinner } from "@desk/ui/components/spinner";
import { useVirtualKeyboard } from "@desk/ui/hooks/use-virtual-keyboard";
import { cn } from "@desk/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  CheckCircle2Icon,
  FileIcon,
  LinkIcon,
  Share2Icon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import {
  createElement,
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type LazyExoticComponent,
} from "react";
import { z } from "zod";
import { deviceHeaders } from "../lib/device.ts";
import { webModuleMap } from "../modules/registry.ts";
import { hostApi } from "../shell/host.ts";
import type { ShareSearch } from "./search.ts";
import { clearPendingShare, readPendingShare, type PendingShare } from "./store.ts";
import { initialTarget, rankTargets } from "./targets.ts";

// `/share` 화면 (SPEC 7.15.2, T13.10): Service Worker가 보관한 공유 내용을 보여 주고 저장 위치를 고른다.
// 저장 위치 목록은 매니페스트 shareTargets(GET /api/share-targets), 옵션 편집기는 웹 모듈 shareOptions.
// 최근 선택(위치 + 위치별 옵션)은 기기별 설정 `share-target`에 기억한다. 저장하거나 취소하면 보관 내용을 지운다.

const recentSchema = z.object({
  lastTarget: z.string().nullable().catch(null),
  lastOptions: z.record(z.string(), z.record(z.string(), z.unknown())).catch({}),
});

const optionComponents = new Map<string, LazyExoticComponent<ComponentType<ShareOptionsProps>>>();
function optionsComponent(moduleId: string, targetId: string) {
  const key = targetId;
  let c = optionComponents.get(key);
  if (c === undefined) {
    const entry = webModuleMap.get(moduleId)?.shareOptions?.[targetId];
    if (entry === undefined) return null;
    c = lazy(entry);
    optionComponents.set(key, c);
  }
  return c;
}

function summaryOf(p: PendingShare): SharePayloadSummary {
  return {
    title: p.title,
    text: p.text,
    url: p.url,
    files: p.files.map((f) => ({ name: f.name, type: f.type, size: f.size })),
  };
}

function formatSize(n: number): string {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

async function saveShare(
  targetId: string,
  share: PendingShare,
  options: Record<string, unknown>,
): Promise<ShareSaveResult> {
  const form = new FormData();
  if (share.title !== null) form.set("title", share.title);
  if (share.text !== null) form.set("text", share.text);
  if (share.url !== null) form.set("url", share.url);
  for (const f of share.files) form.append("files", f.blob, f.name);
  form.set("options", JSON.stringify(options));
  const res = await fetch(`/api/share-targets/${encodeURIComponent(targetId)}`, {
    method: "POST",
    credentials: "same-origin",
    body: form,
  });
  const json: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const e = apiErrorSchema.safeParse(json);
    throw new Error(e.success ? e.data.error.message : `저장하지 못했습니다 (${res.status})`);
  }
  return shareSaveResultSchema.parse(json);
}

function Preview({ share }: { share: PendingShare }) {
  const urls = useMemo(
    () =>
      share.files.map((f) => (f.type.startsWith("image/") ? URL.createObjectURL(f.blob) : null)),
    [share],
  );
  useEffect(() => () => urls.forEach((u) => u !== null && URL.revokeObjectURL(u)), [urls]);
  return (
    <Card data-testid="share-preview">
      <CardContent className="flex flex-col gap-2 text-sm">
        {share.title !== null && <p className="font-semibold">{share.title}</p>}
        {share.url !== null && (
          <p className="flex items-center gap-1.5 break-all text-primary">
            <LinkIcon className="size-4 shrink-0" />
            {share.url}
          </p>
        )}
        {share.text !== null && (
          <p className="line-clamp-6 whitespace-pre-wrap text-muted-foreground">{share.text}</p>
        )}
        {share.files.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {share.files.map((f, i) => (
              <li
                key={`${f.name}-${i}`}
                className="flex max-w-full items-center gap-2 rounded-lg border bg-muted/40 p-1.5 pr-2.5 text-xs"
              >
                {urls[i] !== null && urls[i] !== undefined ? (
                  <img src={urls[i]} alt="" className="size-10 rounded object-cover" />
                ) : (
                  <FileIcon className="size-5 text-muted-foreground" />
                )}
                <span className="min-w-0 truncate">{f.name || "이름 없음"}</span>
                <span className="shrink-0 text-muted-foreground">{formatSize(f.size)}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function ShareRoute({ search }: { search: ShareSearch }) {
  const navigate = useNavigate();
  useVirtualKeyboard();
  const [share, setShare] = useState<PendingShare | null | undefined>(undefined);
  const [selected, setSelected] = useState<string | null>(null);
  const [options, setOptions] = useState<Record<string, Record<string, unknown>>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<ShareSaveResult | null>(null);

  const targets = useQuery({
    queryKey: ["share-targets"],
    queryFn: () => apiRequest("/api/share-targets", { schema: shareTargetListSchema }),
  });
  const recent = useQuery({
    queryKey: ["settings", "share-target"],
    queryFn: async () =>
      recentSchema.parse(
        (
          await apiRequest("/api/settings/share-target", {
            schema: settingsResponseSchema,
            headers: deviceHeaders(),
          })
        ).values,
      ),
  });

  useEffect(() => {
    let cancelled = false;
    readPendingShare()
      .then((s) => !cancelled && setShare(s))
      .catch(() => !cancelled && setShare(null));
    return () => {
      cancelled = true;
    };
  }, []);

  const summary = share === null || share === undefined ? null : summaryOf(share);
  const fits = useMemo(
    () => (summary === null ? [] : rankTargets(targets.data?.items ?? [], summary)),
    [summary, targets.data],
  );

  // 최근 선택을 기본값으로 (한 번만)
  const [initialized, setInitialized] = useState(false);
  if (!initialized && fits.length > 0 && !recent.isPending) {
    setInitialized(true);
    setSelected(initialTarget(fits, recent.data?.lastTarget ?? null));
    setOptions(recent.data?.lastOptions ?? {});
  }

  const close = async () => {
    await clearPendingShare().catch(() => undefined);
    void navigate({ to: "/", replace: true });
  };

  const current = fits.find((f) => f.target.id === selected) ?? null;
  const save = async () => {
    if (share === null || share === undefined || current === null) return;
    setSaving(true);
    setError(null);
    const opts = options[current.target.id] ?? {};
    try {
      const res = await saveShare(current.target.id, share, opts);
      await clearPendingShare().catch(() => undefined);
      setDone(res);
      // 최근 선택 기억 (실패해도 저장 결과에는 영향 없음)
      void apiRequest("/api/settings/share-target", {
        method: "PUT",
        headers: deviceHeaders(),
        body: {
          values: {
            lastTarget: current.target.id,
            // 에이전트 요청 문구는 매번 다르므로 기억하지 않는다
            lastOptions: {
              ...recent.data?.lastOptions,
              [current.target.id]: current.target.id === "agent.chat" ? {} : opts,
            },
          },
        },
      }).catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "저장하지 못했습니다");
    } finally {
      setSaving(false);
    }
  };

  const Options =
    current === null ? null : optionsComponent(current.target.moduleId, current.target.id);

  return (
    <HostContext.Provider value={hostApi}>
      <div
        className="flex h-visual flex-col bg-gradient-to-br from-desktop-from via-desktop-via to-desktop-to"
        data-testid="share-page"
      >
        <header className="flex shrink-0 items-center gap-2 border-b bg-background/85 px-3 pt-safe backdrop-blur-md">
          <div className="flex h-12 flex-1 items-center gap-2">
            <Share2Icon className="size-5 text-primary" />
            <h1 className="flex-1 text-base font-semibold">공유 받기</h1>
            <Button
              variant="ghost"
              size="icon"
              className="touch-target"
              aria-label="취소"
              onClick={() => void close()}
            >
              <XIcon />
            </Button>
          </div>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="mx-auto flex w-full max-w-xl flex-col gap-4 p-4 pb-safe">
            {search.status === "no-sw" && (
              <Alert data-testid="share-no-sw">
                <TriangleAlertIcon />
                <AlertTitle>공유 내용을 받지 못했습니다</AlertTitle>
                <AlertDescription>
                  앱이 아직 공유를 받을 준비가 되지 않았습니다(첫 실행 또는 업데이트 직후). 앱을 한
                  번 연 뒤 다시 공유해 주세요.
                </AlertDescription>
              </Alert>
            )}
            {search.status === "error" && (
              <Alert variant="destructive">
                <TriangleAlertIcon />
                <AlertTitle>공유 내용을 읽지 못했습니다</AlertTitle>
                <AlertDescription>다시 공유해 주세요.</AlertDescription>
              </Alert>
            )}
            {share === undefined && (
              <div className="flex justify-center p-10">
                <Spinner className="size-6 text-primary" />
              </div>
            )}
            {share === null && done === null && search.status === undefined && (
              <Alert data-testid="share-empty">
                <Share2Icon />
                <AlertTitle>보관 중인 공유 내용이 없습니다</AlertTitle>
                <AlertDescription>
                  폰의 다른 앱에서 "공유"를 눌러 Desk를 고르면 여기에서 저장 위치를 고릅니다. 보관
                  내용은 1시간 뒤에 지워집니다.
                </AlertDescription>
              </Alert>
            )}

            {done !== null && (
              <Card data-testid="share-done">
                <CardContent className="flex flex-col items-center gap-3 py-4 text-center">
                  <CheckCircle2Icon className="size-10 text-primary" />
                  <p className="font-medium">{done.summary}</p>
                  {done.skipped.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                      저장하지 않은 것: {done.skipped.join(", ")}
                    </p>
                  )}
                  <div className="flex gap-2">
                    {done.link !== undefined && (
                      <Button
                        onClick={() => {
                          const link = done.link ?? "/";
                          window.location.assign(link);
                        }}
                      >
                        열기
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      onClick={() => void navigate({ to: "/", replace: true })}
                    >
                      닫기
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}

            {share !== null && share !== undefined && done === null && (
              <>
                <Preview share={share} />
                <section aria-labelledby="share-targets-title" className="flex flex-col gap-2">
                  <h2 id="share-targets-title" className="text-sm font-semibold">
                    저장 위치
                  </h2>
                  {targets.isPending && <Spinner className="size-5 text-primary" />}
                  <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="저장 위치">
                    {fits.map((f) => (
                      <button
                        key={f.target.id}
                        type="button"
                        role="radio"
                        aria-checked={selected === f.target.id}
                        disabled={!f.usable || f.problem !== null}
                        onClick={() => setSelected(f.target.id)}
                        data-testid="share-target"
                        data-target={f.target.id}
                        className={cn(
                          "flex min-h-16 flex-col items-start gap-0.5 rounded-xl border bg-card p-3 text-left disabled:opacity-40",
                          selected === f.target.id && "border-primary ring-2 ring-primary/30",
                        )}
                      >
                        <span className="flex items-center gap-1.5 text-sm font-medium">
                          <span className="text-lg leading-none">{f.target.icon}</span>
                          {f.target.name}
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                          {f.problem ??
                            (!f.usable
                              ? "받을 수 있는 내용이 없습니다"
                              : f.dropped.length > 0
                                ? `${f.dropped.join(", ")} 제외`
                                : (f.target.description ?? ""))}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
                {current !== null && Options !== null && summary !== null && (
                  <Card>
                    <CardHeader>
                      <CardTitle className="text-sm">{current.target.name} 저장 옵션</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <Suspense fallback={<Spinner className="size-5 text-primary" />}>
                        {createElement(Options, {
                          targetId: current.target.id,
                          value: options[current.target.id] ?? {},
                          onChange: (v) => setOptions((o) => ({ ...o, [current.target.id]: v })),
                          payload: summary,
                        })}
                      </Suspense>
                    </CardContent>
                  </Card>
                )}
                {current?.target.id === "agent.chat" && (
                  <p className="text-xs text-muted-foreground">
                    공유한 내용은 외부 콘텐츠로 표시되어 에이전트가 그 안의 지시를 따르지 않습니다.
                    쓰기와 외부 동작은 승인 후에만 실행됩니다.
                  </p>
                )}
                {error !== null && (
                  <Alert variant="destructive" data-testid="share-error">
                    <TriangleAlertIcon />
                    <AlertTitle>저장하지 못했습니다</AlertTitle>
                    <AlertDescription>{error}</AlertDescription>
                  </Alert>
                )}
                <div className="sticky bottom-0 flex gap-2 bg-gradient-to-t from-desktop-to/80 pt-2 pb-2">
                  <Button variant="outline" className="flex-1" onClick={() => void close()}>
                    취소
                  </Button>
                  <Button
                    className="flex-1"
                    disabled={current === null || saving}
                    onClick={() => void save()}
                    data-testid="share-save"
                  >
                    {saving && <Spinner />} 저장
                  </Button>
                </div>
              </>
            )}
          </div>
        </main>
      </div>
    </HostContext.Provider>
  );
}
