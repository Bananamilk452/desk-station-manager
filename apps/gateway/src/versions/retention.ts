// 보존 정책 (T11.11, SPEC 7.18). 순수 함수: 어떤 버전을 지울지만 정한다.
// 기본값 "최근 24시간 전부, 7일간 시간당 1개, 30일간 하루 1개, 1년간 주 1개"이고, 각 구간에서는 가장 새 버전을 남긴다.
// 지금 있는 파일의 마지막 버전은 시간 규칙으로 지우지 않는다. 전체 용량 상한을 넘으면 오래된 버전부터 지운다.

export interface RetentionPolicy {
  keepAllHours: number;
  hourlyDays: number;
  dailyDays: number;
  weeklyDays: number;
  /** 0이면 상한 없음 */
  maxBytes: number;
}

export interface PruneRow {
  id: string;
  path: string;
  createdAt: Date;
  deletedAt: Date | null;
  blobHash: string;
  /** blob의 디스크 크기 */
  storedSize: number;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// 1970-01-01은 목요일이라 월요일 기준 주 번호를 맞추려고 4일을 더한다
const WEEK_OFFSET = 4 * DAY;

export function planPrune(rows: PruneRow[], now: Date, p: RetentionPolicy): Set<string> {
  const remove = new Set<string>();
  const byPath = new Map<string, PruneRow[]>();
  for (const r of rows) {
    const list = byPath.get(r.path);
    if (list === undefined) byPath.set(r.path, [r]);
    else list.push(r);
  }
  const t = now.getTime();
  for (const list of byPath.values()) {
    list.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const seen = new Set<string>();
    list.forEach((r, i) => {
      if (i === 0 && r.deletedAt === null) return;
      const at = r.createdAt.getTime();
      const age = t - at;
      let bucket: string | null;
      if (age <= p.keepAllHours * HOUR) bucket = null;
      else if (age <= p.hourlyDays * DAY) bucket = `h${Math.floor(at / HOUR)}`;
      else if (age <= p.dailyDays * DAY) bucket = `d${Math.floor(at / DAY)}`;
      else if (age <= p.weeklyDays * DAY) bucket = `w${Math.floor((at + WEEK_OFFSET) / (7 * DAY))}`;
      else {
        remove.add(r.id);
        return;
      }
      if (bucket === null) return;
      if (seen.has(bucket)) remove.add(r.id);
      else seen.add(bucket);
    });
  }

  if (p.maxBytes > 0) {
    const kept = rows.filter((r) => !remove.has(r.id));
    const refs = new Map<string, number>();
    const sizes = new Map<string, number>();
    for (const r of kept) {
      refs.set(r.blobHash, (refs.get(r.blobHash) ?? 0) + 1);
      sizes.set(r.blobHash, r.storedSize);
    }
    let total = 0;
    for (const s of sizes.values()) total += s;
    if (total > p.maxBytes) {
      const oldest = kept.toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      for (const r of oldest) {
        if (total <= p.maxBytes) break;
        remove.add(r.id);
        const n = (refs.get(r.blobHash) ?? 1) - 1;
        refs.set(r.blobHash, n);
        if (n === 0) total -= sizes.get(r.blobHash) ?? 0;
      }
    }
  }
  return remove;
}
