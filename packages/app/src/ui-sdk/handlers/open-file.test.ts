import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeatureEnv } from "../../lib/feature-registry";

const mockOpenFloat = vi.fn();
const mockNavigate = vi.fn();

vi.mock("../../features/floating-content-browser/store", () => ({
  useFloatingContentBrowserStore: {
    getState: () => ({ openFloat: mockOpenFloat }),
  },
}));

const { dispatchAction } = await import("../registry");
await import("./open-file");

function makeCtx(env: Partial<FeatureEnv> = {}) {
  return {
    projectId: "proj-1",
    navigate: mockNavigate,
    featureEnv: { surface: "desktop", viewport: "wide", pointer: "fine", ...env },
  } as any;
}

describe("openFile action", () => {
  beforeEach(() => {
    mockOpenFloat.mockReset();
    mockNavigate.mockReset();
  });

  it("is a no-op when path is missing", async () => {
    await dispatchAction("openFile", {}, makeCtx());
    expect(mockOpenFloat).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it("is a no-op when path is not a string", async () => {
    await dispatchAction("openFile", { path: 123 }, makeCtx());
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it("navigates to content browser by default (no float) on wide desktop", async () => {
    await dispatchAction("openFile", { path: "world/x.md" }, makeCtx({ surface: "desktop" }));
    expect(mockNavigate).toHaveBeenCalledWith(
      "/project/proj-1/content?path=world%2Fx.md",
    );
    expect(mockOpenFloat).not.toHaveBeenCalled();
  });

  it("opens floating content when float is true on wide desktop or wide web", async () => {
    for (const surface of ["desktop", "web", "browser"] as const) {
      mockOpenFloat.mockReset();
      mockNavigate.mockReset();
      await dispatchAction(
        "openFile",
        { path: "world/x.md", float: true },
        makeCtx({ surface, viewport: "wide" }),
      );
      expect(mockOpenFloat).toHaveBeenCalledWith("proj-1", "world/x.md");
      expect(mockNavigate).not.toHaveBeenCalled();
    }
  });

  it("falls back to navigation on narrow viewports even when float is true", async () => {
    await dispatchAction(
      "openFile",
      { path: "world/x.md", float: true },
      makeCtx({ surface: "desktop", viewport: "narrow" }),
    );
    expect(mockOpenFloat).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith(
      "/project/proj-1/content?path=world%2Fx.md",
    );
  });

  it("navigates when float is explicitly false", async () => {
    await dispatchAction(
      "openFile",
      { path: "world/x.md", float: false },
      makeCtx({ surface: "desktop" }),
    );
    expect(mockOpenFloat).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith(
      "/project/proj-1/content?path=world%2Fx.md",
    );
  });
});
