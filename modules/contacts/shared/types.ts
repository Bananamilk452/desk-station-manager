import { z } from "zod";

// 연락처 형식 (서버 ↔ 웹, SPEC 7.5). 원본은 Radicale의 vCard이고 이 형식은 그것을 정규화한 것이다.

const typed = z.object({ value: z.string().max(500), type: z.string().max(40).default("") });

export const contactInputSchema = z.object({
  fn: z.string().trim().max(300).default(""),
  n: z
    .object({
      family: z.string().max(200).default(""),
      given: z.string().max(200).default(""),
      additional: z.string().max(200).default(""),
      prefix: z.string().max(100).default(""),
      suffix: z.string().max(100).default(""),
    })
    .default({ family: "", given: "", additional: "", prefix: "", suffix: "" }),
  nickname: z.string().max(200).default(""),
  org: z.string().max(300).default(""),
  title: z.string().max(300).default(""),
  emails: z.array(typed).max(20).default([]),
  phones: z.array(typed).max(20).default([]),
  addresses: z
    .array(
      z.object({
        type: z.string().max(40).default(""),
        street: z.string().max(500).default(""),
        locality: z.string().max(200).default(""),
        region: z.string().max(200).default(""),
        postalCode: z.string().max(40).default(""),
        country: z.string().max(200).default(""),
      }),
    )
    .max(10)
    .default([]),
  /** `YYYY-MM-DD` 또는 연도 없는 `--MM-DD` */
  birthday: z
    .string()
    .regex(/^(\d{4}|--)-?\d{2}-?\d{2}$/, "생일 형식: YYYY-MM-DD")
    .nullable()
    .default(null),
  note: z.string().max(10_000).default(""),
  urls: z.array(z.string().max(1000)).max(10).default([]),
});
export type ContactInput = z.infer<typeof contactInputSchema>;

export const contactSchema = contactInputSchema.extend({
  uid: z.string(),
  /** 전화번호 E.164 (정규화 실패면 null), phones와 같은 순서 */
  phonesE164: z.array(z.string().nullable()),
  updatedAt: z.string(),
});
export type Contact = z.infer<typeof contactSchema>;

export const IMPORT_FORMATS = ["vcf", "csv", "google", "carddav"] as const;

export const importPreviewItemSchema = z.object({
  index: z.number(),
  contact: contactInputSchema,
  /** 기존 연락처 중 비슷한 것 */
  matches: z.array(
    z.object({
      uid: z.string(),
      name: z.string(),
      reasons: z.array(z.enum(["phone", "email", "name"])),
    }),
  ),
  /** 제안: 같은 내용이면 skip, 전화/이메일이 같으면 merge, 아니면 create */
  suggested: z.enum(["create", "merge", "skip"]),
  /** merge일 때 합친 결과 미리보기 */
  merged: contactInputSchema.nullable(),
});
export type ImportPreviewItem = z.infer<typeof importPreviewItemSchema>;

export const importPreviewSchema = z.object({
  items: z.array(importPreviewItemSchema),
  /** 파일 안에서 서로 합친 중복 수 */
  collapsed: z.number(),
  warnings: z.array(z.string()),
});

export const importCommitSchema = z.object({
  items: z
    .array(
      z.object({
        action: z.enum(["create", "merge", "skip"]),
        contact: contactInputSchema,
        mergeUid: z.string().max(600).nullable().default(null),
      }),
    )
    .max(5000),
});

export const lookupItemSchema = z.object({
  uid: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  org: z.string(),
});
export type LookupItem = z.infer<typeof lookupItemSchema>;

export const duplicateGroupSchema = z.object({
  uids: z.array(z.string()),
  names: z.array(z.string()),
  reasons: z.array(z.enum(["phone", "email", "name"])),
  merged: contactInputSchema,
});
