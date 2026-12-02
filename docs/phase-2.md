# 2단계 정리: files + notes + Samba

완료 기준(TASK): 웹에서 파일 CRUD/컬럼 뷰/퀵룩이 되고, SMB로 마운트해 같은 파일을 확인한다.

## 확인 방법

| 기준                                                                              | 자동 검증                                                                           | 화면 (`docs/screenshots/phase-2/`) |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------- |
| 파일 CRUD (새 폴더, 이름 바꾸기, 복사/붙여넣기, 드래그 이동, 휴지통/복원, 업로드) | `e2e/phase2.spec.ts` 3번, `modules/files/server/routes.test.ts`                     | `06`~`09`                          |
| 컬럼 뷰 / 목록 / 아이콘(썸네일)                                                   | `e2e/phase2.spec.ts` 2번                                                            | `01`~`03`                          |
| 퀵룩(마크다운, 코드), PDF 뷰어                                                    | `e2e/phase2.spec.ts` 2번                                                            | `04`, `05`                         |
| 메모: 자동 저장, 위키링크, 백링크, 그래프, `.md` 열기 연결                        | `e2e/phase2.spec.ts` 4~5번, `modules/notes/**/*.test.ts`                            | `10`, `11`                         |
| SMB 계정(재인증) → SMB에서 같은 파일 확인, SMB에서 만든 파일이 웹에 실시간 반영   | `e2e/phase2.spec.ts` 6번 (`E2E_SMB=1`, samba 컨테이너의 `smbclient`)                | `12`, `13`                         |
| 경로 탈출 방지 🔒                                                                 | `safe-path.test.ts`, `archive.test.ts`(zip slip), `routes.test.ts`, `notes.test.ts` | -                                  |

E2E는 새로 설치된 스택에서 1단계 → 2단계 순서로 돌린다:

```sh
cd infra && DESK_SETUP_TOKEN=e2e-setup-token-0123456789abcdef docker compose up -d --wait
cd .. && E2E_SETUP_TOKEN=e2e-setup-token-0123456789abcdef E2E_SMB=1 pnpm test:e2e
```

Windows/macOS 호스트처럼 445가 사용 중이면 `SMB_PORT=1445`를 함께 준다.

## 구성 요약

- **모듈 SDK v2** (ADR 012): `ctx.paths`, `ctx.kv`(`module_kv` 테이블), `ctx.jobs`, `ctx.publish`(SSE `module` 이벤트), `ctx.isReauthed`(gateway 내부 헤더, 위조 헤더 제거), `ServerModule.stop`, 매니페스트 `app.opens`, 웹 `host.events`/`host.appForFile`, 창 간 드래그 프로토콜.
- **files 백엔드** (T2.1~T2.12, ADR 013): `resolveSafePath` 하나로 경로 검증, 목록/메타/이름 검색, Range 다운로드(안전한 Content-Type + sandbox CSP), 청크 업로드, 폴더 생성/이름 변경, 인프로세스 작업(복사/이동/휴지통/복원/압축/풀기, SSE 진행률, 취소), 휴지통(`.desk/trash`, 자동 비우기), 이름 충돌(덮어쓰기/건너뛰기/이름 변경), 썸네일(sharp, ffmpeg), ZIP(archiver/yauzl, zip slip 방지), chokidar → `files.index` 작업 큐, 즐겨찾기.
- **files UI** (T2.13~T2.23, ADR 014): 사이드바(즐겨찾기, 지연 로딩 트리, 휴지통, SMB 주소 복사), 브레드크럼 + 주소 입력, 이름 검색, 정렬, 목록/아이콘/컬럼 보기(가상화), 다중 선택(Shift/Ctrl/드래그 박스), Radix 컨텍스트 메뉴, 단축키(F2, Del, Ctrl+C/V/X, Space, Enter, Backspace, 화살표), dnd-kit 이동/복사, OS 파일/폴더 업로드, 창 간 드래그, 퀵룩/내장 뷰어(이미지, PDF, 영상/음악, 마크다운, 코드), 정보 보기, 작업 패널.
- **notes** (T2.24~T2.33, ADR 015): `@desk/markdown` 패키지(프론트매터, 위키링크, 태그, 정화된 렌더링, CodeMirror 6), 볼트 API(etag 충돌 감지, 원자적 쓰기, 첨부 저장, 색인), 폴더 트리, 편집/나란히/미리보기, 위키링크 이동·새 메모, 이미지 붙여넣기, 외부 수정 감지(자동 다시 읽기 또는 충돌 배너), 백링크/나가는 링크, 태그 필터, d3-force 그래프.
- **Samba** (T2.34~T2.37, ADR 016): `services/samba` 이미지, compose `samba` 서비스(`SMB_PORT`), smbpasswd 공유 파일로 SMB 전용 계정(설정 → 네트워크 드라이브, 재인증), UID/GID 1000 정합, `.desk` 숨김, 설치 문서 경고(`docs/install.md`).

## 새 의존성

ADR 013(sharp, archiver, yauzl, chokidar), 014(@tanstack/react-virtual, @dnd-kit/core, react-hotkeys-hook, pdfjs-dist), 015(CodeMirror, unified/remark/rehype-sanitize, yaml, d3-force)에 선택 이유와 버전을 적었다. 모두 정확한 버전으로 고정했다.

## 남은 일 / 다음 단계로 넘긴 것

- `files.index` 작업은 큐에만 쌓인다. 소비자(검색 커넥터)는 5단계(T5.7)에서 붙인다.
- 파일 작업은 gateway 재시작 시 취소된다 (인프로세스 작업, ADR 013).
- CP949로 만든 ZIP(UTF-8 플래그 없음)의 한글 이름은 깨질 수 있다.
- 파일 앱/메모 앱 청크가 크다(pdf.js, CodeMirror 언어 팩). 창을 열 때만 로드하지만 9단계(T9.2)에서 다시 점검한다.
- 개발용 `compose.dev.yaml`의 gateway는 root로 돌기 때문에 samba와 파일 소유자가 다를 수 있다. 운영 이미지는 UID 1000으로 맞다.
