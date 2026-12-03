# 015. notes: CodeMirror 6, unified/remark 렌더링, 위키링크, 저장 충돌 감지

- 상태: 채택
- 날짜: 2026-12-03
- 관련: SPEC 7.2, TASK T2.24~T2.33

## 배경

notes는 파일 볼륨의 `.md`를 그대로 쓰는 옵시디언 호환 메모다. SMB로 같은 파일을 다른 편집기에서 열 수 있으므로 저장 충돌과 외부 수정 감지가 필요하다.

## 조사 결과 (2026-12-03, npm)

| 패키지                                                                                                           | 버전                     | 용도                                                  |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------ | ----------------------------------------------------- |
| `@codemirror/*` (state 6.7, view 6.44, lang-markdown 6.5, language-data 6.5, lang-yaml 6.1 …)                    | 2026 릴리스              | 에디터. 언어 팩은 필요할 때만 로드                    |
| `unified` 11, `remark-parse` 11, `remark-gfm` 4, `remark-frontmatter` 5, `remark-rehype` 11, `rehype-sanitize` 6 | unified 생태계 안정 버전 | 미리보기                                              |
| `yaml`                                                                                                           | 2.9.1                    | 프론트매터 파싱 (`maxAliasCount`로 별칭 폭탄 방지)    |
| `d3-force`                                                                                                       | 3.0.1                    | 그래프 뷰                                             |
| `remark-wiki-link` 등                                                                                            | -                        | 미채택: 구버전 micromark 기반이거나 유지보수가 드물다 |

## 결정

1. 공용 패키지 `packages/markdown`(`@desk/markdown`)에 둔다. files 퀵룩과 notes가 함께 쓴다.
   - `./parse`(React 없음, 서버 공용): 프론트매터, 위키링크/태그 추출, 위키링크 해석(옵시디언 규칙: 정확한 경로 → 확장자 보완 → 같은 이름 중 가까운 파일), 제목.
   - `./render`: unified → hast → **rehype-sanitize** → React 요소. `dangerouslySetInnerHTML`을 쓰지 않고, 원문 HTML은 렌더링하지 않는다. 위키링크는 자체 remark 플러그인(30줄)이 `wikilink:` 링크/이미지 노드로 바꾼다. 원격 이미지는 불러오지 않는다(CSP와 추적 방지).
   - `./codemirror`: 마크다운 에디터(위키링크 자동 완성, 이미지 붙여넣기, Ctrl+S, 프론트매터는 YAML로 강조), 읽기 전용 코드 보기.
2. 볼트는 설정 `vaultPath`(기본 `/Notes`), 붙여넣은 이미지는 `attachmentsFolder`(기본 `attachments`)에 `Pasted image YYYYMMDDHHmmss.png`로 저장한다(옵시디언과 같은 이름 규칙).
3. 경로: 상대 경로는 볼트 기준, `/`로 시작하면 파일 볼륨 절대 경로(파일 관리자에서 볼트 밖 `.md`를 열 때). 둘 다 files의 `resolveSafePath`를 거친다.
4. **저장**: 입력이 800ms 멈추면 저장한다. 요청에 마지막으로 읽은 내용의 해시(etag, SHA-256 앞 20자)를 보내고, 서버는 디스크 내용의 해시와 다르면 409를 돌려준다. 쓰기는 `.desk/tmp`에 쓴 뒤 rename으로 바꿔 끼운다.
5. **외부 수정 감지**: files의 chokidar 변경 이벤트(SSE)로 열린 메모가 바뀐 것을 안다. 편집 중이 아니면 다시 읽고 토스트로 알리고, 편집 중이면 충돌 배너(바뀐 내용 불러오기 / 내 내용으로 덮어쓰기)를 띄운다.
6. 백링크/태그/그래프는 서버 색인(`GET /index`: 제목, 태그, 링크 대상, 파일 목록)을 받아 브라우저에서 계산한다. 색인은 파일 mtime/크기로 캐시한다. 노트 1만 개, 파일 5만 개에서 자른다.

## 결과

- 마크다운 정화와 링크 해석은 `render.test.ts`, `parse.test.ts`, 저장/충돌 흐름은 `useNote.test.ts`, 볼트 API는 `notes.test.ts`가 검증한다.
- 3-way 병합은 하지 않는다. 충돌 시 한쪽을 고른다 (덮어쓴 쪽은 SMB 클라이언트나 휴지통에 남지 않는다).
- 4단계 이후 검색(5단계)에서 같은 `parse` 모듈로 노트 커넥터를 만든다.
