import { and, eq, schema } from "@desk/db";
import { AppError, ErrorCode } from "@desk/shared";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { Core } from "../core/index.ts";
import { cookieOptions } from "./sessions.ts";
import {
  CHALLENGE_COOKIE,
  RP_NAME,
  rpIdOf,
  webauthnOrigin,
  type ChallengePurpose,
} from "./webauthn.ts";

// 패스키 등록/인증 흐름 (T1.10, T1.16, T1.20, T1.25). 마법사, 로그인, 재인증, 설정 화면이 같이 쓴다.

/** 브라우저 응답의 형식만 확인한다. 서명 검증은 @simplewebauthn/server가 한다. */
export const registrationResponseSchema = z
  .object({
    id: z.string().min(1).max(1024),
    rawId: z.string().min(1).max(1024),
    type: z.literal("public-key"),
    response: z.object({ clientDataJSON: z.string(), attestationObject: z.string() }).loose(),
    clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
    authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
  })
  .loose();

export const authenticationResponseSchema = z
  .object({
    id: z.string().min(1).max(1024),
    rawId: z.string().min(1).max(1024),
    type: z.literal("public-key"),
    response: z
      .object({ clientDataJSON: z.string(), authenticatorData: z.string(), signature: z.string() })
      .loose(),
    clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
    authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
  })
  .loose();

type RegistrationInput = z.infer<typeof registrationResponseSchema>;
type AuthenticationInput = z.infer<typeof authenticationResponseSchema>;

function toRegistrationJSON(r: RegistrationInput): RegistrationResponseJSON {
  return {
    id: r.id,
    rawId: r.rawId,
    type: r.type,
    response: {
      clientDataJSON: r.response.clientDataJSON,
      attestationObject: r.response.attestationObject,
    },
    clientExtensionResults: r.clientExtensionResults,
    ...(r.authenticatorAttachment === undefined
      ? {}
      : { authenticatorAttachment: r.authenticatorAttachment }),
  };
}

function toAuthenticationJSON(r: AuthenticationInput): AuthenticationResponseJSON {
  return {
    id: r.id,
    rawId: r.rawId,
    type: r.type,
    response: {
      clientDataJSON: r.response.clientDataJSON,
      authenticatorData: r.response.authenticatorData,
      signature: r.response.signature,
      ...(typeof r.response["userHandle"] === "string"
        ? { userHandle: r.response["userHandle"] }
        : {}),
    },
    clientExtensionResults: r.clientExtensionResults,
    ...(r.authenticatorAttachment === undefined
      ? {}
      : { authenticatorAttachment: r.authenticatorAttachment }),
  };
}

function requireSecureContext(c: Context<AppEnv>): void {
  if (!c.var.req.secureContext) {
    throw new AppError(
      ErrorCode.BadRequest,
      "패스키는 HTTPS(또는 localhost) 연결에서만 쓸 수 있습니다. 공개 주소를 HTTPS로 설정한 뒤 다시 시도하세요",
    );
  }
}

async function originFor(c: Context<AppEnv>, core: Core) {
  return webauthnOrigin(c.var.req.selfOrigin, await core.publicOrigin());
}

function putChallenge(
  c: Context<AppEnv>,
  core: Core,
  purpose: ChallengePurpose,
  challenge: string,
  origin: string,
) {
  const handle = core.challenges.put(purpose, challenge, origin);
  setCookie(c, CHALLENGE_COOKIE, handle, cookieOptions(c.var.req, 300));
}

function takeChallenge(c: Context<AppEnv>, core: Core, purpose: ChallengePurpose) {
  const pending = core.challenges.take(getCookie(c, CHALLENGE_COOKIE), purpose);
  deleteCookie(c, CHALLENGE_COOKIE, { path: "/" });
  if (pending === null)
    throw new AppError(ErrorCode.BadRequest, "패스키 요청이 만료되었습니다. 다시 시도하세요");
  return pending;
}

export async function passkeys(core: Core) {
  return core.db.select().from(schema.credentials).where(eq(schema.credentials.type, "passkey"));
}

