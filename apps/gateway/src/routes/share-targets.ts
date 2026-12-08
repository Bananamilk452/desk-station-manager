import { SHARE_MAX_FILES } from "@desk/module-sdk";
import { AppError, ErrorCode } from "@desk/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { validate } from "../http/validate.ts";
import { checkContentLength, readMultipart } from "../share-target/multipart.ts";

// PWA 공유 타깃 저장 API (T13.10, T13.11). `/share` 화면이 세션으로 부른다 (Service Worker가 보관한 내용).
// 공개 경로가 아니다: 공유 POST 자체는 Service Worker가 받고, 서버에는 로그인한 화면이 사용자가 고른 뒤에만 보낸다.

const MAX_SHARE_BODY = 210 * 1024 * 1024;
const TEXT_ONLY_BODY = 1024 * 1024;

function parseOptions(raw: string | undefined): unknown {
  if (raw === undefined || raw === "") return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new AppError(ErrorCode.ValidationFailed, "저장 옵션 형식이 올바르지 않습니다");
  }
}

export function shareTargetRoutes(core: Core) {
  return new Hono<AppEnv>()
    .get("/", (c) => c.json({ items: core.shareTargets.list() }))
    .post("/:id", validate("param", z.object({ id: z.string().min(3).max(100) })), async (c) => {
      const { id } = c.req.valid("param");
      const target = core.shareTargets.get(id);
      if (target === null) throw new AppError(ErrorCode.NotFound, "저장 위치를 찾을 수 없습니다");
      const spec = target.def.accepts.files;
      const max =
        spec === undefined
          ? TEXT_ONLY_BODY
          : Math.min(spec.maxBytes * spec.maxCount, MAX_SHARE_BODY) + TEXT_ONLY_BODY;
      checkContentLength(c.req.header("content-length"), max);
      const ct = c.req.header("content-type") ?? "";
      if (!ct.toLowerCase().startsWith("multipart/form-data"))
        throw new AppError(ErrorCode.BadRequest, "multipart/form-data로 보내 주세요");
      const { fields, files } = await readMultipart(c.req.raw, {
        fileFields: ["files"],
        maxTotal: max,
        maxFiles: SHARE_MAX_FILES,
      });
      const res = await core.shareTargets.save(
        id,
        { title: fields["title"], text: fields["text"], url: fields["url"], files },
        parseOptions(fields["options"]),
        { via: "share", req: c.var.req, sessionId: c.var.session?.id ?? null },
      );
      return c.json(res);
    });
}
