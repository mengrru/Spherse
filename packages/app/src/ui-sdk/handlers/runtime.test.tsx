import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { createMockHostBridge } from "../../test/host-bridge";
import { renderWithProviders } from "../../test/render";
import { createMockProjectRpc } from "../../test/rpc";
import { registerSdkIframe, unregisterSdkIframe } from "../iframe-registry";
import { useSpherseMessageListener } from "../use-spherse-message-listener";
import "./runtime";

function Harness() {
  useSpherseMessageListener("p1", createMockProjectRpc({}, "p1"));
  return null;
}

describe("runtime.get action", () => {
  afterEach(() => {
    cleanup();
  });

  it("returns registered HtmlCard runtime and returns null for non-card containers", () => {
    renderWithProviders(<Harness />, {
      bridge: createMockHostBridge({ surface: "desktop" }),
    });

    const cardPost = vi.fn();
    const cardFrame = { postMessage: cardPost } as unknown as MessageEventSource;
    registerSdkIframe(cardFrame, {
      projectId: "p1",
      container: "chat-card",
      sandboxOrigin: null,
      runtime: { sessionId: "s1", agentId: "a1", projectId: "p1" },
    });

    const homePost = vi.fn();
    const homeFrame = { postMessage: homePost } as unknown as MessageEventSource;
    registerSdkIframe(homeFrame, {
      projectId: "p1",
      container: "home",
      sandboxOrigin: null,
    });

    try {
      const cardEvent = new MessageEvent("message", {
        origin: "null",
        data: { type: "spherse:action", action: "runtime.get", requestId: "req-card", params: {} },
      });
      Object.defineProperty(cardEvent, "source", { value: cardFrame, configurable: true });
      window.dispatchEvent(cardEvent);

      expect(cardPost).toHaveBeenCalledWith(
        {
          type: "spherse:response",
          requestId: "req-card",
          ok: true,
          data: { sessionId: "s1", agentId: "a1", projectId: "p1" },
        },
        "*",
      );

      const homeEvent = new MessageEvent("message", {
        origin: "null",
        data: { type: "spherse:action", action: "runtime.get", requestId: "req-home", params: {} },
      });
      Object.defineProperty(homeEvent, "source", { value: homeFrame, configurable: true });
      window.dispatchEvent(homeEvent);

      expect(homePost).toHaveBeenCalledWith(
        {
          type: "spherse:response",
          requestId: "req-home",
          ok: true,
          data: null,
        },
        "*",
      );
    } finally {
      unregisterSdkIframe(cardFrame);
      unregisterSdkIframe(homeFrame);
    }
  });
});
