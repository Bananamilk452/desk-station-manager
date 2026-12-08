import { mimeAccepted } from "@desk/module-sdk";
import type { SharePayloadSummary } from "@desk/module-sdk/web";
import type { ShareTargetInfo } from "@desk/shared";

// 공유 내용과 저장 위치 맞추기 (T13.10). 서버가 같은 규칙으로 다시 거른다 (share-target/service.ts).

export interface TargetFit {
  target: ShareTargetInfo;
  /** 저장할 수 있는 것이 하나라도 있다 */
  usable: boolean;
  /** 이 위치가 받지 않아 빠지는 것 */
  dropped: string[];
  /** 크기/개수 상한을 넘었다 (저장 불가) */
  problem: string | null;
}

export function fitTarget(target: ShareTargetInfo, p: SharePayloadSummary): TargetFit {
  const a = target.accepts;
  const dropped: string[] = [];
  const hasText = p.text !== null || p.title !== null;
  const textOk = a.text === true;
  const urlOk = a.url === true || a.text === true;
  if (hasText && !textOk) dropped.push("텍스트");
  if (p.url !== null && !urlOk) dropped.push("링크");
  const files = a.files;
  const accepted =
    files === undefined ? [] : p.files.filter((f) => mimeAccepted(files.accept, f.type));
  if (p.files.length > accepted.length) dropped.push(`파일 ${p.files.length - accepted.length}개`);
  let problem: string | null = null;
  if (files !== undefined) {
    if (accepted.length > files.maxCount) problem = `파일은 ${files.maxCount}개까지`;
    const big = accepted.find((f) => f.size > files.maxBytes);
    if (big !== undefined)
      problem = `'${big.name}'이(가) 너무 큽니다 (최대 ${Math.floor(files.maxBytes / 1024 / 1024)}MB)`;
  }
  const usable = (p.text !== null && textOk) || (p.url !== null && urlOk) || accepted.length > 0;
  return { target, usable, dropped, problem };
}

/** 저장 위치 목록: 쓸 수 있는 것 먼저, 같은 순서면 서버 순서 */
export function rankTargets(targets: ShareTargetInfo[], p: SharePayloadSummary): TargetFit[] {
  const fits = targets.map((t) => fitTarget(t, p));
  return [...fits.filter((f) => f.usable), ...fits.filter((f) => !f.usable)];
}

/** 처음 고를 저장 위치: 최근 선택이 쓸 수 있으면 그것, 아니면 쓸 수 있는 첫 위치 */
export function initialTarget(fits: TargetFit[], last: string | null): string | null {
  const ok = fits.filter((f) => f.usable && f.problem === null);
  if (last !== null && ok.some((f) => f.target.id === last)) return last;
  return ok[0]?.target.id ?? null;
}
