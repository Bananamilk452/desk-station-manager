# 014. files UI 라이브러리와 창 간 드래그 프로토콜

- 상태: 채택
- 날짜: 2026-12-03
- 관련: SPEC 7.1, 7.15, TASK T2.13~T2.23, ADR 012

## 배경

SPEC 7.1은 목록 가상화(`@tanstack/react-virtual`), 드래그앤드롭(`dnd-kit`), 컨텍스트 메뉴(Radix), 트리(`react-complex-tree` 등 택1), 단축키(`react-hotkeys-hook`), PDF(`pdfjs-dist`)를 제안한다. 창 간 드래그(파일 → 메모, 이후 메일 첨부)는 셸 공통 규약이 필요하다.

## 조사 결과 (2026-12-03, npm)

| 패키지                    | 버전             | 비고                                                                                           |
| ------------------------- | ---------------- | ---------------------------------------------------------------------------------------------- |
| `@tanstack/react-virtual` | 3.14.31          | 2026-11 릴리스. 목록/아이콘 보기 행 가상화                                                     |
| `@dnd-kit/core`           | 6.3.1            | 마지막 릴리스 2024-12지만 사실상 표준이고 안정적. 후속 `@dnd-kit/react`는 0.x라 보류           |
| `react-hotkeys-hook`      | 5.4.0            | 2026-11. `role=option` 요소를 폼 요소로 보고 무시하므로 `enableOnFormTags: ["option"]`을 준다  |
| `pdfjs-dist`              | 6.5.438          | 2026-11. v6는 `eval`을 쓰지 않아 CSP(`script-src 'self'`)와 맞는다. 워커는 같은 출처 정적 파일 |
| `react-complex-tree`      | 2.6.4            | 검토 후 미채택 (아래)                                                                          |
| Radix Context Menu        | `radix-ui` 1.8.1 | shadcn `context-menu` 컴포넌트로 추가 (ADR 008)                                                |

## 결정

1. 목록/아이콘 보기는 `@tanstack/react-virtual`로 가상화한다. 컬럼 보기는 열마다 폴더 하나라 가상화하지 않는다.
2. 사이드바 폴더 트리는 **직접 만든다**(지연 로딩 + dnd-kit 놓기 대상). `react-complex-tree`는 자체 DnD/키보드 모델과 CSS를 가져와서 dnd-kit 놓기 대상, shadcn 스타일과 겹친다. 필요한 기능(펼치기, 지연 로딩, 현재 경로 강조, 놓기)은 100줄 안쪽이다.
3. 앱 안 드래그는 dnd-kit(PointerSensor, 6px 이상 움직여야 시작). 폴더/트리/브레드크럼/즐겨찾기에 놓으면 이동, Ctrl/Alt/⌘을 누르고 있으면 복사.
4. OS에서 끌어 온 파일은 HTML5 DnD(`dataTransfer`)로 받고, 폴더는 `webkitGetAsEntry`로 재귀 탐색해 구조를 만든 뒤 청크 업로드한다.
5. **창 간 드래그 프로토콜**(`@desk/module-sdk/web`):
   - 받는 쪽: `useDeskDropTarget(ref, { accepts, onDrop })`로 DOM 요소를 등록한다.
   - 보내는 쪽: 자기 창 안의 놓기 대상이 없을 때 `deskDragMove(x, y, payload)`(강조)와 `deskDragEnd(x, y, payload)`(놓기)를 부른다. 대상은 `document.elementsFromPoint`로 찾는다.
   - 페이로드: `{ source: appId, items: [{ kind: "file", path, name, isDir, size?, mime? }] }`. 경로는 파일 볼륨 가상 경로다.
   - 지금 받는 곳: 다른 파일 창(현재 폴더로 이동), 메모 에디터(위키링크/마크다운 링크 삽입). 4단계 메일 작성 창이 첨부로 받는다.
   - HTML5 DnD를 쓰지 않는 이유: dnd-kit(포인터 이벤트)과 같은 요소에서 함께 쓰면 `dragstart`가 포인터 이벤트를 끊는다.
6. 열기 연결은 매니페스트 `app.opens`(ADR 012)로 찾는다. `.md`는 notes, 이미지/영상/음악/PDF는 files의 내장 뷰어 창(`{ view: path }`), 텍스트/코드는 퀵룩, 나머지는 다운로드.
7. 퀵룩은 모달이 아니라 창 안을 덮는 패널이다 (다른 창을 막지 않는다). 텍스트는 앞 1MB만 Range로 읽는다. 마크다운은 `@desk/markdown`(ADR 015), 코드는 CodeMirror 읽기 전용.

## 결과

- 파일 앱 청크(FilesApp ~190KB, pdf.js 440KB, CodeMirror 언어 팩)는 창을 열 때만 로드된다. 메인 번들 크기는 그대로다. 코드 분할 점검은 9단계(T9.2).
- 창 간 드래그는 키보드로 할 수 없다. 대신 복사/붙여넣기(Ctrl+C/V)와 컨텍스트 메뉴로 같은 일을 할 수 있다.
