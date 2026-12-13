import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../../test/render";
import { useSdkConfirmStore } from "../confirm-store";
import { registerSdkIframe, unregisterSdkIframe } from "../iframe-registry";
import { resetRateLimit } from "../rate-limit";
import { SdkConfirmDialog } from "../SdkConfirmDialog";

const { dispatchAction } = await import("../registry");
await import("./confirm");

function makeCtx(sourceOverride?: MessageEventSource) {
  const postMessage = vi.fn();
  const source = sourceOverride ?? ({ postMessage } as unknown as MessageEventSource);
  return {
    client: null,
    projectId: "p1",
    navigate: vi.fn(),
    featureEnv: { surface: "desktop" as const, viewport: "wide" as const, pointer: "fine" as const },
    openExternal: vi.fn(),
    requestId: "req-1",
    container: "home" as const,
    source,
    postMessage,
  };
}

describe("ui.confirm action & SdkConfirmDialog", () => {
  beforeEach(() => {
    resetRateLimit();
    useSdkConfirmStore.getState().reset();
  });

  afterEach(() => {
    cleanup();
    useSdkConfirmStore.getState().reset();
  });

  it("renders confirm dialog with source attribution and resolves true on confirm", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SdkConfirmDialog projectId="p1" />);
    const ctx = makeCtx();

    let pending!: Promise<void> | void;
    act(() => {
      pending = dispatchAction(
        "ui.confirm",
        { title: "Delete Item", message: "Really delete?", confirmText: "Delete", destructive: true },
        ctx,
      );
    });

    expect(await screen.findByText("Delete Item")).toBeInTheDocument();
    expect(screen.getByText("Really delete?")).toBeInTheDocument();
    expect(screen.getByText(/项目首页/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Delete" }));
    await pending;

    expect(ctx.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "spherse:response", requestId: "req-1", ok: true, data: true }),
      "*",
    );
  });

  it("rejects concurrent requests with confirm_busy and enforces post-cancel cooldown", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SdkConfirmDialog projectId="p1" />);
    const ctx1 = makeCtx();
    const ctx2 = makeCtx();

    let p1!: Promise<void> | void;
    act(() => {
      p1 = dispatchAction("ui.confirm", { message: "First?" }, ctx1);
    });
    await screen.findByText("First?");

    await dispatchAction("ui.confirm", { message: "Second?" }, ctx2);
    expect(ctx2.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, data: { error: "confirm_busy" } }),
      "*",
    );

    await user.click(screen.getByRole("button", { name: "取消" }));
    await p1;
    expect(ctx1.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ok: true, data: false }),
      "*",
    );

    ctx1.postMessage.mockClear();
    await dispatchAction("ui.confirm", { message: "Spam?" }, ctx1);
    expect(ctx1.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, data: { error: "rate_limited" } }),
      "*",
    );
  });

  it("auto-cancels pending confirm when its source iframe unregisters", async () => {
    const ctx = makeCtx();
    registerSdkIframe(ctx.source, { projectId: "p1", container: "home" });

    const p = dispatchAction("ui.confirm", { message: "Continue?" }, ctx);
    expect(useSdkConfirmStore.getState().pending).not.toBeNull();

    unregisterSdkIframe(ctx.source);
    await p;

    expect(useSdkConfirmStore.getState().pending).toBeNull();
    expect(ctx.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ok: true, data: false }),
      "*",
    );
  });

  it("rejects invalid message with bad_request", async () => {
    const ctx = makeCtx();
    await dispatchAction("ui.confirm", { message: "   " }, ctx);
    expect(ctx.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, data: { error: "bad_request" } }),
      "*",
    );
  });
});
