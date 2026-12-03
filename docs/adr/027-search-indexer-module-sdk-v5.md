# 027. 검색 인덱서, 커넥터, Meilisearch 키 관리, 모듈 SDK v5

- 상태: 채택
- 날짜: 2026-12-03
- 관련: SPEC 5.2, 5.4, 7.7, 8, TASK T5.1, T5.2, T5.6~T5.8, T5.10, T5.11, T5.15, ADR 002, 006, 023, 026

## 배경

SPEC 7.7: 인덱서(워커)가 소스별 커넥터(files, notes, mail, calendar, contacts)의 변경 이벤트를 받아 문서를 만들고, 멱등 처리와 전체 재인덱싱 명령을 제공한다.
Meilisearch는 파생 인덱스이고, 마스터 키는 최초 기동 때 만들어 다른 시크릿처럼 보관한다. 브라우저는 Meilisearch에 직접 접근하지 않는다.
모듈 매니페스트(SDK)의 `searchSources`는 1단계부터 `search()` 함수 하나만 있었다.

## 결정

### 1. 구성

- `packages/search`(`@desk/search`): `IndexDoc` zod 스키마(SPEC 7.7 형식), `SearchEngine` 인터페이스(`index`, `delete`, `search` + `setup`,
  `searchChunks`, `clear`, `health`, `stats`), Meilisearch 엔진(`@desk/search/meili`), 초성 유틸(`@desk/search/chosung`, 웹 공용), 청크 분할,
  검색어 정리, SSE 이벤트 스키마(gateway ↔ 웹 계약).
- Meilisearch 클라이언트는 공식 `meilisearch` npm(0.63.0) 대신 **fetch + zod로 필요한 API만** 쓴다. 쓰는 API가 10개 남짓이고, 모든 응답을 검증하며
  (SPEC 10절 3항), 의존성을 늘리지 않는다.
- gateway 코어 `apps/gateway/src/search/`: 인덱서, 검색 서비스, 키 관리. 라우트 `/api/search/*`.

### 2. 모듈 SDK v5 (매니페스트 계약 변경, ADR 006)

- `SearchSourceDef`에 `connector?: SearchConnectorDef`를 더하고 `search`를 선택으로 바꾼다.
  - `connector.source`: `file | note | mail | event | contact`
  - `connector.scan()`: 모든 externalId를 배치로 (전체 재인덱싱, 정리)
  - `connector.load(ids)`: 문서(`IndexDocInput`)를 만든다. 결과에 없는 ID는 지워진 것으로 본다.
- `ctx.search: ModuleSearch` — `changed(source, ids)`, `removePrefix(source, prefix)`, `resync(source)`. 바로 돌아오고 실제 색인은 작업 큐에서 한다.
- `SearchResult.meta`(미리보기용), 웹 `HostApi.spotlight`(ADR 028). `MODULE_SDK_API_VERSION` 5. v1~v4 모듈은 그대로 동작한다.
- 검색 소스 id는 모듈 사이에서 겹치지 않고, 커넥터 source도 하나의 모듈만 가진다 (로더가 검사).

### 3. 인덱서 (T5.6, 멱등)

- 작업 큐(pg-boss): `search.index`(`changed`/`prefix`/`resync`), `search.reindex`(전체, job ID), `search.reconcile`(매일 04:41, 모든 소스 resync).
- `search_docs`(id = `${source}:${externalId}`, 내용 SHA-256, 청크 수, 문서 시각, 색인 시각): 같은 해시면 엔진에 보내지 않는다.
  엔진에 먼저 쓰고 성공하면 행을 바꾼다. 실패하면 작업이 다시 돌고 같은 상태로 수렴한다. 형식이 틀린 문서(앱 밖 링크 등)는 건너뛴다(지우지 않는다).
- `resync`: scan의 모든 ID를 load + 해시 비교, scan에 없는 기존 문서는 지운다. 재인덱싱(`force`)은 엔진과 `search_docs`를 비우고 다시 만든다
  (인덱스 손상/불일치 복구). 설정 > 검색의 버튼, `POST /api/search/reindex`, `pnpm cli reindex [source] [--no-clear]`.
  진행은 알림 SSE의 `module` 이벤트(`search`/`reindex`)로 보낸다.
- 엔진이 처음 준비되면 인덱스가 비었을 때 전체 색인, 아니면 모든 소스 resync(엔진이 없던 동안 놓친 변경). 준비가 안 되면 10초마다 다시 시도하고
  기동은 막지 않는다.
- 긴 문서(본문 2000자 초과)는 1200자/겹침 200자로 나눠 `chunks` 인덱스에 넣는다(T5.8, RAG용). 문서 인덱스의 본문은 2만 자까지(스니펫용).

### 4. 커넥터 (T5.7)

