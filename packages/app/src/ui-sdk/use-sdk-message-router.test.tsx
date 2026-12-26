import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { ProjectProvider } from "../context/project-context";
import { createMockHostBridge } from "../test/host-bridge";
import { renderWithProviders } from "../test/render";
import { createMockProjectRpc, createMockResourceClient } from "../test/rpc";
import { registerSdkIframe, unregisterSdkIframe } from "./iframe-registry";
import { UiSdkBridge } from "./UiSdkBridge";
import "./index";

vi.mock("../lib/use-connection", () => ({
  useProjectRpc: () => createMockProjectRpc({}, "p1"),
  useResourceClient: () => createMockResourceClient(),
}));

describe("UiSdkBridge single message router", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("registers a single window message listener and routes action, event, and preview-fetch messages", async () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    const readPreviewResource = vi.fn(async () => ({
      status: 200,
      contentType: "text/plain",
      body: new TextEncoder().encode("ok").buffer,
    }));
    const bridge = createMockHostBridge({
      surface: "browser",
      previewSandbox: {
        sandboxOrigin: null,
        getActiveSandboxOrigin: () => null,
        ensureReady: vi.fn(async () => false),
        getFileFrameUrl: vi.fn(() => null),
        registerCard: vi.fn(() => null),
        readPreviewResource,
      },
    });

    const view = renderWithProviders(
      <ProjectProvider projectId="p1" projectRoot="/tmp/p1">
        <UiSdkBridge />
      </ProjectProvider>,
      { bridge, route: "/project/p1" },
    );

    const messageListeners = addSpy.mock.calls.filter(([type]) => type === "message");
    expect(messageListeners).toHaveLength(1);

    const postMessage = vi.fn();
    const frame = { postMessage } as unknown as MessageEventSource;
    registerSdkIframe(frame, { projectId: "p1", baseDir: "pages/", container: "home", sandboxOrigin: null });

    try {
      const actionEv = new MessageEvent("message", {
        origin: "null",
        data: { type: "spherse:action", action: "runtime.get", requestId: "r1", params: {} },
      });
      Object.defineProperty(actionEv, "source", { value: frame, configurable: true });
      window.dispatchEvent(actionEv);

      const subEv = new MessageEvent("message", {
        origin: "null",
        data: { type: "spherse:event-subscribe", subscriptionId: "sub1", event: "navigate" },
      });
      Object.defineProperty(subEv, "source", { value: frame, configurable: true });
      window.dispatchEvent(subEv);

      const fetchEv = new MessageEvent("message", {
        origin: "null",
        data: { type: "spherse:preview-fetch", requestId: "f1", path: "./a.txt" },
      });
      Object.defineProperty(fetchEv, "source", { value: frame, configurable: true });
      window.dispatchEvent(fetchEv);

      expect(postMessage).toHaveBeenCalledWith(
        { type: "spherse:response", requestId: "r1", ok: true, data: null },
        "*",
      );
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "spherse:event", event: "navigate", subscriptionId: "sub1" }),
        "*",
      );
      await vi.waitFor(() => {
        expect(readPreviewResource).toHaveBeenCalledWith("p1", "pages/a.txt", { range: null });
      });
    } finally {
      unregisterSdkIframe(frame);
      view.unmount();
    }
  });
});
