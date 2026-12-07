import type { ShareFile } from "@desk/module-sdk/server";
import { AppError, ErrorCode } from "@desk/shared";

// 공유/캡처 요청 본문 읽기 (T13.11, T13.13) 🔒. 본문을 메모리에 올리기 전에 Content-Length로 크기를 막는다.

export const MAX_SHARE_FIELD_CHARS = 200_000;

/** 선언한 본문 크기를 확인한다. 없거나(청크 전송) 넘으면 거부한다 */
export function checkContentLength(header: string | undefined, max: number): void {
  if (header === undefined || !/^\d{1,15}$/.test(header))
    throw new AppError(ErrorCode.BadRequest, "본문 크기(Content-Length)가 필요합니다");
  if (Number(header) > max) throw new AppError(ErrorCode.BadRequest, "본문이 너무 큽니다");
}

export interface ParsedMultipart {
  fields: Record<string, string>;
  files: ShareFile[];
}

/**
 * multipart/form-data → 문자열 필드 + 파일. `fileFields`에 있는 이름의 파일만 받고, 같은 문자열 필드가 여러 번이면
 * 처음 값만 쓴다. 실제 크기가 `maxTotal`을 넘으면 거부한다.
 */
export async function readMultipart(
  req: Request,
  opts: { fileFields: string[]; maxTotal: number; maxFiles: number },
): Promise<ParsedMultipart> {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new AppError(ErrorCode.BadRequest, "multipart 본문을 읽지 못했습니다");
  }
  const fields: Record<string, string> = {};
  const files: ShareFile[] = [];
  let total = 0;
  for (const [key, value] of form.entries()) {
    if (typeof value === "string") {
      if (key in fields) continue;
      if (value.length > MAX_SHARE_FIELD_CHARS)
        throw new AppError(ErrorCode.BadRequest, `'${key.slice(0, 20)}' 값이 너무 깁니다`);
      fields[key] = value;
      continue;
    }
    if (!opts.fileFields.includes(key)) continue;
    // 빈 파일 입력(이름 없음, 0바이트)은 브라우저가 붙여 보내는 자리 표시다
    if (value.size === 0 && value.name === "") continue;
    total += value.size;
    if (total > opts.maxTotal) throw new AppError(ErrorCode.BadRequest, "본문이 너무 큽니다");
    if (files.length >= opts.maxFiles)
      throw new AppError(
        ErrorCode.BadRequest,
        `파일은 한 번에 ${opts.maxFiles}개까지 보낼 수 있습니다`,
      );
    files.push({
      name: value.name,
      type: value.type,
      size: value.size,
      data: new Uint8Array(await value.arrayBuffer()),
    });
  }
  return { fields, files };
}
