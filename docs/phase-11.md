# 11단계 정리: 버전 히스토리 + 공유 링크

완료 기준(TASK 11단계): SMB에서 바꾼 파일과 에이전트가 쓰기 전 내용을 복원하고, 노트 diff를 본다. 공유 링크의 만료/횟수 제한/비밀번호/폐기가 동작한다.

- 버전 저장소(R22): [ADR 046](adr/046-version-store.md) — 파일 단위 SHA-256 + zstd(`node:zlib`), 자체 줄 diff
- 모듈 SDK v8(`ctx.versions`), 버전을 남기는 시점: [ADR 047](adr/047-module-sdk-v8-versions.md)
- 공유 링크(Q7: 공유 경로는 인터넷 기본): [ADR 048](adr/048-share-links.md)

## 확인 방법

| 기준                                                                                                                       | 자동 검증                                                                 | 화면 (`docs/screenshots/phase-11/`) |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------- |
| blob 저장: 내용 주소, 중복 제거, 원자적 쓰기, 읽을 때 해시 검증(손상이면 복원 안 함), zstd 왕복                            | `apps/gateway/src/versions/blob-store.test.ts`                            | -                                   |
| 🔒 버전 저장소는 파일 볼륨 밖: 경로 검증/files API/에이전트 도구로 닿지 않음, 파일 볼륨 안이면 시작 거부, gateway만 마운트 | `routes/versions.integration.test.ts`, `compose.test.ts`                  | -                                   |
| 메모 웹 저장(묶음 간격), 업로드 덮어쓰기, 복원도 새 버전                                                                   | `versions.integration.test.ts`, `e2e/phase11.spec.ts` 1                   | `01`                                |
| 🔒 에이전트 `update_note`, docrunner 원본 교체, `create_document` 덮어쓰기 직전 스냅샷. 스냅샷이 실패하면 쓰지 않음        | `versions.integration.test.ts`, `modules/files/server/docs-tools.test.ts` | -                                   |
| SMB 등 외부 변경: 변경 감지 → 경로별 5초 디바운스 → 버전, 노트 볼트/지정 폴더 기준 버전                                    | `versions.integration.test.ts`, E2E 1, 2                                  | `01`                                |
| 대상/제외: 크기 상한, 제외 확장자/폴더 이름, 폴더별 끄기, 메모만 기록                                                      | `versions/policy.test.ts`, `versions.integration.test.ts`                 | `05`                                |
| gateway 이동/이름 변경은 히스토리가 따라감, 지운 파일은 "삭제된 파일의 버전"에서 복원                                      | `versions.integration.test.ts`, E2E 2                                     | `04`                                |
| 파일 정보 보기 "버전" 탭: 날짜별 목록, 미리보기, 다운로드, 복원(etag 검사), 사본으로 복원                                  | `versions.integration.test.ts`, E2E 2                                     | `03`                                |
| 메모 버전 패널: 한 줄로(inline)/나란히(side-by-side) diff, 복원                                                            | `packages/shared/src/diff.test.ts`, E2E 1                                 | `01`, `02`                          |
| 보존 정책(시간/일/주 솎아내기, 전체 용량 상한), 참조 없는 blob GC, 저장소 비우기(🔒 재인증)                                | `versions/retention.test.ts`, `versions.integration.test.ts`              | -                                   |
| monitor 버전 저장소 사용량                                                                                                 | `versions.integration.test.ts`, E2E 4                                     | `11`                                |
| 🔒 공유 링크: 기본 꺼짐, 켜기/생성은 재인증, 토큰 32바이트 해시 저장·1회 표시, 만료 필수(상한), 에이전트/모듈 경로 없음    | `share/tokens.test.ts`, `routes/shares.integration.test.ts`, E2E 3        | `05`, `06`                          |
| 🔒 공개 페이지(셸 없음, `default-src 'none'`), 다운로드는 `attachment`+`nosniff`+`sandbox`, Range, 횟수 원자적으로 셈      | `shares.integration.test.ts`, E2E 3                                       | `07`                                |
| 🔒 만료/횟수 초과/폐기/대상 없음/기능 꺼짐 = 없는 토큰과 같은 404                                                          | `shares.integration.test.ts`, E2E 3                                       | -                                   |
| 🔒 비밀번호: argon2id, 링크 경로 전용 쿠키, 토큰+IP 지수 백오프(링크 전체도), IP당 분당 요청 제한                          | `share/tokens.test.ts`, `shares.integration.test.ts`, E2E 3               | `08`                                |
| 🔒 폴더: 일반 파일만, 링크 범위 밖(심볼릭 링크)/보호 폴더 제외, 매 요청 재검증, ZIP 스트리밍                               | `shares.integration.test.ts`, E2E 3                                       | `09`                                |
| 🔒 공유 경로 전용 허용 대역(기본 인터넷, Q7), 메인 allowlist는 그대로. 넓으면 경고                                         | `shares.integration.test.ts`, E2E 3                                       | `05`                                |
| 링크 목록(접근 기록, 남은 횟수, 즉시 폐기), `share.accessed` 알림, 정리 작업, 감사 로그                                    | `shares.integration.test.ts`, E2E 3                                       | `10`                                |

