import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { registerSecretValue } from "../core/redact.ts";
import { randomToken, safeEqual } from "./tokens.ts";

// 1회용 설정 토큰 (T1.6, SPEC 6.2-1). 같은 네트워크의 다른 사람이 먼저 설치를 선점하지 못하게 한다.
// 설치 전 기동 때마다 새로 만들고(DESK_SETUP_TOKEN이 있으면 그 값) 로그에 한 번 출력한다.
// 설치가 끝나면 무효화하고 파일을 지운다.

export const SETUP_TOKEN_FILENAME = "setup-token";
export const SETUP_TOKEN_MIN_LENGTH = 24;

export interface SetupTokenManager {
  /** 토큰을 만들고(이미 있으면 유지) 값을 돌려준다 */
  issue: () => string;
  verify: (candidate: string) => boolean;
  /** 설치 완료 후 호출 */
  revoke: () => void;
  active: () => boolean;
}

export function createSetupTokenManager(opts: {
  configDir: string;
  presetToken?: string | undefined;
}): SetupTokenManager {
  let token: string | null = null;
  const filePath = join(opts.configDir, SETUP_TOKEN_FILENAME);

  return {
    issue: () => {
      if (token !== null) return token;
      const preset = opts.presetToken?.trim();
      if (preset !== undefined && preset !== "") {
        if (preset.length < SETUP_TOKEN_MIN_LENGTH) {
          throw new Error(`DESK_SETUP_TOKEN은 ${SETUP_TOKEN_MIN_LENGTH}자 이상이어야 합니다`);
        }
        token = preset;
      } else {
        token = randomToken(24);
      }
      // 로그 출력은 호출자가 한 번만 직접 하고, 그 밖의 로그에서는 가린다.
      try {
        mkdirSync(opts.configDir, { recursive: true });
        writeFileSync(filePath, `${token}\n`, { mode: 0o600 });
      } catch {
        // 설정 볼륨이 읽기 전용이어도 로그의 토큰으로 진행할 수 있다.
      }
      return token;
    },
    verify: (candidate) =>
      token !== null && candidate.length < 256 && safeEqual(candidate.trim(), token),
    revoke: () => {
      token = null;
      if (existsSync(filePath)) rmSync(filePath, { force: true });
    },
    active: () => token !== null,
  };
}

/** 로그에 토큰을 출력한 뒤 호출해 이후 로그에서는 가린다 */
export function protectSetupToken(token: string): void {
  registerSecretValue(token);
}
