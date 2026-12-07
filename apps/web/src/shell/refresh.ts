// 당겨서 새로고침 처리기 (T13.5, API v10). 창마다 하나. 등록이 없으면 모바일 셸이 앱을 다시 마운트한다.

const handlers = new Map<string, () => Promise<unknown> | void>();

export function registerRefresh(windowId: string, fn: () => Promise<unknown> | void): () => void {
  handlers.set(windowId, fn);
  return () => {
    if (handlers.get(windowId) === fn) handlers.delete(windowId);
  };
}

export function refreshHandler(windowId: string): (() => Promise<unknown> | void) | undefined {
  return handlers.get(windowId);
}
