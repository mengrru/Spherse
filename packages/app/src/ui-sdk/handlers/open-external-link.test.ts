import { beforeEach, describe, expect, it, vi } from "vitest";

const openExternalUrlMock = vi.fn();
vi.mock("../../features/browser/open-external-url", async () => {
  const actual = await vi.importActual<typeof import("../../features/browser/open-external-url")>(
    "../../features/browser/open-external-url",
  );
  return { ...actual, openExternalUrl: openExternalUrlMock };
});

const { dispatchAction } = await import("../registry");
await import("./open-external-link");

function makeCtx(openExternal: ReturnType<typeof vi.fn>) {
  return {
    projectId: "proj-1",
    navigate: vi.fn(),
    featureEnv: { surface: "desktop" as const, viewport: "wide" as const, pointer: "fine" as const },
    openExternal,
  } as any;
}

describe("openExternalLink action", () => {
  let openExternal: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    openExternal = vi.fn().mockResolvedValue(undefined);
    openExternalUrlMock.mockReset();
  });

  it("forwards a trimmed external url to openExternal", async () => {
    dispatchAction("openExternalLink", { url: "  https://example.com/page  " }, makeCtx(openExternal));
    await Promise.resolve();
    expect(openExternal).toHaveBeenCalledWith("https://example.com/page");
    expect(openExternalUrlMock).not.toHaveBeenCalled();
  });

  it("routes non-host loopback urls through the in-app browser resolver", async () => {
    const ctx = makeCtx(openExternal);
    dispatchAction("openExternalLink", { url: "http://localhost:4321" }, ctx);
    await Promise.resolve();
    expect(openExternalUrlMock).toHaveBeenCalledWith(
      "http://localhost:4321",
      expect.objectContaining({
        projectId: "proj-1",
        navigate: ctx.navigate,
        featureEnv: ctx.featureEnv,
      }),
    );
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("excludes the current renderer origin port from in-app browser routing and rejects javascript: URLs", async () => {
    const ctx = makeCtx(openExternal);
    dispatchAction("openExternalLink", { url: window.location.origin }, ctx);
    await Promise.resolve();
    expect(openExternalUrlMock).not.toHaveBeenCalled();
    expect(openExternal).toHaveBeenCalledWith(window.location.origin);

    openExternal.mockClear();
    dispatchAction("openExternalLink", { url: "javascript:alert(1)" }, ctx);
    await Promise.resolve();
    expect(openExternalUrlMock).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("ignores non-string url", async () => {
    dispatchAction("openExternalLink", { url: 42 }, makeCtx(openExternal));
    await Promise.resolve();
    expect(openExternal).not.toHaveBeenCalled();
    expect(openExternalUrlMock).not.toHaveBeenCalled();
  });

  it("ignores empty / whitespace-only url", async () => {
    dispatchAction("openExternalLink", { url: "   " }, makeCtx(openExternal));
    await Promise.resolve();
    expect(openExternal).not.toHaveBeenCalled();
    expect(openExternalUrlMock).not.toHaveBeenCalled();
  });

  it("ignores missing url param", async () => {
    dispatchAction("openExternalLink", {}, makeCtx(openExternal));
    await Promise.resolve();
    expect(openExternal).not.toHaveBeenCalled();
    expect(openExternalUrlMock).not.toHaveBeenCalled();
  });
});
