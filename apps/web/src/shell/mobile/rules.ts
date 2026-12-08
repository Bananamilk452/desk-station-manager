// 모바일 셸의 순수 규칙 (T13.3). 테스트 대상

/** 동시에 마운트해 두는 앱 수. 메모리가 적은 기기는 줄인다 */
export function maxMountedApps(deviceMemoryGb: number | undefined): number {
  if (deviceMemoryGb === undefined) return 4;
  if (deviceMemoryGb <= 2) return 2;
  if (deviceMemoryGb <= 4) return 3;
  return 5;
}

/** 넘치는 앱 중 닫을 것 (가장 오래 전에 본 것부터, 지금 앱은 빼고) */
export function appsToUnmount(
  windows: Array<{ id: string; z: number }>,
  currentId: string | null,
  max: number,
): string[] {
  const extra = windows.length - max;
  if (extra <= 0) return [];
  return windows
    .filter((w) => w.id !== currentId)
    .toSorted((a, b) => a.z - b.z)
    .slice(0, extra)
    .map((w) => w.id);
}

/** 하단 고정 앱: 누른 순서대로 4개까지 */
export function togglePinned(pinned: string[], id: string): string[] {
  if (pinned.includes(id)) return pinned.filter((x) => x !== id);
  return pinned.length >= 4 ? pinned : [...pinned, id];
}
