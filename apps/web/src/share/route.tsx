import { useSearch } from "@tanstack/react-router";
import { ShareRoute } from "./SharePage.tsx";

/** `/share` 경로 컴포넌트 (router.tsx에서 lazyRouteComponent로 로드) */
export function ShareScreen() {
  const search = useSearch({ from: "/share" });
  return <ShareRoute search={search} />;
}