| 소스             | externalId              | 변경 알림                                                                                       | 본문                                                                            |
| ---------------- | ----------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| file (files)     | 가상 경로 `/문서/a.txt` | 파일 감시자 배치 → `changed`, 폴더 삭제 → `removePrefix`, 폴더 유입 → `resync`                  | 경로 + 텍스트/코드 파일 내용(512KB 이하, NUL 없음). `.md` 내용은 notes가 맡는다 |
| note (notes)     | 가상 경로 `/Notes/a.md` | 감시자 배치의 `.md`, 메모 저장 API, 볼트 위치 변경 → `resync`                                   | 프론트매터 뺀 본문 + 태그, 제목은 프론트매터/첫 제목                            |
| mail             | 메시지 UUID             | `MailStore.onChange` (새 메일, 원문 저장, 이동, 삭제, UIDVALIDITY 재설정), 계정 삭제 → `resync` | 보낸/받는 사람 + 원문을 받아 둔 메일은 본문(text), 아니면 미리보기              |
| event (calendar) | `<calendarId>\|<uid>`   | 일정 저장소가 바뀔 때마다 `resync`(작업 큐가 묶고 해시가 같으면 건너뜀)                         | 장소, 설명, 참석자. 반복 일정은 마스터 하나                                     |
| contact          | vCard UID               | 만들기/고치기/지우기 → `changed`, CardDAV 동기화로 바뀌면 `resync`                              | 별명, 회사/직함, 이메일, 전화(입력/숫자만/E.164), 메모                          |

메일/연락처는 `search()`(DB/메모리 직접 검색)도 남겨, 엔진을 쓸 수 없을 때 대신한다. 인덱서는 IMAP에서 원문을 새로 받지 않는다(서버 부하, 지연).

### 5. 검색 API (T5.15)

- `GET /api/search/stream?q=&sources=&limit=` SSE: 소스마다 병렬로 찾고 도착 순서대로 `results` → `done`(`tookMs`, `via: index|live`, 실패 시 `error`),
  마지막에 `end`. 소스 하나가 5초를 넘기면 그 소스만 오류로 끝낸다. 연결이 끊기면(클라이언트 AbortController) 진행 중인 엔진 요청도 취소한다.
- `GET /api/search`(같은 결과를 JSON으로, 에이전트/테스트용), `/sources`, `/status`, `POST /reindex`(감사 로그 `search.reindex`).
- 검색어는 500자 이하, 소스 목록은 `[a-z0-9,-]`만. Meilisearch 필터 문자열은 이스케이프한다. 모듈 직접 검색이 앱 밖 링크를 돌려주면 버린다.

### 6. Meilisearch 서비스와 키 (T5.1)

- compose `meilisearch`(`getmeili/meilisearch:v1.59.0`, internal 전용, `meili-data` 볼륨, 백업 대상 아님).
- 마스터 키는 gateway가 최초 기동 때 32바이트 난수로 만들어 `secrets`(`search.meili_master_key`, 마스터 키로 암호화)에 저장한다. Meilisearch는 시작할 때
  평문 키가 필요하므로 **두 컨테이너만 마운트하는 `search-key` 볼륨의 파일(0600)** 로 넘긴다. meilisearch 컨테이너는 파일이 생길 때까지 기다렸다가
  `MEILI_MASTER_KEY=$(cat …)`로 시작한다(`MEILI_ENV=production`). 직접 운영하는 Meilisearch에 붙을 때는 `MEILI_MASTER_KEY`로 키를 준다.
  키 값은 로그 가림 목록에 등록한다(T1.5).
- 상태(T5.11): `/api/health`의 `checks.search`(설정했을 때만), `/api/modules/health`의 `search`(monitor 7단계가 읽는다), 설정 > 검색.

## 검토한 대안

- **공식 `meilisearch` JS 클라이언트**: 기능은 충분하지만 응답 검증을 따로 해야 하고 쓰지 않는 API가 대부분이다.
- **모듈이 문서를 직접 `ctx.search.index(doc)`로 넣기**: 변경 경로마다 문서를 만들어야 하고(특히 파일 감시자), 큰 본문이 작업 큐에 실린다.
  ID만 알리고 인덱서가 `load`로 만드는 쪽이 멱등 처리와 재인덱싱을 한곳에 모은다.
- **Meilisearch 키를 compose `.env`로 받기**: SPEC 7.7("최초 기동 시 자동 생성")과 맞지 않는다. 대신 선택 값(`MEILI_MASTER_KEY`)으로 남겼다.
- **gateway가 Meilisearch 프로세스를 직접 띄우기**: 이미지가 커지고 SPEC 8절의 서비스 분리와 맞지 않는다.

## 결과

- 테스트: `apps/gateway/src/search/search.integration.test.ts`(가짜 엔진 + Postgres: 멱등/삭제/접두사/정리/재인덱싱/SSE 순서/폴백/인증/입력 검증/health),
  `key.test.ts`(키 생성/재사용/파일 0600/로그 가림), 커넥터 테스트(files/notes/contacts, mail은 GreenMail 통합 테스트), E2E `phase5.spec.ts`.
- 계정이 지워지면 메일 문서는 다음 동기화(계정 디렉터리 정리) 또는 매일 정리 작업에서 빠진다.
- 파일 감시를 끄면(설정) 파일 변경은 매일 정리 작업이나 재인덱싱 때 반영된다.
