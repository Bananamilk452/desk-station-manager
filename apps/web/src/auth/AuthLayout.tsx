import type { ReactNode } from "react";
import { HttpBanner } from "../shell/HttpBanner.tsx";

/** 마법사/로그인 공통 배경 (사쿠라 테마) */
// body는 overflow: hidden이라 이 레이아웃이 화면 높이에 고정되고 안쪽에서 스크롤해야 한다.
// 가운데 정렬은 justify-center 대신 m-auto로 한다 (내용이 화면보다 길면 위쪽이 잘리지 않게).
export function AuthLayout({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="flex h-full flex-col bg-gradient-to-br from-desktop-from via-desktop-via to-desktop-to pt-safe pr-safe pb-safe pl-safe">
      <HttpBanner />
      <div className="flex min-h-0 flex-1 overflow-y-auto overscroll-contain p-6 max-sm:px-4">
        <div className={wide ? "m-auto w-full max-w-2xl" : "m-auto w-full max-w-md"}>
          <div className="mb-6 flex items-center justify-center gap-2 text-foreground">
            <img src="/favicon.svg" alt="" className="size-9" />
            <span className="text-2xl font-semibold tracking-tight">Desk Station</span>
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}
