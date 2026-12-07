import { RESOURCE_KINDS, type ResourceKind, type ResourceRef } from "@desk/module-sdk";
import type {
  ModuleResources,
  RemovedResource,
  ResourceInfo,
  ResourceProviderDef,
} from "@desk/module-sdk/server";
import type { Logger } from "../logger.ts";

// 모듈 사이 항목 참조 (모듈 SDK v7, ADR 044). 링크 검증과 AI 액션 입력이 이것으로 다른 모듈 항목을 확인/읽는다.

const MAX_ID = 4096;

export function validRef(ref: ResourceRef): boolean {
  return (
    RESOURCE_KINDS.includes(ref.kind) &&
    typeof ref.id === "string" &&
    ref.id !== "" &&
    ref.id.length <= MAX_ID &&
    !ref.id.includes("\0")
  );
}

/** 제공자가 돌려준 값이 요청한 항목과 맞는지 확인한다 (다른 항목을 돌려주는 실수를 막는다) */
function sameRef(info: ResourceInfo, ref: ResourceRef): boolean {
  return info.ref.kind === ref.kind && info.ref.id === ref.id;
}

export function createResourceService(deps: {
  providers: () => ReadonlyMap<ResourceKind, ResourceProviderDef>;
  onRemoved: (items: RemovedResource[]) => Promise<void>;
  logger: Logger;
}): ModuleResources {
  const provider = (ref: ResourceRef) => {
    if (!validRef(ref)) return null;
    return deps.providers().get(ref.kind) ?? null;
  };
  return {
    describe: async (ref) => {
      const p = provider(ref);
      if (p === null) return null;
      try {
        const info = await p.describe(ref.id);
        return info !== null && sameRef(info, ref) ? info : null;
      } catch (err) {
        // 식별자 형식 오류 등은 "없음"으로 본다
        deps.logger.debug({ err, kind: ref.kind }, "resource describe failed");
        return null;
      }
    },
    read: async (ref, opts = {}) => {
      const p = provider(ref);
      if (p?.read === undefined) return null;
      const c = await p.read(ref.id, opts);
      return c !== null && sameRef(c, ref) ? c : null;
    },
    removed: async (items) => {
      if (items.length === 0) return;
      try {
        await deps.onRemoved(items);
      } catch (err) {
        deps.logger.warn({ err }, "resource removal hook failed");
      }
    },
  };
}
