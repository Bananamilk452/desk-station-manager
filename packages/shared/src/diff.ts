// 줄 단위 통합 diff (승인 카드 미리보기용, ADR 029). 아주 큰 입력은 LCS 표가 커지므로 전체 교체로 보여 준다.

const MAX_CELLS = 4_000_000;

export type DiffOp = { kind: " " | "-" | "+"; line: string };
type Op = DiffOp;

/** 줄 단위 연산 (버전 패널의 inline/side-by-side diff, ADR 046). 줄바꿈은 `\n`으로 맞춘다 */
export function diffLines(before: string, after: string): DiffOp[] {
  const a = before === "" ? [] : before.replace(/\r\n?/g, "\n").split("\n");
  const b = after === "" ? [] : after.replace(/\r\n?/g, "\n").split("\n");
  return lineOps(a, b);
}

export interface SideBySideRow {
  left: { no: number; text: string } | null;
  right: { no: number; text: string } | null;
  kind: "same" | "del" | "add" | "change";
}

/** 좌우 비교 행. 연속한 삭제/추가 묶음은 같은 줄에 나란히 놓는다 */
export function sideBySide(ops: DiffOp[]): SideBySideRow[] {
  const rows: SideBySideRow[] = [];
  let la = 1;
  let lb = 1;
  let i = 0;
  while (i < ops.length) {
    const op = ops[i];
    if (op === undefined) break;
    if (op.kind === " ") {
      rows.push({
        left: { no: la++, text: op.line },
        right: { no: lb++, text: op.line },
        kind: "same",
      });
      i++;
      continue;
    }
    const dels: string[] = [];
    const adds: string[] = [];
    while (ops[i]?.kind === "-") dels.push(ops[i++]?.line ?? "");
    while (ops[i]?.kind === "+") adds.push(ops[i++]?.line ?? "");
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
      const d = dels[k];
      const a = adds[k];
      rows.push({
        left: d === undefined ? null : { no: la++, text: d },
        right: a === undefined ? null : { no: lb++, text: a },
        kind: d !== undefined && a !== undefined ? "change" : d !== undefined ? "del" : "add",
      });
    }
  }
  return rows;
}

function lineOps(a: string[], b: string[]): Op[] {
  // 공통 앞뒤는 표에서 뺀다
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const head: Op[] = a.slice(0, start).map((line) => ({ kind: " ", line }));
  const tail: Op[] = a.slice(endA).map((line) => ({ kind: " ", line }));
  const ma = a.slice(start, endA);
  const mb = b.slice(start, endB);
  const n = ma.length;
  const m = mb.length;
  if (n * m > MAX_CELLS) {
    return [
      ...head,
      ...ma.map((line): Op => ({ kind: "-", line })),
      ...mb.map((line): Op => ({ kind: "+", line })),
      ...tail,
    ];
  }
  const w = m + 1;
  const t = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      t[i * w + j] =
        ma[i] === mb[j]
          ? (t[(i + 1) * w + j + 1] ?? 0) + 1
          : Math.max(t[(i + 1) * w + j] ?? 0, t[i * w + j + 1] ?? 0);
    }
  }
  const mid: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (ma[i] === mb[j]) {
      mid.push({ kind: " ", line: ma[i] ?? "" });
      i++;
      j++;
    } else if ((t[(i + 1) * w + j] ?? 0) >= (t[i * w + j + 1] ?? 0)) {
      mid.push({ kind: "-", line: ma[i] ?? "" });
      i++;
    } else {
      mid.push({ kind: "+", line: mb[j] ?? "" });
      j++;
    }
  }
  while (i < n) mid.push({ kind: "-", line: ma[i++] ?? "" });
  while (j < m) mid.push({ kind: "+", line: mb[j++] ?? "" });
  return [...head, ...mid, ...tail];
}

/** `--- a` / `+++ b` / `@@ -l,s +l,s @@` 형식. 바뀐 것이 없으면 빈 문자열 */
export function unifiedDiff(
  before: string,
  after: string,
  opts: { context?: number; fromLabel?: string; toLabel?: string } = {},
): string {
  const ctx = opts.context ?? 3;
  const a = before === "" ? [] : before.replace(/\r\n?/g, "\n").split("\n");
  const b = after === "" ? [] : after.replace(/\r\n?/g, "\n").split("\n");
  const ops = lineOps(a, b);
  if (ops.every((o) => o.kind === " ")) return "";
  const out = [`--- ${opts.fromLabel ?? "a"}`, `+++ ${opts.toLabel ?? "b"}`];
  // 바뀐 줄 주변 ctx줄씩 묶어 hunk를 만든다
  const changed = ops.map((o) => o.kind !== " ");
  let k = 0;
  let lineA = 1;
  let lineB = 1;
  const pos: Array<{ a: number; b: number }> = ops.map((o) => {
    const p = { a: lineA, b: lineB };
    if (o.kind !== "+") lineA++;
    if (o.kind !== "-") lineB++;
    return p;
  });
  while (k < ops.length) {
    if (!changed[k]) {
      k++;
      continue;
    }
    const from = Math.max(0, k - ctx);
    let to = k;
    while (to < ops.length) {
      if (changed[to]) {
        to++;
        continue;
      }
      let next = to;
      while (next < ops.length && !changed[next] && next - to < ctx * 2) next++;
      if (next < ops.length && changed[next] && next - to < ctx * 2) {
        to = next;
        continue;
      }
      break;
    }
    const end = Math.min(ops.length, to + ctx);
    const hunk = ops.slice(from, end);
    const start = pos[from] ?? { a: 1, b: 1 };
    const sizeA = hunk.filter((o) => o.kind !== "+").length;
    const sizeB = hunk.filter((o) => o.kind !== "-").length;
    out.push(`@@ -${start.a},${sizeA} +${start.b},${sizeB} @@`);
    for (const o of hunk) out.push(`${o.kind}${o.line}`);
    k = end;
  }
  return out.join("\n");
}
