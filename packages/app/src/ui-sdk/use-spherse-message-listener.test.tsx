import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import type { ProjectRpcClient } from "../lib/rpc/typed";
import { renderWithProviders } from "../test/render";
import { createMockHostBridge } from "../test/host-bridge";
import { createMockProjectRpc } from "../test/rpc";
import { registerSdkIframe, unregisterSdkIframe } from "./iframe-registry";
import { resetRateLimit } from "./rate-limit";
import { useSpherseMessageListener } from "./use-spherse-message-listener";

function ListenerHarness({ projectId, rpc }: { projectId: string; rpc: ProjectRpcClient | null }) {
  useSpherseMessageListener(projectId, rpc);
  return null;
}

function dispatchActionMessage(
  source: MessageEventSource,
  origin: string,
  data: Record<string, unknown>,
): void {
  const event = new MessageEvent("message", { data, origin });
  Object.defineProperty(event, "source", { value: source, configurable: true });
  window.dispatchEvent(event);
}

describe("useSpherseMessageListener", () => {
  beforeEach(() => {
    resetRateLimit();
  });

  afterEach(() => {
    cleanup();
    resetRateLimit();
  });

  it("honors per-iframe sandboxOrigin so opaque fallback frames still work while a sandbox origin is configured", () => {
    const bridge = createMockHostBridge({
      surface: "browser",
      previewSandbox: {
        sandboxOrigin: "https://sandbox.spherse.org",
        getActiveSandboxOrigin: () => "https://sandbox.spherse.org",
        ensureReady: vi.fn(async () => true),
        getFileFrameUrl: vi.fn(() => null),
        registerCard: vi.fn(() => null),
        readPreviewResource: vi.fn(),
      },
    });
    renderWithProviders(<ListenerHarness projectId="p1" rpc={createMockProjectRpc({}, "p1")} />, { bridge });

    const fallbackPost = vi.fn();
    const fallbackFrame = { postMessage: fallbackPost } as unknown as MessageEventSource;
    registerSdkIframe(fallbackFrame, { projectId: "p1", container: "chat-card", sandboxOrigin: null });

    dispatchActionMessage(fallbackFrame, "null", {
      type: "spherse:action",
      action: "doesNotExist",
      requestId: "r-opaque",
      params: {},
    });

    expect(fallbackPost).toHaveBeenCalledWith(
      {
        type: "spherse:response",
        requestId: "r-opaque",
        ok: false,
        data: { error: "unknown_action" },
      },
      "*",
    );

    const sandboxPost = vi.fn();
    const sandboxFrame = { postMessage: sandboxPost } as unknown as MessageEventSource;
    registerSdkIframe(sandboxFrame, {
      projectId: "p1",
      container: "home",
      sandboxOrigin: "https://sandbox.spherse.org",
    });

    dispatchActionMessage(sandboxFrame, "null", {
      type: "spherse:action",
      action: "doesNotExist",
      requestId: "r-wrong-origin",
      params: {},
    });
    expect(sandboxPost).not.toHaveBeenCalled();

    unregisterSdkIframe(fallbackFrame);
    unregisterSdkIframe(sandboxFrame);
  });

  it("responds with rate_limited when a frame exhausts its action quota", () => {
    const bridge = createMockHostBridge({ surface: "desktop" });
    renderWithProviders(<ListenerHarness projectId="p1" rpc={createMockProjectRpc({}, "p1")} />, { bridge });

    const postMessage = vi.fn();
    const frame = { postMessage } as unknown as MessageEventSource;
    registerSdkIframe(frame, { projectId: "p1", container: "home", sandboxOrigin: null });

    for (let i = 0; i < 30; i++) {
      dispatchActionMessage(frame, "null", {
        type: "spherse:action",
        action: "unfloatSession",
        params: {},
      });
    }

    postMessage.mockClear();
    dispatchActionMessage(frame, "null", {
      type: "spherse:action",
      action: "sendMessage",
      requestId: "r-limit",
      params: { sessionId: "s1", message: "hi" },
    });

    expect(postMessage).toHaveBeenCalledWith(
      {
        type: "spherse:response",
        requestId: "r-limit",
        ok: false,
        data: { error: "rate_limited" },
      },
      "*",
    );

    unregisterSdkIframe(frame);
  });
});
