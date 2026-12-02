import { beforeEach, describe, expect, it } from "vitest";
import { useShellStore } from "./store.ts";

describe("shell store", () => {
  beforeEach(() => useShellStore.setState({ launcherOpen: false }));

  it("런처를 토글하고 닫는다", () => {
    useShellStore.getState().toggleLauncher();
    expect(useShellStore.getState().launcherOpen).toBe(true);
    useShellStore.getState().closeLauncher();
    expect(useShellStore.getState().launcherOpen).toBe(false);
  });
});
