/** 앱 내부 링크(`/app/<id>?a=b`)를 창 열기로 바꾼다 */
export function parseAppLink(
  link: string,
): { appId: string; params: Record<string, string> } | null {
  const url = new URL(link, "http://local");
  const m = /^\/app\/([a-z][a-z0-9-]{1,31})\/?$/.exec(url.pathname);
  if (m?.[1] === undefined) return null;
  return { appId: m[1], params: Object.fromEntries(url.searchParams) };
}