export async function startPasskeyRegistration(c: Context<AppEnv>, core: Core) {
  requireSecureContext(c);
  const owner = await core.owner.ensure();
  const origin = await originFor(c, core);
  const existing = await passkeys(core);
  const options = await core.webauthn.generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: rpIdOf(origin),
    userName: owner.displayName,
    userDisplayName: owner.displayName,
    userID: new Uint8Array(Buffer.from(owner.webauthnUserId, "base64url")),
    attestationType: "none",
    excludeCredentials: existing
      .filter((p) => p.credentialId !== null)
      .map((p) => ({
        id: p.credentialId ?? "",
        ...(p.transports === null ? {} : { transports: p.transports }),
      })),
    authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
  });
  putChallenge(c, core, "register", options.challenge, origin);
  return options;
}

export async function finishPasskeyRegistration(
  c: Context<AppEnv>,
  core: Core,
  response: z.infer<typeof registrationResponseSchema>,
  name: string | undefined,
) {
  requireSecureContext(c);
  const pending = takeChallenge(c, core, "register");
  let verification;
  try {
    verification = await core.webauthn.verifyRegistrationResponse({
      // 형식은 zod로 확인했다. 나머지 필드 검증은 라이브러리에 맡긴다.
      response: toRegistrationJSON(response),
      expectedChallenge: pending.challenge,
      expectedOrigin: pending.origin,
      expectedRPID: rpIdOf(pending.origin),
      requireUserVerification: false,
    });
  } catch (err) {
    core.logger.warn({ err }, "passkey registration verify failed");
    throw new AppError(ErrorCode.BadRequest, "패스키를 확인할 수 없습니다");
  }
  if (!verification.verified)
    throw new AppError(ErrorCode.BadRequest, "패스키를 확인할 수 없습니다");
  const info = verification.registrationInfo;
  const [row] = await core.db
    .insert(schema.credentials)
    .values({
      type: "passkey",
      name: name?.trim().slice(0, 64) || "패스키",
      credentialId: info.credential.id,
      publicKey: Buffer.from(info.credential.publicKey).toString("base64url"),
      counter: info.credential.counter,
      transports: info.credential.transports ?? null,
      deviceType: info.credentialDeviceType,
      backedUp: info.credentialBackedUp,
      rpId: rpIdOf(pending.origin),
    })
    .returning();
  if (row === undefined) throw new Error("credential insert failed");
  return row;
}

export async function startPasskeyAuthentication(
  c: Context<AppEnv>,
  core: Core,
  purpose: "login" | "reauth",
) {
  requireSecureContext(c);
  const origin = await originFor(c, core);
  const options = await core.webauthn.generateAuthenticationOptions({
    rpID: rpIdOf(origin),
    userVerification: "preferred",
    // 단일 사용자이므로 등록된 패스키를 모두 허용 목록으로 준다 (discoverable 아닌 보안 키도 동작).
    allowCredentials: (await passkeys(core))
      .filter((p) => p.credentialId !== null)
      .map((p) => ({
        id: p.credentialId ?? "",
        ...(p.transports === null ? {} : { transports: p.transports }),
      })),
  });
  putChallenge(c, core, purpose, options.challenge, origin);
  return options;
}

/** 성공하면 사용된 credential 행. 실패하면 null (호출자가 실패 횟수를 센다). */
export async function finishPasskeyAuthentication(
  c: Context<AppEnv>,
  core: Core,
  purpose: "login" | "reauth",
  response: z.infer<typeof authenticationResponseSchema>,
) {
  requireSecureContext(c);
  const pending = takeChallenge(c, core, purpose);
  const cred = await core.db.query.credentials.findFirst({
    where: and(
      eq(schema.credentials.type, "passkey"),
      eq(schema.credentials.credentialId, response.id),
    ),
  });
  if (cred === undefined || cred.publicKey === null || cred.credentialId === null) return null;
  try {
    const result = await core.webauthn.verifyAuthenticationResponse({
      response: toAuthenticationJSON(response),
      expectedChallenge: pending.challenge,
      expectedOrigin: pending.origin,
      expectedRPID: rpIdOf(pending.origin),
      credential: {
        id: cred.credentialId,
        publicKey: new Uint8Array(Buffer.from(cred.publicKey, "base64url")),
        counter: cred.counter,
        ...(cred.transports === null ? {} : { transports: cred.transports }),
      },
      requireUserVerification: false,
    });
    if (!result.verified) return null;
    await core.db
      .update(schema.credentials)
      .set({
        counter: result.authenticationInfo.newCounter,
        lastUsedAt: new Date(),
        backedUp: result.authenticationInfo.credentialBackedUp,
      })
      .where(eq(schema.credentials.id, cred.id));
    return cred;
  } catch (err) {
    core.logger.warn({ err }, "passkey authentication verify failed");
    return null;
  }
}
