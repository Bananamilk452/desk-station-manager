import { readFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import type { Env } from "./env.ts";

/**
 * gateway 자체 TLS (T1.28, SPEC 6.4 (a)). TLS_CERT/TLS_KEY가 둘 다 있으면 HTTPS로 서빙한다.
 * 파일을 읽지 못하면 경로만 담아 실패한다 (키 내용은 메시지에 넣지 않는다).
 */
function read(path: string, name: string): Buffer {
  try {
    return readFileSync(path);
  } catch {
    throw new Error(`${name} 파일을 읽을 수 없습니다: ${path}`);
  }
}

export function tlsServerOptions(env: Pick<Env, "TLS_CERT" | "TLS_KEY">) {
  if (env.TLS_CERT === undefined || env.TLS_KEY === undefined) return null;
  return {
    createServer: createHttpsServer,
    serverOptions: { cert: read(env.TLS_CERT, "TLS_CERT"), key: read(env.TLS_KEY, "TLS_KEY") },
  };
}
