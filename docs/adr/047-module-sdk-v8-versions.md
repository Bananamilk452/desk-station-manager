# 047. 모듈 SDK v8: `ctx.versions`, 버전을 남기는 시점

- 상태: 채택
- 날짜: 2026-12-07
- 관련: SPEC 5.2, 7.18, TASK T11.2~T11.8, ADR 006(매니페스트 안정 계약), ADR 044, ADR 046

## 배경

버전 저장소(ADR 046)는 파일 볼륨 밖에 있어야 하고(경로 검증, SMB, 에이전트 도구로 닿지 않음) monitor/설정/백업(14단계)도 읽으므로 gateway 코어에 둔다. 그런데 파일을 쓰는 곳은 모듈이다.

- notes: 웹 저장(`PUT /note`), 에이전트 `create_note`/`update_note`
- files: 업로드/이름 충돌 덮어쓰기, 이동/이름 변경, docrunner 결과 반영(원본 교체), `create_document` 덮어쓰기, 변경 감지(chokidar)

모듈이 코어 테이블에 직접 쓰는 것은 막혀 있다(ADR 023). 모듈 사이 import(notes → files)로는 코어 서비스 인스턴스를 넘길 수 없다.

## 결정

`MODULE_SDK_API_VERSION`을 8로 올린다. 매니페스트(`ModuleManifest`) 필드는 바꾸지 않는다.

`ModuleContext.versions: ModuleVersions`

```ts
capture(path, { source, phase, bundle? }) → { captured, versionId?, reason? }
moved(from, to)          // gateway를 거친 이동/이름 변경 (폴더면 하위 전체)
changed(events)          // 변경 감지 이벤트 (add/change/unlink/addDir/unlinkDir). 디바운스 후 처리
```

- `path`는 파일 볼륨 가상 경로. 코어가 `resolveSafePath`로 다시 검증하고 내용을 직접 읽는다(모듈이 내용을 넘기지 않는다).
- `source`: `web` | `upload` | `agent` | `automation` | `external`. 코어 자신은 `restore`, `baseline`도 쓴다.
- `phase`: `before`(쓰기 직전 현재 내용) / `after`(쓴 뒤 새 내용). 화면에는 "에이전트가 쓰기 전", "웹 저장" 처럼 출처와 단계로 표시한다.
- 마지막 버전과 내용이 같으면 새 행을 만들지 않는다. 그래서 "쓰기 전" 스냅샷은 보통 바로 앞의 "쓴 뒤" 버전과 겹쳐 사라지고, 버전이 없던 파일이거나 감지를 놓친 외부 변경일 때만 남는다.
- `bundle: true`(노트 웹 저장): 같은 경로의 마지막 버전이 `web/after`이고 묶음 간격(설정, 기본 10분) 안이면 새 행 대신 그 행의 내용을 바꾼다.
- 대상이 아니면(꺼짐, 제외 확장자/폴더, 폴더별 끄기, 크기 초과) `captured: false`와 이유를 돌려준다. 디스크/DB 오류는 던진다.
  - 웹 저장은 오류를 로그만 남기고 저장을 계속한다(버전 저장소 문제로 메모 저장을 막지 않는다).
  - 🔒 에이전트 쓰기(`agent`)는 쓰기 전 스냅샷이 실패하면 쓰지 않는다(SPEC 7.18 "결과 반영 직전 스냅샷").

### 시점별 호출

| 시점                                            | 호출                                                                                      |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 노트 웹 저장                                    | `capture(before, web)` → 쓰기 → `capture(after, web, bundle)`                             |
| 업로드 완료(덮어쓰기 포함)                      | 덮어쓰면 `capture(before, upload)` → 이동 → `capture(after, upload)`                      |
| 복사/이동의 이름 충돌 "덮어쓰기"                | 대상이 파일이면 `capture(before, web)`                                                    |
| 이동/이름 변경                                  | `moved(from, to)` (히스토리가 따라간다)                                                   |
| 에이전트 `update_note`/`create_note`            | `capture(before, agent)`(실패하면 중단) → 쓰기 → `capture(after, agent)`                  |
| docrunner 원본 교체, `create_document` 덮어쓰기 | `capture(before, agent)`(실패하면 중단) → 휴지통 + 반영 → `capture(after, agent)`         |
| 변경 감지(SMB, 터미널 등)                       | `changed(events)` → 경로별 5초 디바운스 후 `capture(after, external)`, 지워지면 삭제 표시 |
| 복원(코어)                                      | `capture(before, restore)` → 쓰기 → `capture(after, restore)`                             |
| 기준 버전(코어 작업)                            | 노트 볼트와 설정한 폴더에서 버전이 없는 파일만 `capture(after, baseline)`                 |

- 자동화(12단계)는 같은 도구를 쓰므로 그때 `AgentToolContext`에 실행 주체를 더해 `automation`을 넘긴다.
- 지워진 경로(감지 `unlink`)의 버전은 `deleted_at`을 표시해 "삭제된 파일의 버전"으로 옮긴다. 같은 경로에 다시 버전이 생기면 표시를 지운다. SMB 이동은 삭제 + 생성으로 보인다(SPEC 7.18).

## 결과

- 장점: 버전 저장소가 파일 볼륨 밖 코어에만 있고, 모듈은 "언제"만 알린다. 내용은 코어가 검증한 경로에서 직접 읽는다.
- 단점: 모듈 SDK 버전이 하나 올라 TASK 12단계의 "모듈 SDK v8"(위젯/자동화)은 v9, 13단계 "v9"(모바일/공유 타깃)는 v10이 된다.
- 테스트용 `createFakeCtx`에 `versions`(기본: 기록만, `captured: false`)를 더했다.
- 변경 감지를 끄면(files 설정 `watch: false`) 외부 변경 버전이 남지 않는다. 설정 화면에 안내한다.
