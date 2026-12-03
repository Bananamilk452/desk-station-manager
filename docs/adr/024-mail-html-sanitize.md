# 024. 메일 본문 렌더링: 서버 DOMPurify 정화 + 원격 이미지 차단/프록시 + sandboxed iframe

- 상태: 채택
- 날짜: 2026-12-03
- 관련: SPEC 1(원칙 1), 6.4, 7.6, 10절 4항, TASK T4.4, T4.5, T4.6, ADR 023

## 배경

HTML 메일은 공격자가 마음대로 쓰는 문서다. 스크립트, 폼, 추적 픽셀(원격 이미지), CSS `url()`, `<base>`, `<meta refresh>` 등으로 세션 탈취,
피싱, 열람 추적을 시도할 수 있다. SPEC은 DOMPurify 정화 + 원격 이미지 기본 차단 + sandboxed iframe 렌더링을 요구하고, 셸 CSP는
`img-src 'self' data: blob:`, `frame-ancestors 'none'`이다.

## 결정

1. **정화는 서버에서 한 번** 한다 (`modules/mail/server/sanitize.ts`). `mailparser`가 준 HTML(없으면 평문을 링크만 살려 HTML로 바꾼 것)을
   **DOMPurify 3.5 + jsdom 29**로 정화한다. 같은 결과를 검색/에이전트(5, 6단계)도 쓸 수 있고, 브라우저 버전에 따라 결과가 달라지지 않는다.
   - 허용: 일반 서식 태그와 표, `style` 속성/요소(메일 레이아웃에 필요). 금지: `script`, `iframe`, `object`, `embed`, `form`/입력 요소, `base`,
     `meta`, `link`, `svg`/`math`, 모든 `on*` 속성, `javascript:`/`data:`(이미지 외) URL.
   - 링크는 `http(s)`/`mailto`/`tel`만 남기고 `target="_blank" rel="noopener noreferrer"`를 붙인다.
2. **원격 이미지 기본 차단**: `img[src|srcset]`, `background` 속성, `style` 속성과 `<style>`의 `url(...)`, `@import`에서 원격 주소를 지운다
   (`data-desk-blocked` 표시, 차단 개수를 응답에 넣어 "원격 이미지 보기" 토글을 띄운다).
   - `cid:` 이미지는 같은 메일의 인라인 첨부를 `data:` URI로 바꿔 넣는다(합계 10MB까지).
   - 사용자가 허용하면 원격 주소를 **gateway 이미지 프록시** `/api/modules/mail/proxy?u=…&s=…`로 바꾼다. `s`는 모듈 비밀 키로 만든 HMAC이라
     정화기가 쓴 주소만 열린다(열린 프록시가 되지 않는다). 프록시는 `http(s)`만, 사설/루프백/링크 로컬 주소 거부(DNS 해석 결과까지 검사,
     리디렉션마다 다시 검사, 최대 3번), 5MB, 10초, `image/*`만, 쿠키/Referer를 보내지 않는다. 브라우저는 원격 서버에 직접 접속하지 않으므로
     열람자의 IP도 드러나지 않는다.
3. **렌더링**: `<iframe sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" srcdoc=…>`. `allow-scripts`를 주지 않으므로
   스크립트는 어떤 경우에도 실행되지 않는다(`allow-same-origin`은 스크립트 없이 높이 계산과 프록시 이미지의 쿠키 전송에만 쓴다).
   srcdoc 문서는 셸 CSP를 물려받으므로, 정화에서 놓친 원격 리소스가 있어도 CSP(`img-src 'self' data: blob:`)가 한 번 더 막는다.
   문서 안에 `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'">`를 넣어
   더 좁힌다.

## 의존성

| 패키지       | 버전   | 이유                                                                                                                            |
| ------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `dompurify`  | 3.5.0  | SPEC 지정. cure53, 2026-11 릴리스, 활발. 훅(`uponSanitizeAttribute` 등)으로 URL 재작성                                          |
| `jsdom`      | 29.1.1 | DOMPurify가 공식 지원하는 서버 DOM. 31.x는 Node 24.15+를 요구해 로컬 개발(24.14)과 맞지 않아 29를 쓴다(2026-04, 보안 수정 반영) |
| `mailparser` | 3.15.1 | Nodemailer 저자, MIME/인코딩/첨부/`cid` 처리, 2026-11 릴리스                                                                    |

## 결과

- 🔒 테스트: `sanitize.test.ts`(XSS 벡터, 이벤트 속성, `javascript:`/`data:` 링크, 폼, `base`/`meta`, SVG, CSS `url()`/`@import`, srcset, `cid:`,
  허용 시 프록시 주소와 서명), `proxy.test.ts`(서명 검증, 사설 IP/IPv6/매핑 주소/DNS 재바인딩, 리디렉션, 크기/형식 제한).
- 정화는 메일을 열 때마다 한다(jsdom 창은 요청마다 새로 만들어 상태가 섞이지 않게 한다). 느려지면 원문 옆에 결과를 캐시한다.
