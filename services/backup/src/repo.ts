import path from "node:path";
import type { RepoSpec } from "./contract.ts";

// 저장소 설정 → restic 환경변수/옵션 (ADR 054) 🔒
// 자격증명은 명령줄 인자에 넣지 않는다(다른 프로세스의 `ps`에 보인다). 환경변수나 0600 임시 파일로만 넘긴다.

export interface RepoInvocation {
  /** RESTIC_REPOSITORY 값 */
  repository: string;
  /** 추가 환경변수 (자격증명) */
  env: Record<string, string>;
  /** `-o key=value` 확장 옵션 */
  options: string[];
  /** 호출 동안만 둘 임시 파일 (이름 → 내용). options 안의 `{{file:<name>}}`가 실제 경로로 바뀐다 */
  files: Record<string, string>;
}

export interface RepoRoots {
  /** 로컬 저장소 루트 (별도 디스크 마운트) */
  localRoot: string;
  /** staging 볼륨 */
  stagingRoot: string;
  /** 처음 본 SFTP 호스트 키를 기억할 파일 */
  knownHostsFile: string;
}

export class RepoSpecError extends Error {
  override name = "RepoSpecError";
}

/** `root` 아래의 상대 경로를 절대 경로로. 밖으로 나가면 거부한다 */
export function resolveInside(root: string, rel: string): string {
  const cleaned = rel.replace(/^\/+/, "");
  const abs = path.posix.resolve(root, cleaned);
  const rootNorm = path.posix.resolve(root);
  if (abs !== rootNorm && !abs.startsWith(`${rootNorm}/`))
    throw new RepoSpecError("경로가 허용된 위치를 벗어납니다");
  return abs;
}

export function buildRepo(spec: RepoSpec, roots: RepoRoots): RepoInvocation {
  switch (spec.kind) {
    case "local": {
      const abs = resolveInside(roots.localRoot, spec.path);
      if (abs === path.posix.resolve(roots.localRoot))
        throw new RepoSpecError("로컬 저장소는 루트 아래 폴더여야 합니다");
      return { repository: abs, env: {}, options: [], files: {} };
    }
    case "staging":
      return {
        repository: path.posix.join(roots.stagingRoot, spec.jobId, "repo"),
        env: {},
        options: [],
        files: {},
      };
    case "s3": {
      const endpoint = spec.endpoint.replace(/\/+$/, "");
      const u = new URL(endpoint);
      if (u.username !== "" || u.password !== "" || u.search !== "" || u.hash !== "")
        throw new RepoSpecError("S3 엔드포인트에는 사용자 정보/쿼리를 넣을 수 없습니다");
      const prefix = spec.prefix.replace(/^\/+|\/+$/g, "");
      const env: Record<string, string> = {
        AWS_ACCESS_KEY_ID: spec.accessKeyId,
        AWS_SECRET_ACCESS_KEY: spec.secretAccessKey,
      };
      const options = [`s3.bucket-lookup=${spec.pathStyle ? "path" : "dns"}`];
      if (spec.region !== "") {
        env["AWS_DEFAULT_REGION"] = spec.region;
        options.push(`s3.region=${spec.region}`);
      }
      return {
        repository: `s3:${u.origin}/${spec.bucket}${prefix === "" ? "" : `/${prefix}`}`,
        env,
        options,
        files: {},
      };
    }
    case "rest": {
      const u = new URL(spec.url);
      if (u.username !== "" || u.password !== "")
        throw new RepoSpecError("REST 주소에 사용자 정보를 넣지 말고 사용자 이름/암호 칸을 쓰세요");
      const env: Record<string, string> = {};
      if (spec.username !== "") env["RESTIC_REST_USERNAME"] = spec.username;
      if (spec.password !== "") env["RESTIC_REST_PASSWORD"] = spec.password;
      const href = u.href.endsWith("/") ? u.href : `${u.href}/`;
      return { repository: `rest:${href}`, env, options: [], files: {} };
    }
    case "sftp": {
      const host = spec.host;
      // URL 형식: 절대 경로는 `//abs`, 상대 경로(홈 기준)는 `/rel`
      const p = spec.path;
      const files: Record<string, string> = {
        key: spec.privateKey.endsWith("\n") ? spec.privateKey : `${spec.privateKey}\n`,
      };
      const sshArgs = [
        "-i",
        "{{file:key}}",
        "-o",
        "IdentitiesOnly=yes",
        "-o",
        "BatchMode=yes",
        "-o",
        "PasswordAuthentication=no",
        "-o",
        "ConnectTimeout=20",
      ];
      if (spec.knownHosts.trim() === "") {
        sshArgs.push(
          "-o",
          `UserKnownHostsFile=${roots.knownHostsFile}`,
          "-o",
          "StrictHostKeyChecking=accept-new",
        );
      } else {
        files["known_hosts"] = `${spec.knownHosts.trim()}\n`;
        sshArgs.push(
          "-o",
          "UserKnownHostsFile={{file:known_hosts}}",
          "-o",
          "StrictHostKeyChecking=yes",
        );
      }
      return {
        repository: `sftp://${spec.user}@${host}:${spec.port}/${p}`,
        env: {},
        options: [`sftp.args=${sshArgs.join(" ")}`],
        files,
      };
    }
  }
  throw new RepoSpecError("알 수 없는 저장소 종류입니다");
}

/** restic `--include` 패턴의 글롭 문자를 이스케이프한다 (파일 이름 그대로 고르기) */
export function escapeGlob(name: string): string {
  return name.replace(/[\\*?[\]]/g, (c) => `\\${c}`);
}

/** 볼륨 루트 기준 경로를 정규화한다. `..`/제어 문자/빈 이름 거부 */
export function normalizeVolumePath(p: string): string {
  if (!p.startsWith("/")) throw new RepoSpecError("경로는 /로 시작해야 합니다");
  // oxlint-disable-next-line no-control-regex
  if (/[\0-\x1f\x7f]/.test(p)) throw new RepoSpecError("경로에 제어 문자가 있습니다");
  const parts = p.split("/").filter((s) => s !== "" && s !== ".");
  if (parts.some((s) => s === "..")) throw new RepoSpecError("경로에 ..를 쓸 수 없습니다");
  return `/${parts.join("/")}`;
}
