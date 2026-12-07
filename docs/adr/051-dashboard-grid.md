# 051. 대시보드 그리드: react-grid-layout 2.4.0, 기기별 배치

- 상태: 채택
- 날짜: 2026-12-07
- 관련: SPEC 7.15, 7.21, TASK T12.15~T12.20, R24, ADR 009(창 관리자), ADR 049

## 배경 (R24)

바탕화면 위젯 영역은 드래그로 이동, 모서리 드래그로 리사이즈, 추가/제거, 기본 배치 초기화가 필요하다. 13단계 모바일 셸의 "홈" 탭도 같은 배치를 쓴다. 터치 지원과 유지보수 상태로 고른다.

## 후보

| 후보                      | 버전 (확인일 2026-12-07) | 라이선스 | 터치                   | React 통합                             | 비고                                                                                                   |
| ------------------------- | ------------------------ | -------- | ---------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **react-grid-layout**     | 2.4.0 (2026-12-01)       | MIT      | 지원 (react-draggable) | React 컴포넌트, TS 재작성(v2)          | 의존성 4개(clsx, fast-equals, react-draggable, react-resizable). 레이아웃이 `{i,x,y,w,h,min/max}` 배열 |
| gridstack                 | 14.1.1 (2026-11-17)      | MIT      | 지원                   | DOM 라이브러리, React는 직접 감싸야 함 | 의존성 없음, 2.2MB. React 상태와 DOM 소유권이 갈린다                                                   |
| @dnd-kit/core (이미 사용) | 6.3.1 (2024-12)          | MIT      | 지원                   | 훅                                     | 리사이즈/그리드 압축이 없어 직접 만들어야 한다. 마지막 릴리스가 오래됨                                 |

## 결정

- **react-grid-layout 2.4.0**을 `apps/web`에만 정확히 고정해 쓴다. v2 API(`ReactGridLayout`, `useContainerWidth`, `verticalCompactor`, `dragConfig`/`resizeConfig`). CSS(`react-grid-layout/css/styles.css`, `react-resizable/css/styles.css`)는 번들에 넣는다(CSP `style-src 'self' 'unsafe-inline'`과 맞다).
- 그리드: 12열, 행 높이 셸이 정함(76px), 위젯 최소/최대 칸은 매니페스트(ADR 049). 편집 모드에서만 끌기/리사이즈를 켜고 손잡이(`.widget-drag`)로만 끈다(위젯 안의 버튼/링크를 누를 수 있게).
- **배치 저장**: 코어 설정 모듈 `dashboard`(범위 `device`): `{ enabled, hideContent, layout: [{ i, widget, x, y, w, h }] | null }`. `null`이면 처음 보는 기기라 화면 폭에 맞는 기본 배치(넓은 화면 3열, 좁은 화면 2열/1열 배치)를 쓴다. 바뀌면 디바운스해 저장한다.
- **로딩과 갱신**: 위젯 컴포넌트는 `React.lazy` + 위젯별 에러 바운더리. `IntersectionObserver`와 `document.visibilityState`로 보이는 위젯만 `visible=true`가 되고, 위젯은 TanStack Query `refetchInterval`을 `visible`일 때만 켠다. 실시간 값(에이전트 상태, 자동화 실행)은 기존 SSE(`host.events`)로 받아 쿼리를 무효화한다.
- **위치**: 데스크톱 셸에서 창 뒤(바탕화면 층). 창을 최대화하면 가려진다. "내용 가리기"를 켜면 메일 제목/일정 이름 같은 내용 대신 개수만 보인다.

## 결과

- 장점: 리사이즈/압축/충돌 처리를 직접 만들지 않는다. 레이아웃이 순수 JSON이라 기기별 설정에 그대로 저장된다.
- 단점: 의존성 4개가 웹 번들에 늘어난다(대시보드 청크로 분리해 첫 화면에서 지연 로드).
- 다시 검토할 조건: 모바일 셸(13단계)에서 터치 드래그가 스크롤과 충돌하면 모바일은 편집을 목록 순서 바꾸기로 대신한다.
