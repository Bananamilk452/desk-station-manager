# 008. UI: shadcn/ui(Radix) + 사쿠라 기본 테마 + Pretendard

- 상태: 채택
- 날짜: 2026-12-02
- 관련: SPEC 3절(Tailwind + Radix), 7.15, TASK T1.49, T1.50

## 배경

공용 UI 컴포넌트(T1.50)와 다크/라이트 테마(T1.49)가 필요하다. 사용자 요청(2026-12-02): 컴포넌트는 shadcn/ui에서 가져오고 직접 만든 것은 지울 것, 기본 색은 사쿠라(벚꽃) 기반, 글꼴은 Pretendard.

## 조사 결과 (2026-12-02)

- shadcn CLI 4.23.1. 2026-07부터 기본 프리미티브가 Base UI로 바뀌었고 Radix는 `radix-*` 스타일로 선택한다. 모노레포는 앱과 공유 패키지 모두에 `components.json`이 필요하고, Tailwind v4에서는 `tailwind.config`를 비운다.
- CLI가 `aliases.utils`를 해석하지 못하면 `import { cn } from "cn"`을 쓰고 npm의 무관한 `cn` 패키지를 설치하는 문제가 있었다 → `lib/utils.ts`를 먼저 만들고 잘못된 import를 고쳤다.
- Toaster는 `next-themes`를 쓰지만 이 앱은 Next가 아니므로 셸의 테마 값을 prop으로 넘긴다.
- Pretendard 1.3.9 (OFL-1.1). npm 패키지에 유니코드 범위별로 나눈 woff2(dynamic subset) CSS가 있다.

## 결정

- `packages/ui`에 shadcn/ui **radix-nova** 스타일을 설치한다. `@desk/ui/components/<name>`, `@desk/ui/lib/utils`(`cn`)로 가져온다. 추가는 `pnpm dlx shadcn@4.23.1 add <name> -c packages/ui`. 설치된 코드는 그대로 두고(벤더 코드), oxlint의 `no-unsafe-type-assertion`만 이 폴더에서 끈다.
- 의존성: `radix-ui` 1.8.1, `class-variance-authority` 0.7.1, `clsx` 2.1.1, `tailwind-merge` 3.7.3, `lucide-react` 1.86.0, `sonner` 2.0.8, `tw-animate-css` 1.4.0, `shadcn` 4.23.1(CSS 프리셋, dev).
- **사쿠라 테마**: shadcn 토큰을 oklch hue 350 전후로 정의한다. 라이트는 연한 벚꽃잎 배경(`--background: oklch(0.99 0.006 350)`) + 진한 벚꽃 강조(`--primary: oklch(0.66 0.15 355)`), 다크는 밤 벚꽃 배경(`oklch(0.17 0.025 340)`) + 밝은 벚꽃 강조(`oklch(0.8 0.11 355)`). 바탕화면 그라데이션은 셸 전용 토큰 `--desktop-from/via/to`. 토큰은 `packages/ui/src/styles/globals.css` 한 곳에 둔다.
- 다크 모드는 `<html class="dark">`. 선택값(라이트/다크/시스템)은 `localStorage`(깜빡임 방지)와 `shell` 모듈의 device 설정에 함께 저장한다.
- **Pretendard Variable**을 `pretendard` 패키지의 dynamic subset CSS로 번들에 넣는다. CSP `font-src 'self'`를 지키기 위해 CDN을 쓰지 않는다. 브라우저는 화면에 쓰인 글자 범위의 woff2만 받는다.

## 결과

- 직접 만든 범용 컴포넌트는 두지 않는다. 앱 전용 조합 컴포넌트(창 프레임, 알림 센터 등)만 앱에 둔다.
- shadcn 코드를 업데이트할 때는 CLI로 다시 받고 diff를 검토한다.
