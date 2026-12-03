import { ApiRequestError } from "@desk/module-sdk/web";

export function errorMessage(err: unknown): string {
  if (err instanceof ApiRequestError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

export function relativeTime(iso: string | null): string {
  if (iso === null) return "아직 안 함";
  const sec = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (sec < 60) return "방금";
  if (sec < 3600) return `${Math.floor(sec / 60)}분 전`;
  if (sec < 86_400) return `${Math.floor(sec / 3600)}시간 전`;
  return new Date(iso).toLocaleDateString("ko-KR");
}
