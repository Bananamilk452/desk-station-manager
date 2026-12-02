import sodium, { from_string, ready, to_string } from "libsodium-wrappers";

// 시크릿 암호화 (ADR 005): libsodium XChaCha20-Poly1305 IETF AEAD.
// 저장 형식: "v1." + base64url(nonce(24) || ciphertext+tag)
// AAD에 시크릿 이름을 넣어 다른 키 자리로 옮겨 붙인 암호문은 복호화되지 않게 한다.

const VERSION = "v1";

export class DecryptError extends Error {
  override name = "DecryptError";
}

export interface SecretBox {
  encrypt: (plaintext: string | Uint8Array, aad: string) => string;
  decrypt: (payload: string, aad: string) => Uint8Array;
  decryptString: (payload: string, aad: string) => string;
}

export async function createSecretBox(masterKey: Uint8Array): Promise<SecretBox> {
  await ready;
  if (masterKey.length !== sodium.crypto_aead_xchacha20poly1305_ietf_KEYBYTES) {
    throw new Error("마스터 키 길이가 올바르지 않습니다");
  }
  const key = new Uint8Array(masterKey);
  const nonceBytes = sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;

  const encrypt = (plaintext: string | Uint8Array, aad: string): string => {
    const message = typeof plaintext === "string" ? from_string(plaintext) : plaintext;
    const nonce = sodium.randombytes_buf(nonceBytes);
    const ct = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
      message,
      from_string(aad),
      null,
      nonce,
      key,
    );
    const out = new Uint8Array(nonce.length + ct.length);
    out.set(nonce, 0);
    out.set(ct, nonce.length);
    return `${VERSION}.${Buffer.from(out).toString("base64url")}`;
  };

  const decrypt = (payload: string, aad: string): Uint8Array => {
    const [version, body] = payload.split(".", 2);
    if (version !== VERSION || body === undefined) {
      throw new DecryptError("지원하지 않는 암호문 형식입니다");
    }
    const raw = new Uint8Array(Buffer.from(body, "base64url"));
    if (raw.length <= nonceBytes) throw new DecryptError("암호문이 손상되었습니다");
    try {
      return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
        null,
        raw.subarray(nonceBytes),
        from_string(aad),
        raw.subarray(0, nonceBytes),
        key,
      );
    } catch {
      // 원인(키 불일치/변조)은 구분하지 않는다.
      throw new DecryptError(
        "시크릿을 복호화할 수 없습니다 (마스터 키가 바뀌었거나 데이터가 손상됨)",
      );
    }
  };

  return {
    encrypt,
    decrypt,
    decryptString: (payload, aad) => to_string(decrypt(payload, aad)),
  };
}
