import type { ReactNode } from "react";
import { HttpBanner } from "../shell/HttpBanner.tsx";

/** 마법사/로그인 공통 배경 (사쿠라 테마) */
export function AuthLayout({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="flex min-h-full flex-col bg-gradient-to-br from-desktop-from via-desktop-via to-desktop-to">
      <HttpBanner />
      <div className="flex flex-1 items-center justify-center overflow-auto p-6">
        <div className={wide ? "w-full max-w-2xl" : "w-full max-w-md"}>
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
