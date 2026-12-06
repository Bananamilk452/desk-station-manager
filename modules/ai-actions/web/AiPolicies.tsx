import { apiRequest, type HostApi } from "@desk/module-sdk/web";
import { ShieldOffIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { z } from "zod";
import { AI_POLICY_CHANGED, notifyAiPolicyChanged } from "./AiActions.tsx";

// AI 금지 폴더 화면 도우미 (T10.22): 메일 폴더 메뉴, 파일/메모 폴더 메뉴, 설정 앱 목록이 같이 쓴다.
// 판단의 원본은 서버(`aiPolicy.check`)다. 여기의 판정은 아이콘 표시용이다.

export const aiPolicyItemSchema = z.object({
  id: z.uuid(),
  kind: z.enum(["mail_folder", "path"]),
  accountId: z.uuid().nullable(),
  target: z.string(),
  createdAt: z.string(),
});
export type AiPolicyItem = z.infer<typeof aiPolicyItemSchema>;

export type AiPolicyInput =
  | { kind: "mail_folder"; accountId: string; target: string }
  | { kind: "path"; target: string };

export const aiPolicyApi = {
  list: async () =>
    (
      await apiRequest("/api/ai-policies", {
        schema: z.object({ items: z.array(aiPolicyItemSchema) }),
      })
    ).items,
  add: (input: AiPolicyInput) =>
    apiRequest("/api/ai-policies", { method: "POST", body: input, schema: aiPolicyItemSchema }),
  /** 금지 해제는 재인증이 필요하다 */
  remove: (host: HostApi, id: string) =>
    host.withReauth(() => apiRequest(`/api/ai-policies/${id}`, { method: "DELETE" })),
};

const norm = (p: string) => {
  const parts = p
    .normalize("NFC")
    .split("/")
    .filter((x) => x !== "");
  return `/${parts.join("/")}`;
};

/** 이 경로를 막는 항목 (자신 또는 상위 폴더). 없으면 undefined */
export function pathPolicy(items: AiPolicyItem[], path: string): AiPolicyItem | undefined {
  const p = norm(path);
  return items.find(
    (x) =>
      x.kind === "path" && (x.target === "/" || p === x.target || p.startsWith(`${x.target}/`)),
  );
}

export function mailFolderPolicy(
  items: AiPolicyItem[],
  accountId: string,
  folderPath: string,
  delimiter: string | null,
): AiPolicyItem | undefined {
  const delims = delimiter === null || delimiter === "" ? ["/", "."] : [delimiter];
  return items.find(
    (x) =>
      x.kind === "mail_folder" &&
      x.accountId === accountId &&
      (folderPath === x.target || delims.some((d) => folderPath.startsWith(`${x.target}${d}`))),
  );
}

export function useAiPolicies() {
  const [items, setItems] = useState<AiPolicyItem[]>([]);
  const refresh = useCallback(() => {
    void aiPolicyApi
      .list()
      .then(setItems)
      .catch(() => setItems([]));
  }, []);
  useEffect(() => {
    refresh();
    window.addEventListener(AI_POLICY_CHANGED, refresh);
    return () => window.removeEventListener(AI_POLICY_CHANGED, refresh);
  }, [refresh]);
  return { items, refresh };
}

/**
 * 금지를 켜거나 끈다. 상위 폴더가 막고 있으면 끌 수 없다고 알린다.
 * 바뀌면 같은 창의 다른 화면에도 알린다.
 */
export async function toggleAiPolicy(
  host: HostApi,
  input: AiPolicyInput,
  current: AiPolicyItem | undefined,
): Promise<void> {
  try {
    if (current === undefined) {
      await aiPolicyApi.add(input);
      host.toast({ title: "AI 처리를 막았습니다", body: input.target, severity: "success" });
    } else if (current.target !== (input.kind === "path" ? norm(input.target) : input.target)) {
      host.toast({
        title: "상위 폴더에서 막고 있습니다",
        body: `${current.target}의 AI 금지를 풀어야 합니다`,
        severity: "warning",
      });
      return;
    } else {
      await aiPolicyApi.remove(host, current.id);
      host.toast({ title: "AI 금지를 풀었습니다", body: input.target, severity: "success" });
    }
    notifyAiPolicyChanged();
  } catch (err) {
    host.toast({
      title: "바꾸지 못했습니다",
      body: err instanceof Error ? err.message : String(err),
      severity: "error",
    });
  }
}

export function AiBlockedIcon({ className }: { className?: string }) {
  return (
    <ShieldOffIcon
      className={className ?? "size-3.5 text-muted-foreground"}
      aria-label="AI 금지"
      data-testid="ai-blocked-icon"
    />
  );
}