E2E: `docker compose -f compose.yaml -f compose.e2e.yaml up -d` 후 `pnpm test:e2e`(phase11은 `chromium-late` 프로젝트). 외부(SMB) 변경은 `docker compose exec gateway`의 셸로 파일 볼륨에 직접 써서 만든다(gateway API를 거치지 않는 쓰기). 같은 경로를 다시 쓰면 지난 실행의 히스토리가 이어지므로 실행마다 새 이름을 쓴다.

## 구성 요약

- **버전 저장소** (gateway `src/versions/`, T11.1~T11.12)
  - `blob-store.ts`(내용 주소 blob, zstd), `policy.ts`(대상 판단), `retention.ts`(보존 정책, 순수 함수), `service.ts`(캡처/이동/외부 변경/복원/정리/비우기/기준 버전).
  - 테이블 `file_versions`, `version_blobs`(0008). 볼륨 `versions-data:/data/versions`, 환경변수 `VERSIONS_DIR`(기본 `<DATA_DIR>/versions`).
  - API `/api/versions`(목록, `deleted`, `usage`, `:id/text`, `:id/raw`, `:id/restore`, `folder`, `prune`, `DELETE`=비우기·재인증).
  - 작업: `versions.prune`(매일 03:23 UTC), `versions.baseline`(기동, 설정 변경 때).
  - 코어 설정 모듈 `versions`(설정 앱 "파일 기록·공유" 탭).
- **모듈 SDK v8** (ADR 047): notes 웹 저장/에이전트 도구, files 업로드/덮어쓰기/이동/이름 변경/docrunner 반영/변경 감지가 `ctx.versions`를 부른다.
- **공유 링크** (gateway `src/share/`, T11.13~T11.20)
  - 테이블 `share_links`, `share_access_log`(0008). API `/api/shares`(설정 요약, 목록, 생성·재인증, 접근 기록, 폐기). 공개 `/s/:token`, `/s/:token/download`, `/s/:token/zip`.
  - 코어 설정 모듈 `share`(저장은 재인증), 알림 카테고리 `share.accessed`, 작업 `share.sweep`(매일 03:37 UTC).
- **웹**: 파일 앱(정보 보기 "버전" 탭, 메뉴 "버전 기록"/"공유 링크 만들기"/"버전 기록 끄기", 사이드바 "공유 링크"/"삭제된 파일의 버전"), 메모 버전 패널, 설정 "파일 기록·공유", monitor "버전 저장소" 카드. 개발 서버(Vite)는 `^/s/`를 gateway로 넘긴다.

## 새 의존성

없음. zstd는 Node 24 내장 `node:zlib`, diff는 `@desk/shared`의 기존 LCS 구현(`diffLines`, `sideBySide`를 더 내보냄).

## 남은 일 / 다음 단계로 넘긴 것

- 변경 감지(files 설정 `watch`)를 끄면 외부 변경 버전이 남지 않는다. 설정 화면에 적었다.
- 폴더 병합 덮어쓰기(복사/이동 "덮어쓰기"로 폴더끼리 합칠 때)는 맨 위 파일만 쓰기 전 스냅샷을 남긴다. 안쪽 파일은 변경 감지로 이미 남은 마지막 버전에 기댄다.
- 보존 정책의 시간/일/주 구간은 UTC 기준이다.
- 자동화(12단계)가 같은 에이전트 도구를 쓸 때 출처 `automation`을 넘기도록 `AgentToolContext`를 넓힌다(ADR 047).
- 마지막으로 허용된 다운로드가 끊기면 이어받을 수 없다(ADR 048).
- 버전 저장소 백업은 14단계(T14.x) restic 대상에 `versions-data`를 넣는다.
- 모듈 SDK 버전이 올라 TASK 12단계의 "모듈 SDK v8"은 v9, 13단계 "v9"는 v10으로 바꿔 적었다.
