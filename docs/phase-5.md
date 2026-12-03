# 5단계 정리: search + 스포트라이트

완료 기준(TASK): 한국어 검색 품질 확인 ADR, `@`, `=`, 통합 결과 스트리밍이 동작한다.

- 한국어 검색 품질: [ADR 026](adr/026-meilisearch-korean-quality.md) (R10, T5.12)
- 인덱서/커넥터/SDK v5/키 관리: [ADR 027](adr/027-search-indexer-module-sdk-v5.md)
- 스포트라이트/자연어 일정(R11): [ADR 028](adr/028-spotlight.md)

## 확인 방법

| 기준                                                                                                     | 자동 검증                                                                                  | 화면 (`docs/screenshots/phase-5/`) |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------- |
| `Ctrl+K`/작업표시줄 버튼으로 열기, 빈 입력에 앱/최근/접두사 안내                                         | `e2e/phase5.spec.ts` 2번                                                                   | `01`                               |
| 한국어 통합 검색: 메모/파일 색인 → SSE 소스별 `results`/`done`/`end` → 하이라이트, 미리보기, 앱에서 열기 | E2E 3번, `search.integration.test.ts`(SSE 순서, 폴백), `meili.integration.test.ts`         | `02`                               |
| 짧은 검색어(합성어 뒷부분 `찌개`), 초성(`ㄱㅊㅉㄱ`, `ㅈㄱ ㅎㅇㄹ`, 즉시 층 `ㅅㅈ`)                       | E2E 4번, `meili.integration.test.ts`, `spotlight.test.ts`                                  | `03`                               |
| `=` 계산 (mathjs, 위험 함수 차단)                                                                        | E2E 5번, `spotlight.test.ts`                                                               | `04`                               |
| `@` 연락처 (이름, 숫자만 친 전화번호)                                                                    | E2E 6번                                                                                    | `05`                               |
| 자연어 일정 "내일 오후 3시 치과 예약" → 기본 캘린더에 15:00 일정                                         | E2E 7번 (캘린더 API로 확인), `nl-event.test.ts`                                            | `06`                               |
| `>` 액션 실행, `!` 터미널은 항상 확인 창, `?` 에이전트 안내                                              | E2E 8번                                                                                    | `07`                               |
| 설정 > 검색: 엔진 상태, 소스별 문서 수, 전체 재인덱싱 진행(job ID + SSE)                                 | E2E 9번, `search.integration.test.ts`                                                      | `08`                               |
| `/api/health`의 `checks.search`, `/api/modules/health`의 `search` (T5.11)                                | E2E 1번, `search.integration.test.ts`                                                      | -                                  |
| 🔒 Meilisearch 키 생성/암호화 저장/파일 0600/로그 가림, 필터 주입, 입력 검증, 인증                       | `key.test.ts`, `search.test.ts`, `meili.integration.test.ts`, `search.integration.test.ts` | -                                  |
| 커넥터 (files/notes/mail/calendar/contacts) 와 변경 알림                                                 | `modules/*/server/search.test.ts`, `mail.integration.test.ts` (T5.7)                       | -                                  |

통합 테스트는 Meilisearch와 Postgres가 있을 때 돈다 (CI는 둘 다 띄운다):

```sh
docker run -d -p 7700:7700 -e MEILI_MASTER_KEY=test-master-key-0123456789 getmeili/meilisearch:v1.59.0
TEST_MEILI_URL=http://localhost:7700 TEST_MEILI_KEY=test-master-key-0123456789 \
TEST_DATABASE_URL=postgres://desk:desk@localhost:5432/desk pnpm test
```

E2E는 새로 설치된 스택에서 1 → 2 → 3 → 4 → 5단계 순서로 돌린다 (compose에 meilisearch가 들어 있다):

```sh
cd infra && DESK_SETUP_TOKEN=e2e-setup-token-0123456789abcdef docker compose -f compose.yaml -f compose.e2e.yaml up -d --wait
cd .. && E2E_SETUP_TOKEN=e2e-setup-token-0123456789abcdef pnpm test:e2e
```

