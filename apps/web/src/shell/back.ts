// 뒤로 가기와 브라우저 히스토리 연동 (T13.4, ADR 052).
// 모바일 셸에서 화면 단계(앱 열기, 앱 안 목록 → 상세, 시트/패널)를 열 때마다 같은 URL로 히스토리 항목을 하나 쌓는다.
// 안드로이드 뒤로 가기 제스처, iOS 스와이프, 브라우저 뒤로 버튼은 모두 popstate로 오고, 위에서부터 단계를 닫는다.
// - 단계를 코드에서 닫으면(앱 안 "뒤로" 버튼, 다른 앱으로 전환) 맨 위면 history.back()으로 항목도 지우고,
//   중간이면 항목을 "죽은 항목"으로 남겼다가 나중에 그 위치로 돌아오면 한 번 더 뒤로 간다.
// - 항목 상태에는 라우터의 키를 그대로 두고 `deskBack` 번호만 더한다 (같은 URL이라 라우터는 아무것도 하지 않는다).
// - 데스크톱 셸에서는 꺼져 있다(push는 아무것도 하지 않는다).

interface Step {
  id: number;
  onBack: () => void;
}

export interface BackHistory {
  state: unknown;
  pushState: (state: unknown, unused: string) => void;
  back: () => void;
}

export interface BackStack {
  enable: (on: boolean) => void;
  push: (onBack: () => void) => () => void;
  /** popstate 처리 (테스트에서 직접 부른다) */
  onPop: (state: unknown) => void;
  depth: () => number;
}

function stepOf(state: unknown): number {
  if (state !== null && typeof state === "object" && "deskBack" in state) {
    const v = state.deskBack;
    if (typeof v === "number") return v;
  }
  return 0;
}

export function createBackStack(history: BackHistory): BackStack {
  const stack: Step[] = [];
  const dead = new Set<number>();
  let seq = 0;
  let enabled = false;
  // history.back()은 비동기다. 우리가 부른 back의 popstate가 오기 전에 새 단계를 쌓으면 그 back이 새 항목을 지워
  // 버리므로, 기다리는 동안의 pushState는 미뤘다가 popstate를 받은 뒤에 한다.
  let pendingBacks = 0;
  const deferred: number[] = [];

  const pushEntry = (id: number) => {
    const base = history.state !== null && typeof history.state === "object" ? history.state : {};
    history.pushState({ ...base, deskBack: id }, "");
  };

  const release = (id: number) => {
    const d = deferred.indexOf(id);
    if (d >= 0) {
      // 아직 히스토리에 넣지 않은 단계는 그냥 버린다
      deferred.splice(d, 1);
      const i = stack.findIndex((s) => s.id === id);
      if (i >= 0) stack.splice(i, 1);
      return;
    }
    const i = stack.findIndex((s) => s.id === id);
    if (i < 0) return;
    if (i === stack.length - 1 && deferred.length === 0) {
      stack.pop();
      pendingBacks++;
      history.back();
    } else {
      stack.splice(i, 1);
      dead.add(id);
    }
  };

  return {
    enable: (on) => {
      enabled = on;
      if (!on) {
        // 남은 단계는 버린다 (히스토리 항목은 같은 URL이라 해가 없다)
        for (const s of stack) dead.add(s.id);
        stack.length = 0;
      }
    },
    push: (onBack) => {
      if (!enabled) return () => undefined;
      const id = ++seq;
      stack.push({ id, onBack });
      if (pendingBacks > 0) deferred.push(id);
      else pushEntry(id);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        release(id);
      };
    },
    onPop: (state) => {
      if (pendingBacks > 0) {
        // 우리가 부른 back이 끝났다. 미뤄 둔 단계를 이제 쌓는다
        pendingBacks--;
        if (pendingBacks === 0) for (const id of deferred.splice(0)) pushEntry(id);
        return;
      }
      const landed = stepOf(state);
      // 도착한 항목보다 위의 단계를 위에서부터 닫는다
      const closing: Step[] = [];
      while (stack.length > 0 && (stack.at(-1)?.id ?? 0) > landed) {
        const s = stack.pop();
        if (s !== undefined) closing.push(s);
      }
      for (const s of closing) s.onBack();
      // 도착한 곳이 이미 닫힌 단계의 자리면 한 번 더 뒤로 간다
      if (dead.has(landed)) {
        dead.delete(landed);
        history.back();
      }
    },
    depth: () => stack.length,
  };
}

export const backStack: BackStack =
  typeof window === "undefined"
    ? createBackStack({ state: null, pushState: () => undefined, back: () => undefined })
    : createBackStack(window.history);

if (typeof window !== "undefined")
  window.addEventListener("popstate", (e) => backStack.onPop(e.state));
