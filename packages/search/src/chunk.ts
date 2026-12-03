// 긴 문서 청크 분할 (T5.8). RAG 컨텍스트용 `chunks` 인덱스에 넣는다 (벡터 아님).

export interface ChunkOptions {
  /** 청크 목표 길이 (글자) */
  size?: number;
  /** 앞 청크와 겹치는 길이 */
  overlap?: number;
  /** 문서당 최대 청크 수 */
  max?: number;
}

export const CHUNK_DEFAULTS = { size: 1200, overlap: 200, max: 400 } as const;

/** 이 길이 이하의 본문은 청크로 나누지 않는다 (문서 인덱스로 충분) */
export const CHUNK_THRESHOLD = 2000;

/** 끊을 위치를 찾는다: 문단 > 줄 > 문장 끝 > 공백 순서로, 목표 길이의 절반 뒤에서 */
function cutAt(text: string, start: number, size: number): number {
  const end = Math.min(text.length, start + size);
  if (end >= text.length) return text.length;
  const min = start + Math.floor(size / 2);
  for (const sep of ["\n\n", "\n", ". ", "。", "? ", "! ", "다. ", " "]) {
    const i = text.lastIndexOf(sep, end);
    if (i >= min) return i + sep.length;
  }
  return end;
}

export function splitChunks(text: string, opts: ChunkOptions = {}): string[] {
  const size = Math.max(200, opts.size ?? CHUNK_DEFAULTS.size);
  const overlap = Math.min(Math.max(0, opts.overlap ?? CHUNK_DEFAULTS.overlap), size / 2);
  const max = opts.max ?? CHUNK_DEFAULTS.max;
  const clean = text.replace(/\r\n?/g, "\n").trim();
  if (clean === "") return [];
  if (clean.length <= size) return [clean];
  const out: string[] = [];
  let start = 0;
  while (start < clean.length && out.length < max) {
    const end = cutAt(clean, start, size);
    const piece = clean.slice(start, end).trim();
    if (piece !== "") out.push(piece);
    if (end >= clean.length) break;
    // 겹침 시작점도 공백 경계에 맞춘다
    let next = Math.max(start + 1, end - overlap);
    const space = clean.indexOf(" ", next);
    if (space >= 0 && space < end) next = space + 1;
    start = next;
  }
  return out;
}
