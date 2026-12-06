import { eq, schema, type Database } from "@desk/db";
import type { ResourceRef } from "@desk/module-sdk";
import type { AiPolicyVerdict, AiScope, ModuleResources } from "@desk/module-sdk/server";
import { AppError, ErrorCode } from "@desk/shared";

// AI 금지 폴더 (SPEC 7.17, T10.18, ADR 045). AI 액션, 에이전트 읽기 도구, 검색 RAG 청크, 메모리 자동 저장이
// 모두 이 check() 한 함수로 판단한다. 금지 범위는 하위 폴더에 상속된다.

export type AiPolicyKind = "mail_folder" | "path";

export interface AiPolicyItem {
  id: string;
  kind: AiPolicyKind;
  accountId: string | null;
  target: string;
  createdAt: string;
}

export type AiPolicyInput =
  | { kind: "mail_folder"; accountId: string; target: string }
  | { kind: "path"; target: string };

export const BLOCKED_REASON = "AI 금지 폴더에 있는 항목입니다";

/**
 * 파일 볼륨 가상 경로 정규화: NFC, `\` → `/`, 중복 `/` 제거, 끝 `/` 제거. `.`/`..` 조각은 거부한다
 * (금지 범위를 우회하는 경로를 만들지 못하게, 판단 전에 같은 형태로 맞춘다).
 */
export function normalizePolicyPath(p: string): string | null {
  const s = p.normalize("NFC").replace(/\\/g, "/");
  if (!s.startsWith("/") || s.length > 4096 || s.includes("\0")) return null;
  const parts = s.split("/").filter((x) => x !== "");
  if (parts.some((x) => x === "." || x === "..")) return null;
  return `/${parts.join("/")}`;
}

/** 메일함 경로 정규화 (NFC, 앞뒤 공백 제거) */
export function normalizeMailFolder(p: string): string {
  return p.normalize("NFC").trim();
}

function pathInside(path: string, target: string): boolean {
  if (target === "/") return true;
  return path === target || path.startsWith(`${target}/`);
}

function mailInside(folder: string, target: string, delimiter: string | null): boolean {
  if (folder === target) return true;
  // 구분자를 모르면 흔한 둘(`/`, `.`)을 모두 하위로 본다
  const delims = delimiter === null || delimiter === "" ? ["/", "."] : [delimiter];
  return delims.some((d) => folder.startsWith(`${target}${d}`));
}

/** 범위가 금지 목록 중 하나의 안에 있는가 (순수 함수, 테스트 대상) */
export function scopeBlocked(scope: AiScope, policies: AiPolicyItem[]): boolean {
  if (scope.type === "path") {
    const p = normalizePolicyPath(scope.path);
    // 정규화할 수 없는 경로는 안전하게 금지로 본다
    if (p === null) return true;
    return policies.some((x) => x.kind === "path" && pathInside(p, x.target));
  }
  const folder = normalizeMailFolder(scope.folderPath);
  return policies.some(
    (x) =>
      x.kind === "mail_folder" &&
      x.accountId === scope.accountId &&
      mailInside(folder, x.target, scope.delimiter),
  );
}

function verdict(blocked: boolean): AiPolicyVerdict {
  return blocked ? { allowed: false, reason: BLOCKED_REASON } : { allowed: true };
}

function isRef(t: ResourceRef | AiScope): t is ResourceRef {
  return "kind" in t;
}

export interface AiPolicyService {
  list: () => Promise<AiPolicyItem[]>;
  add: (input: AiPolicyInput) => Promise<AiPolicyItem>;
  remove: (id: string) => Promise<AiPolicyItem | null>;
  /** 항목(참조) 또는 범위가 AI 처리 금지인가. 항목을 찾지 못하면 허용(내용도 없다) */
  check: (target: ResourceRef | AiScope) => Promise<AiPolicyVerdict>;
  /** 검색 문서(`source` + `externalId`) 판단. RAG 청크 거르기에 쓴다 */
  checkDoc: (source: string, externalId: string) => Promise<boolean>;
}

/** 금지 판단 대상인 검색 소스 → 항목 종류. 일정/연락처/할 일은 폴더가 없어 대상이 아니다 */
const SOURCE_KIND: Partial<Record<string, "file" | "note" | "mail">> = {
  file: "file",
  note: "note",
  mail: "mail",
};

export function createAiPolicyService(deps: {
  db: Database;
  resources: () => ModuleResources;
  now?: () => number;
}): AiPolicyService {
  const { db } = deps;
  const now = deps.now ?? Date.now;
  let cache: { at: number; items: AiPolicyItem[] } | null = null;

  const load = async (): Promise<AiPolicyItem[]> => {
    if (cache !== null && now() - cache.at < 30_000) return cache.items;
    const rows = await db.select().from(schema.aiPolicies);
    const items = rows.map(
      (r): AiPolicyItem => ({
        id: r.id,
        kind: r.kind === "mail_folder" ? "mail_folder" : "path",
        accountId: r.accountId,
        target: r.target,
        createdAt: r.createdAt.toISOString(),
      }),
    );
    cache = { at: now(), items };
    return items;
  };

  const service: AiPolicyService = {
    list: async () => {
      cache = null;
      return load();
    },
    add: async (input) => {
      let target: string;
      if (input.kind === "path") {
        const p = normalizePolicyPath(input.target);
        if (p === null) throw new AppError(ErrorCode.ValidationFailed, "경로 형식이 올바르지 않습니다");
        target = p;
      } else {
        target = normalizeMailFolder(input.target);
        if (target === "" || target.length > 1000)
          throw new AppError(ErrorCode.ValidationFailed, "메일함 경로 형식이 올바르지 않습니다");
      }
      const accountId = input.kind === "mail_folder" ? input.accountId : null;
      await db
        .insert(schema.aiPolicies)
        .values({ kind: input.kind, accountId, target })
        .onConflictDoNothing();
      cache = null;
      const row = (await load()).find(
        (x) => x.kind === input.kind && x.accountId === accountId && x.target === target,
      );
      if (row === undefined) throw new Error("ai policy insert failed");
      return row;
    },
    remove: async (id) => {
      const [row] = await db
        .delete(schema.aiPolicies)
        .where(eq(schema.aiPolicies.id, id))
        .returning();
      cache = null;
      if (row === undefined) return null;
      return {
        id: row.id,
        kind: row.kind === "mail_folder" ? "mail_folder" : "path",
        accountId: row.accountId,
        target: row.target,
        createdAt: row.createdAt.toISOString(),
      };
    },
    check: async (target) => {
      const policies = await load();
      if (policies.length === 0) return { allowed: true };
      if (!isRef(target)) return verdict(scopeBlocked(target, policies));
      if (target.kind === "file" || target.kind === "note")
        return verdict(scopeBlocked({ type: "path", path: target.id }, policies));
      const info = await deps.resources().describe(target);
      if (info?.scope === undefined) return { allowed: true };
      return verdict(scopeBlocked(info.scope, policies));
    },
    checkDoc: async (source, externalId) => {
      const kind = SOURCE_KIND[source];
      if (kind === undefined) return true;
      return (await service.check({ kind, id: externalId })).allowed;
    },
  };
  return service;
}
