# 062. 에이전트 파일 편집·이동·삭제 도구

- 상태: 채택
- 날짜: 2026-12-10
- 관련: SPEC 7.10.1, TASK T6.62~T6.64, ADR 029(쓰기 도구 카탈로그), 035(승인), 045(AI 금지 폴더), 047(버전 스냅샷), 013(files 백엔드)

## 배경

files 에이전트 도구는 `list_files`, `read_file`(read)과 문서 도구(ADR 033)뿐이다. 그래서 에이전트는 다음을 하지 못한다.

- 텍스트 파일(.txt, .csv, 코드 등) 고치기. `.md`는 `create_document` 덮어쓰기로 전체를 다시 쓰는 방법밖에 없다.
- 파일·폴더의 이름 바꾸기, 이동, 삭제, 폴더 만들기

사용자가 이 기능을 요청했다 (2026-12-10). 모듈 매니페스트는 바꾸지 않는다. 기존 `AgentToolDef` 필드(`preview`, `risk`)로 충분하다.

## 조사 결과

코드 현황 (2026-12-10 확인):

- `update_note`(notes)는 `read_note`의 etag가 디스크와 같을 때만 쓰고, `find`가 정확히 한 번 나와야 하는 부분 교체(`edits`)를 받는다. 쓰기 직전 버전 스냅샷이 실패하면 쓰지 않는다.
- `resolveSafePath(..., { agentWrite: true })`가 보호 폴더(`/.agent/`, `.desk`)를 막는다. 루트 안 심볼릭 링크로 돌아 들어가는 경우도 실제 경로로 다시 검사한다.
- 웹 삭제(`POST /api/files/delete`)는 `Trash.put`으로 휴지통에 옮긴다. 이동·이름 바꾸기는 `ctx.versions.moved`로 버전 히스토리를 옮긴다.
- gateway는 승인 직전에 `preview`를 다시 만들어 해시를 비교한다(ADR 035). 그사이 디스크가 바뀌면 실행하지 않는다.

## 결정

### 도구

| 도구            | 위험도      | 내용                                                                                                                                     |
| --------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `write_file`    | write       | 텍스트 파일 새로 만들기(없는 상위 폴더도 만듦). 기존 파일 전체 교체는 `overwrite: true`에 `read_file`의 `etag`가 필요하다. diff 미리보기 |
| `edit_file`     | write       | `etag`와 `edits[{ find, replace }]`(최대 20개). `find`는 정확히 한 번 나와야 한다. diff 미리보기                                         |
| `create_folder` | write       | 상위 폴더까지 만든다. 이미 있으면 그대로 둔다                                                                                            |
| `move_file`     | write       | 이동과 이름 바꾸기. `to`가 이미 있는 폴더면 그 안으로 옮긴다. 대상이 이미 있으면 실패한다(덮어쓰기 없음)                                 |
| `delete_file`   | destructive | 최대 50개를 **휴지통으로** 옮긴다. 영구 삭제 도구는 두지 않는다. 미리보기에 종류, 크기, 폴더 안 파일 수를 보여 준다                      |

- `read_file` 결과에 `etag`를 더한다. notes와 같은 형식이다(sha256 앞 20자).
- 기존 파일을 바꾸는 `write_file`/`edit_file`은 destructive로 올리지 않는다. diff를 보여 주고, 직전 버전 스냅샷이 남아 되돌릴 수 있기 때문이다(`update_note`와 같다). `create_document` 덮어쓰기가 destructive인 것은 바이너리라 diff가 없기 때문이다.

### 검증 🔒

- 모든 원본과 대상 경로는 `resolveSafePath(agentWrite)`를 거친다. 보호 폴더는 쓰기 대상뿐 아니라 **원본**으로도 쓸 수 없다. 스킬을 옮기거나 지우는 것도 막는다.
- 새로 만드는 파일·폴더 이름은 `validateNewName`을 통과해야 한다.
- `write_file`/`edit_file`은 텍스트 형식(`read_file`과 같은 확장자 목록)만 받는다. NUL 문자, 1MB 초과, UTF-8이 아닌 기존 파일은 거부한다(다시 쓰면 깨지므로). BOM은 그대로 둔다.
- 기존 파일 교체는 `.desk/tmp`의 임시 파일에 쓴 뒤 rename으로 바꿔 끼우고, 원래 권한을 유지한다.
- AI 금지 폴더(ADR 045)는 원본과 대상 모두 `aiBlocked`를 돌려주고 아무것도 바꾸지 않는다. 금지 폴더 밖으로 옮겨 읽게 만드는 우회도 막는다.
- 기존 파일을 바꾸기 직전에 `ctx.versions.capture(before)`를 부르고, 실패하면 쓰지 않는다(ADR 047). 이동은 `versions.moved`를 부른다.
- 감사 로그 action: `agent.file.create`, `agent.file.overwrite`, `agent.file.edit`, `agent.folder.create`, `agent.file.move`, `agent.file.trash`.

## 결과

- 장점: 에이전트가 메모가 아닌 텍스트 파일도 고치고 폴더를 정리할 수 있다. 모든 변경은 승인 카드를 거치고, 삭제는 휴지통에서, 덮어쓰기는 버전 기록에서 되돌릴 수 있다.
- 단점: 주입된 지시가 텍스트 파일(스크립트, 설정)을 바꾸게 만들 수 있다. 승인 카드의 diff가 유일한 방어이고, 사용자가 diff를 읽어야 한다.
  검사와 쓰기 사이의 경쟁(TOCTOU)은 `update_note`와 같은 수준으로만 막는다.
- 휴지통 비우기·영구 삭제, 복사, 덮어쓰는 이동은 에이전트 도구로 두지 않는다. 필요해지면 새 ADR로 추가한다.
- 테스트: `modules/files/server/edit-tools.test.ts`(보호 폴더, `..`, 루트 밖 링크, etag 충돌, 스냅샷 실패 시 쓰지 않음, AI 금지 폴더, 휴지통, 덮어쓰기 없는 이동).
