import { afterEach, describe, expect, it, vi } from "vitest";
import { useFloatingContentBrowserStore } from "../../features/floating-content-browser/store";
import { dispatchAction } from "../registry";
import type { ActionContext } from "../types";
import "./float-content";

function makeCtx(
  overrides: Partial<ActionContext> = {},
): ActionContext {
  return {
    navigate: vi.fn(),
    projectId: "p1",
    client: null,
    featureEnv: { surface: "desktop", viewport: "wide", pointer: "fine" },
    openExternal: vi.fn(async () => {}),
    ...overrides,
  };
}

describe("floatContent action", () => {
  afterEach(() => {
    useFloatingContentBrowserStore.setState({ byProject: {} });
  });

  it("opens a floating content window on wide viewport", async () => {
    const ctx = makeCtx();
    await dispatchAction("floatContent", { path: "world/lore.md" }, ctx);

    expect(useFloatingContentBrowserStore.getState().byProject.p1?.["world/lore.md"]).toBeDefined();
    expect(ctx.navigate).not.toHaveBeenCalled();
  });

  it("falls back to content page navigation on narrow viewport", async () => {
    const ctx = makeCtx({
      featureEnv: { surface: "desktop", viewport: "narrow", pointer: "fine" },
    });
    await dispatchAction("floatContent", { path: "world/lore.md" }, ctx);

    expect(useFloatingContentBrowserStore.getState().byProject.p1).toBeUndefined();
    expect(ctx.navigate).toHaveBeenCalledWith("/project/p1/content?path=world%2Flore.md");
  });
});
