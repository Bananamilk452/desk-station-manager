import { DEVICE_ID_HEADER } from "@desk/shared";

const KEY = "desk.deviceId";

/** device 범위 설정(T1.38)에 쓰는 브라우저별 ID. 처음 접속할 때 만들어 localStorage에 둔다. */
export function getDeviceId(): string {
  let id = localStorage.getItem(KEY);
  if (id === null || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
    id = crypto.randomUUID().replaceAll("-", "");
    localStorage.setItem(KEY, id);
  }
  return id;
}

export const deviceHeaders = (): Record<string, string> => ({ [DEVICE_ID_HEADER]: getDeviceId() });
