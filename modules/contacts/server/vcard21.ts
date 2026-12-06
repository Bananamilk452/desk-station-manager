// vCard 2.1 → 3.0 정리 (T8.11). Android(KDE Connect 연락처 플러그인, 폰 연락처 내보내기)는 vCard 2.1을 쓴다:
// 값 없는 매개변수(`TEL;CELL:`), `ENCODING=QUOTED-PRINTABLE`(한글 이름), `CHARSET=UTF-8`, `=`로 끝나는 QP 줄 이어짐.
// ical.js는 이런 카드를 거부하므로 파싱 전에 3.0 형식으로 바꾼다. 3.0/4.0 카드는 손대지 않는다.

/** 여러 카드가 든 텍스트를 카드별로 나눈다 (BEGIN:VCARD ~ END:VCARD) */
export function splitVcards(input: string): string[] {
  const out: string[] = [];
  const re = /BEGIN:VCARD[\s\S]*?END:VCARD/gi;
  for (const m of input.matchAll(re)) out.push(m[0]);
  return out;
}

function decodeQuotedPrintable(s: string, charset: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i] ?? "";
    if (ch === "=" && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) {
      bytes.push(parseInt(s.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      for (const b of Buffer.from(ch, "utf8")) bytes.push(b);
    }
  }
  try {
    return new TextDecoder(charset, { fatal: false }).decode(new Uint8Array(bytes));
  } catch {
    return new TextDecoder("utf-8").decode(new Uint8Array(bytes));
  }
}

/** vCard 3.0 값 이스케이프 (줄바꿈만. 구조 구분자 `;`는 원래 값에 있던 대로 둔다) */
const escapeNewlines = (s: string) => s.replace(/\r?\n/g, "\\n");

/** 카드 하나를 3.0으로. 2.1이 아니면 그대로 */
export function vcard21To30(card: string): string {
  const raw = card.split(/\r\n|\n|\r/);
  if (!raw.some((l) => /^VERSION:2\.1\s*$/i.test(l))) return card;
  // 2.1 접기: 공백으로 시작하는 줄은 앞 줄에 붙이고, QP 값의 `=` 줄끝(소프트 줄바꿈)도 잇는다
  const lines: string[] = [];
  for (const l of raw) {
    const prev = lines.at(-1);
    if (prev !== undefined && /^[ \t]/.test(l)) {
      lines[lines.length - 1] = prev + l.slice(1);
    } else if (
      prev !== undefined &&
      /QUOTED-PRINTABLE/i.test(prev.split(":")[0] ?? "") &&
      prev.endsWith("=")
    ) {
      lines[lines.length - 1] = prev.slice(0, -1) + l;
    } else {
      lines.push(l);
    }
  }
  const out: string[] = [];
  for (const line of lines) {
    if (line.trim() === "") continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const head = line.slice(0, colon);
    let value = line.slice(colon + 1);
    const [name = "", ...params] = head.split(";");
    if (/^VERSION$/i.test(name)) {
      out.push("VERSION:3.0");
      continue;
    }
    let charset = "utf-8";
    let qp = false;
    const kept: string[] = [];
    for (const p of params) {
      const eq = p.indexOf("=");
      const key = (eq < 0 ? p : p.slice(0, eq)).trim();
      const val = eq < 0 ? "" : p.slice(eq + 1).trim();
      if (key === "") continue;
      if (/^ENCODING$/i.test(key)) {
        if (/^QUOTED-PRINTABLE$/i.test(val)) qp = true;
        else if (/^(B|BASE64)$/i.test(val)) kept.push("ENCODING=b");
        continue;
      }
      if (eq < 0 && /^QUOTED-PRINTABLE$/i.test(key)) {
        qp = true;
        continue;
      }
      if (/^CHARSET$/i.test(key)) {
        charset = val.toLowerCase() || "utf-8";
        continue;
      }
      // 2.1의 값 없는 매개변수(CELL, HOME, PREF...)는 3.0에서 TYPE=...
      kept.push(eq < 0 ? `TYPE=${key}` : `${key}=${val}`);
    }
    if (qp) value = escapeNewlines(decodeQuotedPrintable(value, charset));
    out.push(`${[name, ...kept].join(";")}:${value}`);
  }
  return out.join("\r\n");
}

/** 텍스트의 카드들을 3.0 형식으로 정리해 카드별로 돌려준다 */
export function normalizeVcards(input: string): string[] {
  return splitVcards(input).map(vcard21To30);
}
