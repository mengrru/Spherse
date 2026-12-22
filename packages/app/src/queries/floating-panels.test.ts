import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FloatingPanelMutationResponse } from "../lib/types";
import { createMockProjectRpc, type MockProjectRpcHandlers } from "../test/rpc";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";
import { clearProjectQueries } from "./project/lifecycle";
import {
  addFloatingPanelSetting,
  floatingPanelsQueryOptions,
  removeFloatingPanelSetting,
  updateFloatingPanelSetting,
} from "./floating-panels";

function mockRpc(overrides: MockProjectRpcHandlers = {}) {
  return createMockProjectRpc({
    "settings.getFloatingPanels": () => ({ ok: true, panels: [] }),
    "settings.addFloatingPanel": () => ({
      ok: true,
      panel: { id: "fp1", path: "widgets/clock.html" },
      panels: [{ id: "fp1", path: "widgets/clock.html" }],
    }),
    "settings.updateFloatingPanel": () => ({
      ok: true,
      panel: { id: "fp1", path: "widgets/clock.html", hidden: true },
      panels: [{ id: "fp1", path: "widgets/clock.html", hidden: true }],
    }),
    "settings.removeFloatingPanel": () => ({
      ok: true,
      removed: { id: "fp1", path: "widgets/clock.html" },
      panels: [],
    }),
    ...overrides,
  });
}

describe("floating-panels queries and mutations", () => {
  beforeEach(() => {
    queryClient.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("propagates errors from getFloatingPanelSettings instead of swallowing them", async () => {
    const rpc = mockRpc({
      "settings.getFloatingPanels": () => Promise.reject(new Error("offline")),
    });
    const opts = floatingPanelsQueryOptions("p1", rpc);
    await expect(opts.queryFn()).rejects.toThrow("offline");
  });

  it("updates query cache on add, update, and remove", async () => {
    const rpc = mockRpc();
    await addFloatingPanelSetting("p1", rpc, { path: "widgets/clock.html" });
    expect(queryClient.getQueryData(projectQueryKeys.floatingPanels("p1"))).toEqual({
      ok: true,
      panels: [{ id: "fp1", path: "widgets/clock.html" }],
    });

    await updateFloatingPanelSetting("p1", rpc, "fp1", { hidden: true });
    expect(queryClient.getQueryData(projectQueryKeys.floatingPanels("p1"))).toEqual({
      ok: true,
      panels: [{ id: "fp1", path: "widgets/clock.html", hidden: true }],
    });

    await removeFloatingPanelSetting("p1", rpc, "fp1");
    expect(queryClient.getQueryData(projectQueryKeys.floatingPanels("p1"))).toEqual({
      ok: true,
      panels: [],
    });
  });

  it("does not repopulate cache if project was closed while mutation was in flight", async () => {
    let resolveAdd!: (value: FloatingPanelMutationResponse) => void;
    const rpc = mockRpc({
      "settings.addFloatingPanel": () =>
        new Promise<FloatingPanelMutationResponse>((resolve) => {
          resolveAdd = resolve;
        }),
    });

    const pending = addFloatingPanelSetting("p1", rpc, { path: "late.html" });
    clearProjectQueries("p1");
    resolveAdd({
      ok: true,
      panel: { id: "late", path: "late.html" },
      panels: [{ id: "late", path: "late.html" }],
    });
    await pending;

    expect(queryClient.getQueryData(projectQueryKeys.floatingPanels("p1"))).toBeUndefined();
  });
});
