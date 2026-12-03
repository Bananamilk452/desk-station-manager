import { mimeOf } from "../shared/kinds.ts";

// 다운로드/미리보기 응답 (T2.3). Range 해석과 안전한 응답 헤더를 한곳에 둔다.

export type RangeResult =
  | { type: "full" }
  | { type: "partial"; start: number; end: number }
  | { type: "unsatisfiable" };

/**
 * `Range: bytes=...` 해석 (RFC 9110 14.2). 범위 하나만 지원한다.
 * 여러 범위, 형식 오류, bytes 이외 단위는 무시하고 전체를 보낸다 (RFC가 허용하는 동작).
 */
export function parseRange(header: string | undefined | null, size: number): RangeResult {
  if (header === undefined || header === null) return { type: "full" };
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (m === null) return { type: "full" };
  const [, a = "", b = ""] = m;
  if (a === "" && b === "") return { type: "full" };
  if (a.length > 15 || b.length > 15) return { type: "full" };
  if (a === "") {
    // 끝에서 n바이트
    const n = Number(b);
    if (n === 0) return { type: "unsatisfiable" };
    if (size === 0) return { type: "unsatisfiable" };
    return { type: "partial", start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(a);
  if (start >= size) return { type: "unsatisfiable" };
  const end = b === "" ? size - 1 : Math.min(Number(b), size - 1);
  if (end < start) return { type: "full" };
  return { type: "partial", start, end };
}

/** 브라우저가 같은 출처에서 바로 보여 줘도 안전한 형식 (스크립트를 실행할 수 없는 것) */
const INLINE_SAFE =
  /^(image\/(png|jpeg|gif|webp|avif|bmp|x-icon)|video\/|audio\/|application\/pdf$|text\/plain$)/;

/**
 * 파일 응답 형식 결정. 🔒 업로드된 HTML/SVG/JS를 같은 출처에서 렌더링하면 XSS가 되므로,
 * 안전 목록 밖의 형식은 inline 요청이어도 text/plain(텍스트) 또는 octet-stream + attachment로 보낸다.
 * 모든 파일 응답에는 sandbox CSP를 붙인다 (직접 열어도 스크립트가 돌지 않는다).
 */
export function contentHeaders(
  name: string,
  opts: { download: boolean; textLike: boolean },
): Record<string, string> {
  const mime = mimeOf(name);
  const inline = !opts.download && INLINE_SAFE.test(mime);
  const textInline = !opts.download && !inline && opts.textLike;
  const type = inline
    ? mime === "text/plain"
      ? "text/plain; charset=utf-8"
      : mime
    : textInline
      ? "text/plain; charset=utf-8"
      : "application/octet-stream";
  return {
    "Content-Type": type,
    "Content-Disposition": contentDisposition(name, inline || textInline ? "inline" : "attachment"),
    "Content-Security-Policy":
      "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
}

/** RFC 6266/5987: ASCII 대체 이름 + UTF-8 filename* */
export function contentDisposition(name: string, kind: "inline" | "attachment"): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export function etagOf(size: number, mtimeMs: number): string {
  return `W/"${size.toString(36)}-${Math.round(mtimeMs).toString(36)}"`;
}
