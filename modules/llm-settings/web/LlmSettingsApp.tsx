import { useNarrow, type AppProps } from "@desk/module-sdk/web";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@desk/ui/components/tabs";
import { cn } from "@desk/ui/lib/utils";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { errorMessage, llmApi, OVERVIEW_KEY } from "./api.ts";
import { ModelsTab } from "./ModelsTab.tsx";
import { PricesTab } from "./PricesTab.tsx";
import { ProvidersTab } from "./ProvidersTab.tsx";
import { UsageTab } from "./UsageTab.tsx";

// LLM 설정 앱 (T6.10~T6.13): provider 연결, 모델과 용도별 기본 모델, 단가, 비용 대시보드와 예산

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

const TABS = ["providers", "models", "prices", "usage"] as const;
type Tab = (typeof TABS)[number];

function toTab(v: string | undefined): Tab {
  return TABS.find((t) => t === v) ?? "providers";
}

export default function LlmSettingsApp(props: AppProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <LlmSettings {...props} />
    </QueryClientProvider>
  );
}

function LlmSettings({ params }: AppProps) {
  const [rootRef, narrow] = useNarrow();
  const [tab, setTab] = useState<Tab>(toTab(params["tab"]));
  const overview = useQuery({ queryKey: OVERVIEW_KEY, queryFn: llmApi.overview });
  const data = overview.data;
  const content = cn("min-h-0 flex-1 overflow-auto", narrow ? "p-3" : "p-4");

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col" data-narrow={narrow}>
      <Tabs
        value={tab}
        onValueChange={(v) => setTab(toTab(v))}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div
          className={cn(
            "flex items-center justify-between gap-2 border-b py-2",
            narrow ? "px-3" : "px-4",
          )}
        >
          <TabsList className={cn(narrow && "w-full")}>
            <TabsTrigger value="providers">Provider</TabsTrigger>
            <TabsTrigger value="models" data-testid="llm-models-tab">
              모델
            </TabsTrigger>
            <TabsTrigger value="prices">단가</TabsTrigger>
            <TabsTrigger value="usage">비용</TabsTrigger>
          </TabsList>
        </div>
        {overview.isError && (
          <p className={cn("pt-3 text-sm text-destructive", narrow ? "px-3" : "px-4")}>
            {errorMessage(overview.error)}
          </p>
        )}
        <TabsContent value="providers" className={content}>
          {data !== undefined && (
            <ProvidersTab overview={data} narrow={narrow} onShowModels={() => setTab("models")} />
          )}
        </TabsContent>
        <TabsContent value="models" className={content}>
          {data !== undefined && <ModelsTab overview={data} narrow={narrow} />}
        </TabsContent>
        <TabsContent value="prices" className={content}>
          {data !== undefined && <PricesTab overview={data} narrow={narrow} />}
        </TabsContent>
        <TabsContent value="usage" className={content}>
          {data !== undefined && <UsageTab overview={data} narrow={narrow} />}
        </TabsContent>
      </Tabs>
    </div>
  );
}
