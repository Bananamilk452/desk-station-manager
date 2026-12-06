import { z } from "zod";

// 검색 문서 (SPEC 7.7, T5.2). 원본은 각 모듈의 데이터이고 이것은 파생 인덱스에 넣는 형태다.

export const INDEX_SOURCES = ["file", "note", "mail", "event", "contact", "task"] as const;
export type IndexSource = (typeof INDEX_SOURCES)[number];
export const indexSourceSchema = z.enum(INDEX_SOURCES);

/** 문서 본문 최대 길이 (그 이상은 청크 인덱스에만 들어간다) */
export const MAX_BODY_CHARS = 1_000_000;

export const indexDocSchema = z.object({
  /** `${source}:${externalId}` */
  id: z.string().min(3).max(4096),
  source: indexSourceSchema,
  /** 앱 내 딥링크 (`/app/<appId>?...`) */
  uri: z
    .string()
    .max(4096)
    .regex(/^\/app\/[a-z][a-z0-9-]{1,31}(\?.*)?$/, "앱 딥링크(/app/<id>?...)여야 합니다"),
  title: z.string().max(1000),
  body: z.string().max(MAX_BODY_CHARS),
  /** ISO 8601 */
  updatedAt: z.iso.datetime({ offset: true }),
  meta: z.record(z.string(), z.unknown()),
});
export type IndexDoc = z.infer<typeof indexDocSchema>;

export function docId(source: IndexSource, externalId: string): string {
  return `${source}:${externalId}`;
}

/** `file:/a/b.txt` → `{ source: "file", externalId: "/a/b.txt" }` */
export function parseDocId(id: string): { source: IndexSource; externalId: string } | null {
  const i = id.indexOf(":");
  if (i <= 0) return null;
  const source = indexSourceSchema.safeParse(id.slice(0, i));
  return source.success ? { source: source.data, externalId: id.slice(i + 1) } : null;
}
