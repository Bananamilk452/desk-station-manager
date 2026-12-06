import { sql } from "drizzle-orm";
import { bigint, index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

// 버전 히스토리 (SPEC 7.18, ADR 046, 047). gateway 코어 테이블이다. 내용은 versions-data 볼륨의 blob이다.

/** 내용 주소 blob. hash = 원본 내용의 SHA-256(hex) */
export const versionBlobs = pgTable("version_blobs", {
  hash: text("hash").primaryKey(),
  /** 원본 크기 */
  size: bigint("size", { mode: "number" }).notNull(),
  /** 압축 후 디스크 크기 */
  storedSize: bigint("stored_size", { mode: "number" }).notNull(),
  /** zstd */
  codec: text("codec").notNull(),
  /** 이 blob을 가리키는 file_versions 행 수 */
  refCount: integer("ref_count").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const fileVersions = pgTable(
  "file_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** 파일 볼륨 가상 경로 (NFC) */
    path: text("path").notNull(),
    blobHash: text("blob_hash")
      .notNull()
      .references(() => versionBlobs.hash),
    size: bigint("size", { mode: "number" }).notNull(),
    /** 저장할 때 파일의 수정 시각 */
    mtime: timestamp("mtime", { withTimezone: true }),
    /** web | upload | agent | automation | external | restore | baseline */
    source: text("source").notNull(),
    /** before(쓰기 직전 내용) | after(쓴 뒤 내용) */
    phase: text("phase").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** 묶음 저장으로 내용이 바뀐 시각 (처음엔 created_at과 같다) */
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** 이 경로의 파일이 지워졌다 ("삭제된 파일의 버전") */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    index("file_versions_path_idx").on(t.path, t.createdAt.desc()),
    index("file_versions_blob_idx").on(t.blobHash),
    index("file_versions_deleted_idx")
      .on(t.deletedAt)
      .where(sql`${t.deletedAt} is not null`),
  ],
);
