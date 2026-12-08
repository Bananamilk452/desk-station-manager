import { createContext, useContext } from "react";

// 좁은 화면 (모바일) 여부. 앱 바깥 요소에서 정해 하위 패널(알림/파일/문자)이 같이 쓴다.
export const KdcNarrowContext = createContext(false);

export function useKdcNarrow(): boolean {
  return useContext(KdcNarrowContext);
}
