import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSplitPaneStore } from "../../features/split-pane/store";

const { dispatchAction } = await import("../registry");
await import("./split-content");
await import("./unsplit-content");
await import("./open-file");

function makeCtx(viewport: "wide" | "narrow" = "wide") {
  return {
    client: null,
    projectId: "p1",
    navigate: vi.fn(),
    featureEnv: { surface: "desktop" as const, viewport, pointer: "fine" as const },
    openExternal: vi.fn(),
  };
}

describe("splitContent / unsplitContent / openFile({ split })", () => {
  beforeEach(() => {
    useSplitPaneStore.getState().clearProject("p1");
  });

  it("opens and closes split pane on wide viewports", () => {
    const ctx = makeCtx("wide");
    dispatchAction("splitContent", { path: "docs/a.md" }, ctx);
    expect(useSplitPaneStore.getState().byProject.p1?.target).toEqual({ kind: "file", path: "docs/a.md" });
    expect(ctx.navigate).not.toHaveBeenCalled();

    dispatchAction("unsplitContent", {}, ctx);
    expect(useSplitPaneStore.getState().byProject.p1).toBeUndefined();
  });

  it("falls back to main content navigation on narrow viewports", () => {
    const ctx = makeCtx("narrow");
    dispatchAction("splitContent", { path: "docs/a.md" }, ctx);
    expect(useSplitPaneStore.getState().byProject.p1).toBeUndefined();
    expect(ctx.navigate).toHaveBeenCalledWith("/project/p1/content?path=docs%2Fa.md");
  });

  it("supports openFile with split: true", () => {
    const ctx = makeCtx("wide");
    dispatchAction("openFile", { path: "docs/b.md", split: true }, ctx);
    expect(useSplitPaneStore.getState().byProject.p1?.target).toEqual({ kind: "file", path: "docs/b.md" });
  });
});