## 구성 요약

- **엔진** (T5.1~T5.5, ADR 026): 공식 Meilisearch v1.59.0 이미지(lindera + ko-dic 한국어 형태소 분석 포함). 인덱스 `docs`(제목 > 본문, 최신성 정렬)와
  `chunks`(긴 본문, RAG용). 짧은 한국어 검색어는 제목 부분 일치, 초성은 `chosung` 필드 부분 일치로 보완. 여러 낱말은 모두 맞아야 한다.
  bigram + tsvector 대비책(T5.5)은 필요 없어서 만들지 않았다.
- **인덱서** (T5.6, ADR 027): 모듈은 `ctx.search.changed/removePrefix/resync`만 부르고, gateway 작업 큐가 커넥터 `load`로 문서를 만들어 해시가 바뀐 것만
  보낸다(`search_docs`). 전체 재인덱싱은 설정 > 검색, `POST /api/search/reindex`, `pnpm cli reindex`. 매일 정리 작업.
- **커넥터** (T5.7): files(경로 + 텍스트 내용), notes(프론트매터 제목/태그), mail(주소 + 받아 둔 원문 본문), calendar(일정 마스터), contacts(이메일/전화 변형).
- **모듈 SDK v5** (T5.10): `SearchSourceDef.connector`, `ctx.search`, `SearchResult.meta`, 웹 `HostApi.spotlight`.
- **Meilisearch 키**: gateway가 만들어 암호화 저장하고, `search-key` 볼륨 파일(0600)로 meilisearch 컨테이너에 넘긴다.
- **스포트라이트** (T5.13~T5.22, ADR 028): 즉시 층(uFuzzy + 초성 + 빈도 가중치), 서버 층(SSE, 160ms 디바운스, AbortController), 접두사 `> = @ ? !`,
  자연어 일정(자체 한국어 파서 + chrono-node en), 오른쪽 미리보기 패널, 단축키 설정(설정 > 일반).

## 새 의존성

| 패키지                 | 버전    | 라이선스   | 이유                                                                         |
| ---------------------- | ------- | ---------- | ---------------------------------------------------------------------------- |
| `getmeili/meilisearch` | v1.59.0 | MIT        | 검색 엔진 (ADR 002/026). 2026-11-30 릴리스, 활발히 유지보수                  |
| `@leeoniya/ufuzzy`     | 1.0.19  | MIT        | 즉시 층 퍼지 매칭 (SPEC 7.8 지정). 의존성 없음, 작은 크기                    |
| `mathjs`               | 15.3.0  | Apache-2.0 | `=` 계산 (SPEC 7.8 지정). 2026-11-23 릴리스, 동적 import로 별도 청크         |
| `chrono-node`          | 2.10.3  | MIT        | 영어/숫자 날짜 표현 (SPEC 7.8 지정). 한국어는 미릴리스라 자체 파서 (ADR 028) |
| `react-hotkeys-hook`   | 5.4.0   | MIT        | 전역 단축키 (files 모듈과 같은 버전)                                         |

Meilisearch JS 클라이언트는 쓰지 않는다(fetch + zod, ADR 027). 모두 정확한 버전으로 고정했다.

## 남은 일 / 다음 단계로 넘긴 것

- `?` 에이전트(T6.28)와 `!` 터미널 실행(T7.7)은 접두사, 확인 창, 앱 연결 지점까지만 만들었다. 해당 모듈이 생기면 `agent`/`terminal` 앱이 `q`/`run` 파라미터를 받는다.
- 메일 본문은 원문을 받아 둔 메일(최근 메일, 연 메일)만 색인한다. 인덱서가 IMAP에서 원문을 일부러 받지는 않는다.
- 합성어 뒷부분은 제목에서만 찾는다(본문 부분 일치 없음). 한글 오타 허용은 없다 (ADR 026).
- 소유자 실제 데이터로 하는 품질 재확인은 ADR 026의 "다시 검토할 조건" 검색어로 한다.
