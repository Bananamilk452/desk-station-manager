# docrunner

Hermes Agent `microsoft-office`/`pdf` 스킬 스크립트(MIT)와 LibreOffice를 격리 컨테이너에서 **허용 목록의 도구 이름으로만** 실행하는 내부 HTTP 서비스다 (ADR 033, ADR 037).
gateway만 `docs` 내부 네트워크로 부른다. 도구 계약은 `tools.json`, 벤더링 내역은 `vendor/hermes/UPSTREAM.md`.

## 보안 모델

- `POST /run`은 `Authorization: Bearer <토큰>` 필수(SHA-256 후 `hmac.compare_digest`). 토큰이 없거나 32자 미만이면 기동하지 않는다. `DOCRUNNER_TOKEN_FILE` 권장.
- 도구 이름은 허용 목록 30개만. 인자는 도구별 스키마로 엄격 검증(모르는 키 거부, 길이/범위 제한)하고 `shell=False` 인자 배열로 실행한다.
- 입력은 `FILES_ROOT`(/data/files, 읽기 전용) 기준 상대 경로만. `..`/절대 경로/백슬래시/NUL 거부, 모든 경로 요소를 `lstat` + `O_NOFOLLOW`로 열어 심볼릭 링크를 거부하고 호출별 임시 디렉터리로 복사한 뒤 실행한다.
- 출력은 호출별 임시 디렉터리에 만든 뒤 선언된 파일만 `SCRATCH_ROOT/<jobId>/`로 옮긴다(이름은 basename, 도구별 확장자, 개수/크기 제한).
- 시간 제한 60초(LibreOffice 120초), 초과 시 프로세스 그룹 전체를 종료. stdout/stderr는 256KiB까지, 컨테이너 내부 절대 경로는 지운다.
- LibreOffice는 `soffice` 래퍼(`runner/soffice_wrapper.py`)로만 실행: 호출별 프로필 + 매크로 보안 "매우 높음" + 매크로 실행 비활성 + 링크 갱신 안 함. `--convert-to`는 원래 매크로를 실행하지 않는다(이중 방어).
- 비root(uid/gid 10001), 읽기 전용 루트, `/tmp` tmpfs, `cap_drop: ALL`, `no-new-privileges`, 런타임 네트워크 불필요.

## 테스트

```sh
docker build -t desk-station-docrunner:local services/docrunner              # 서비스 이미지
docker build --target test -t desk-station-docrunner:test services/docrunner # + pytest
docker run --rm --read-only --tmpfs /tmp:rw,noexec,nosuid,size=1g --cap-drop ALL \
  --security-opt no-new-privileges --network none desk-station-docrunner:test
```

자체 테스트(`tests/`: 경로 탈출, 허용 목록, 인증, 한국어 PDF 왕복, 매크로 미실행, 30개 도구 전부 실행)와 Hermes 테스트(`vendor/hermes/*/tests`)를 함께 돌린다.

## 갱신

- Hermes 스크립트: `sh scripts/update-vendor.sh <커밋 sha>` → OCR 파일 제외, `vendor/local-modifications.patch` 재적용, `HERMES_COMMIT` 갱신. 그다음 `UPSTREAM.md` 수정, 이미지 빌드 후 테스트.
- 도구 계약을 바꾸면 `python -m runner.dump_tools > tools.json`(테스트가 불일치를 잡는다).
- Python 의존성: `requirements.in` 수정 후 `sh scripts/compile-requirements.sh`(해시 포함 `requirements*.txt` 재생성).
