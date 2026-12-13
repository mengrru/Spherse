import { afterEach, describe, expect, it, vi } from "vitest";

const { dispatchAction } = await import("../registry");
await import("./clipboard");

function makeCtx() {
  const postMessage = vi.fn();
  return {
    client: null,
    projectId: "p1",
    navigate: vi.fn(),
    featureEnv: { surface: "desktop" as const, viewport: "wide" as const, pointer: "fine" as const },
    openExternal: vi.fn(),
    requestId: "req-1",
    source: { postMessage } as unknown as MessageEventSource,
    postMessage,
  };
}

describe("clipboard.writeText action", () => {
  const originalClipboard = navigator.clipboard;

  afterEach(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: originalClipboard,
      configurable: true,
    });
  });

  it("writes text to clipboard and responds ok:true", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const ctx = makeCtx();

    await dispatchAction("clipboard.writeText", { text: "hello world" }, ctx);
    expect(writeText).toHaveBeenCalledWith("hello world");
    expect(ctx.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "spherse:response", requestId: "req-1", ok: true }),
      "*",
    );
  });

  it("rejects non-string, oversized text, or unavailable clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    const ctx1 = makeCtx();
    await dispatchAction("clipboard.writeText", { text: 123 }, ctx1);
    expect(ctx1.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, data: { error: "bad_request" } }),
      "*",
    );

    const ctx2 = makeCtx();
    await dispatchAction("clipboard.writeText", { text: "a".repeat(1_048_577) }, ctx2);
    expect(ctx2.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, data: { error: "payload_too_large" } }),
      "*",
    );

    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    const ctx3 = makeCtx();
    await dispatchAction("clipboard.writeText", { text: "ok" }, ctx3);
    expect(ctx3.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, data: { error: "not_supported" } }),
      "*",
    );
  });
});
