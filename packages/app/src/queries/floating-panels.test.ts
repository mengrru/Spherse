import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../lib/api";
import type { FloatingPanelMutationResponse } from "../lib/types";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";
import { clearProjectQueries } from "./project/lifecycle";
import {
  addFloatingPanelSetting,
  floatingPanelsQueryOptions,
  removeFloatingPanelSetting,
  updateFloatingPanelSetting,
} from "./floating-panels";

function mockClient(overrides: Partial<ApiClient> = {}): ApiClient {
  return {
    getFloatingPanelSettings: vi.fn().mockResolvedValue({ ok: true, panels: [] }),
    addFloatingPanel: vi.fn().mockResolvedValue({
      ok: true,
      panel: { id: "fp1", path: "widgets/clock.html" },
      panels: [{ id: "fp1", path: "widgets/clock.html" }],
    }),
    updateFloatingPanel: vi.fn().mockResolvedValue({
      ok: true,
      panel: { id: "fp1", path: "widgets/clock.html", hidden: true },
      panels: [{ id: "fp1", path: "widgets/clock.html", hidden: true }],
    }),
    removeFloatingPanel: vi.fn().mockResolvedValue({
      ok: true,
      removed: { id: "fp1", path: "widgets/clock.html" },
      panels: [],
    }),
    ...overrides,
  } as unknown as ApiClient;
}

describe("floating-panels queries and mutations", () => {
  beforeEach(() => {
    queryClient.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("propagates errors from getFloatingPanelSettings instead of swallowing them", async () => {
    const client = mockClient({
      getFloatingPanelSettings: vi.fn().mockRejectedValue(new Error("offline")),
    });
    const opts = floatingPanelsQueryOptions("p1", client);
    await expect(opts.queryFn()).rejects.toThrow("offline");
  });

  it("updates query cache on add, update, and remove", async () => {
    const client = mockClient();
    await addFloatingPanelSetting("p1", client, { path: "widgets/clock.html" });
    expect(queryClient.getQueryData(projectQueryKeys.floatingPanels("p1"))).toEqual({
      ok: true,
      panels: [{ id: "fp1", path: "widgets/clock.html" }],
    });

    await updateFloatingPanelSetting("p1", client, "fp1", { hidden: true });
    expect(queryClient.getQueryData(projectQueryKeys.floatingPanels("p1"))).toEqual({
      ok: true,
      panels: [{ id: "fp1", path: "widgets/clock.html", hidden: true }],
    });

    await removeFloatingPanelSetting("p1", client, "fp1");
    expect(queryClient.getQueryData(projectQueryKeys.floatingPanels("p1"))).toEqual({
      ok: true,
      panels: [],
    });
  });

  it("does not repopulate cache if project was closed while mutation was in flight", async () => {
    let resolveAdd!: (value: FloatingPanelMutationResponse) => void;
    const client = mockClient({
      addFloatingPanel: vi.fn(
        () =>
          new Promise<FloatingPanelMutationResponse>((resolve) => {
            resolveAdd = resolve;
          }),
      ),
    });

    const pending = addFloatingPanelSetting("p1", client, { path: "late.html" });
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
