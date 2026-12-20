import { beforeEach, describe, expect, it } from "vitest";
import { useFloatingPanelsStore } from "./store";

describe("useFloatingPanelsStore", () => {
  beforeEach(() => {
    localStorage.clear();
    useFloatingPanelsStore.setState({ layoutsByProject: {}, zOrderByProject: {} });
  });

  it("persists position, size, zOrder, and resets or clears cleanly", () => {
    const store = useFloatingPanelsStore.getState();
    store.setPosition("p1", "fp1", { x: 40, y: 60 }, { width: 320, height: 240 });
    store.setSize("p1", "fp2", { width: 400, height: 300 }, { x: 100, y: 120 });
    store.bringToFront("p1", "fp1");

    expect(useFloatingPanelsStore.getState().layoutsByProject.p1.fp1).toEqual({
      position: { x: 40, y: 60 },
      size: { width: 320, height: 240 },
    });
    expect(useFloatingPanelsStore.getState().zOrderByProject.p1).toEqual(["fp2", "fp1"]);

    store.resetLayout("p1", "fp1");
    expect(useFloatingPanelsStore.getState().layoutsByProject.p1.fp1).toBeUndefined();
    expect(useFloatingPanelsStore.getState().layoutsByProject.p1.fp2).toBeDefined();

    store.clearProject("p1");
    expect(useFloatingPanelsStore.getState().layoutsByProject.p1).toBeUndefined();
    expect(useFloatingPanelsStore.getState().zOrderByProject.p1).toBeUndefined();
  });

  it("prunes stale panel ids without touching surviving panels or other projects", () => {
    const store = useFloatingPanelsStore.getState();
    store.setPosition("p1", "keep", { x: 10, y: 20 }, { width: 320, height: 240 });
    store.setPosition("p1", "orphan", { x: 30, y: 40 }, { width: 320, height: 240 });
    store.setPosition("p2", "other", { x: 50, y: 60 }, { width: 320, height: 240 });

    store.prunePanels("p1", ["keep"]);

    expect(Object.keys(useFloatingPanelsStore.getState().layoutsByProject.p1)).toEqual(["keep"]);
    expect(useFloatingPanelsStore.getState().zOrderByProject.p1).toEqual(["keep"]);
    expect(useFloatingPanelsStore.getState().layoutsByProject.p2.other).toBeDefined();
  });
});
