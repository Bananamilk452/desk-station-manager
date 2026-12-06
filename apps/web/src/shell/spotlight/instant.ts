import type { SerializedModule } from "@desk/module-sdk";
import { isChosungQuery, matchesChosung } from "@desk/search/chosung";
import uFuzzy from "@leeoniya/ufuzzy";

// 즉시 층 (T5.14): 앱, 설정 항목, 액션을 브라우저 메모리에서 퍼지 매칭한다 (uFuzzy + 한글 초성).

export type RunSpec =
  | { type: "open-app"; appId: string; params?: Record<string, string> | undefined }
  | { type: "http"; method: "POST"; path: string; confirm?: string | undefined }
  | { type: "builtin"; id: "toggle-theme" | "logout" };

export interface InstantItem {
  /** 사용 기록 키 */
  key: string;
  kind: "app" | "setting" | "action";
  title: string;
  subtitle?: string;
  icon: string;
  keywords: string[];
  run: RunSpec;
}

/** 설정 앱의 탭 (modules/settings) */
const SETTINGS: Array<{ tab: string; title: string; keywords: string[] }> = [
  {
    tab: "general",
    title: "일반 (앱 설치, 테마, 스포트라이트 단축키)",
    keywords: ["테마", "다크", "라이트", "단축키", "theme", "설치", "PWA", "홈 화면", "install"],
  },
  { tab: "modules", title: "앱 설정", keywords: ["모듈", "앱", "settings"] },
  {
    tab: "security",
    title: "보안 (패스워드, 패스키, 접속 허용)",
    keywords: ["패스워드", "비밀번호", "패스키", "IP", "로그인"],
  },
  { tab: "sessions", title: "기기 (로그인 세션)", keywords: ["세션", "로그아웃", "기기"] },
  { tab: "network-drive", title: "네트워크 드라이브 (SMB)", keywords: ["SMB", "삼바", "공유"] },
  {
    tab: "dav",
    title: "캘린더·연락처 동기화 (DAV)",
    keywords: ["DAVx5", "CalDAV", "CardDAV", "앱 비밀번호"],
  },
  { tab: "notifications", title: "알림", keywords: ["푸시", "push", "알림"] },
  {
    tab: "search",
    title: "검색 (인덱스 상태, 재인덱싱)",
    keywords: ["검색", "인덱스", "meilisearch", "재인덱싱"],
  },
  { tab: "audit", title: "감사 로그", keywords: ["로그", "audit", "기록"] },
];

export function buildInstantItems(
  modules: SerializedModule[],
  hasApp: (id: string) => boolean,
): InstantItem[] {
  const items: InstantItem[] = [];
  for (const m of modules) {
    if (m.app !== undefined && hasApp(m.id))
      items.push({
        key: `app:${m.id}`,
        kind: "app",
        title: m.name,
        ...(m.description === undefined ? {} : { subtitle: m.description }),
        icon: m.icon,
        keywords: [m.id],
        run: { type: "open-app", appId: m.id },
      });
    for (const a of m.actions ?? []) {
      // http 액션은 gateway API로만 보낸다
      if (a.run.type === "http" && !a.run.path.startsWith("/api/")) continue;
      if (a.run.type === "open-app" && !hasApp(a.run.appId)) continue;
      items.push({
        key: `action:${a.id}`,
        kind: "action",
        title: a.title,
        subtitle: m.name,
        icon: a.icon ?? m.icon,
        keywords: a.keywords ?? [],
        run: a.run,
      });
    }
  }
  if (hasApp("settings"))
    for (const s of SETTINGS)
      items.push({
        key: `setting:${s.tab}`,
        kind: "setting",
        title: s.title,
        subtitle: "설정",
        icon: "⚙️",
        keywords: s.keywords,
        run: { type: "open-app", appId: "settings", params: { tab: s.tab } },
      });
  items.push(
    {
      key: "builtin:toggle-theme",
      kind: "action",
      title: "테마 전환 (라이트/다크)",
      subtitle: "셸",
      icon: "🌗",
      keywords: ["theme", "dark", "다크", "라이트", "테마"],
      run: { type: "builtin", id: "toggle-theme" },
    },
    {
      key: "builtin:logout",
      kind: "action",
      title: "로그아웃",
      subtitle: "셸",
      icon: "🚪",
      keywords: ["logout", "sign out", "로그아웃"],
      run: { type: "builtin", id: "logout" },
    },
  );
  return items;
}

const fuzzy = new uFuzzy({
  unicode: true,
  interSplit: "[^\\p{L}\\d']+",
  intraSplit: "\\p{Ll}\\p{Lu}",
  intraBound: "\\p{L}\\d|\\d\\p{L}|\\p{Ll}\\p{Lu}",
  intraChars: "[\\p{L}\\d']",
  intraContr: "'\\p{L}{1,2}\\b",
});

export interface Scored<T> {
  item: T;
  /** 0~1 (+ 사용 기록 가산점) */
  score: number;
}

/** 퍼지 매칭. 초성만 입력하면 제목/키워드의 초성으로 찾는다 */
export function matchInstant<T extends { key: string; title: string; keywords: string[] }>(
  items: T[],
  query: string,
  boost: Map<string, number> = new Map(),
): Array<Scored<T>> {
  const q = query.trim();
  if (q === "") return [];
  if (isChosungQuery(q)) {
    return items
      .filter((i) => matchesChosung(i.title, q) || i.keywords.some((k) => matchesChosung(k, q)))
      .map((item) => ({ item, score: 0.7 + (boost.get(item.key) ?? 0) }))
      .toSorted((a, b) => b.score - a.score);
  }
  const haystack = items.map((i) => `${i.title} ${i.keywords.join(" ")}`);
  const rank = (hay: string[]): number[] => {
    const [idxs, info, order] = fuzzy.search(hay, q, 1);
    if (idxs === null) return [];
    // order는 info.idx의 순번이다 (정렬 결과가 없으면 필터 순서 그대로)
    return info === null || order === null ? idxs : order.map((o) => info.idx[o] ?? -1);
  };
  const ranked = rank(haystack);
  // 띄어쓰기 없이 친 한국어(`새메일` → `새 메일 쓰기`)도 찾는다
  if (!q.includes(" "))
    for (const idx of rank(haystack.map((h) => h.replace(/\s+/g, ""))))
      if (!ranked.includes(idx)) ranked.push(idx);
  const n = Math.max(1, ranked.length);
  return ranked
    .flatMap((idx, pos) => {
      const item = items[idx];
      return item === undefined
        ? []
        : [{ item, score: 1 - (pos / n) * 0.4 + (boost.get(item.key) ?? 0) }];
    })
    .toSorted((a, b) => b.score - a.score);
}
