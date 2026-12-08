import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HostBridgeProvider } from "../context/host-bridge-context";
import type { HostBridge, PreviewResourceResult, PreviewSandboxHostApi } from "../lib/host-bridge";
import { registerSdkIframe, unregisterSdkIframe } from "./iframe-registry";
import { usePreviewFetchBridge } from "./use-preview-fetch-bridge";

function Harness({ projectId }: { projectId: string }) {
  usePreviewFetchBridge(projectId);
  return null;
}

function makeBridge(sandbox: PreviewSandboxHostApi): HostBridge {
  return {
    surface: "browser",
    previewSandbox: sandbox,
  } as unknown as HostBridge;
}

describe("usePreviewFetchBridge", () => {
  it("resolves paths against authoritative entry.baseDir and rejects unregistered or cross-project frames", async () => {
    const readPreviewResource = vi.fn(
      async (): Promise<PreviewResourceResult> => ({
        status: 200,
        contentType: "application/json",
        body: new TextEncoder().encode('{"ok":true}').buffer,
      }),
    );
    const sandbox: PreviewSandboxHostApi = {
      sandboxOrigin: null,
      getActiveSandboxOrigin: () => null,
      ensureReady: async () => false,
      getFileFrameUrl: () => null,
      registerCard: () => null,
      readPreviewResource,
    };

    const validSource = { postMessage: vi.fn() };
    const unregisteredSource = { postMessage: vi.fn() };
    const otherProjectSource = { postMessage: vi.fn() };
    registerSdkIframe(validSource as unknown as MessageEventSource, {
      projectId: "p1",
      baseDir: "cards/sub/",
    });
    registerSdkIframe(otherProjectSource as unknown as MessageEventSource, {
      projectId: "p2",
      baseDir: "cards/",
    });

    try {
      render(
        <HostBridgeProvider bridge={makeBridge(sandbox)}>
          <Harness projectId="p1" />
        </HostBridgeProvider>,
      );

      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "null",
          source: unregisteredSource as unknown as MessageEventSource,
          data: { type: "spherse:preview-fetch", requestId: "r-unreg", path: "./data.json" },
        }),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "null",
          source: otherProjectSource as unknown as MessageEventSource,
          data: { type: "spherse:preview-fetch", requestId: "r-other", path: "./data.json" },
        }),
      );
      expect(readPreviewResource).not.toHaveBeenCalled();

      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "null",
          source: validSource as unknown as MessageEventSource,
          data: { type: "spherse:preview-fetch", requestId: "r-ok", path: "./data.json" },
        }),
      );

      await vi.waitFor(() => {
        expect(validSource.postMessage).toHaveBeenCalled();
      });
      expect(readPreviewResource).toHaveBeenCalledWith("p1", "cards/sub/data.json", { range: null });
      expect(validSource.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "spherse:preview-fetch-response",
          requestId: "r-ok",
          ok: true,
          status: 200,
        }),
        "*",
        expect.any(Array),
      );
    } finally {
      unregisterSdkIframe(validSource as unknown as MessageEventSource);
      unregisterSdkIframe(otherProjectSource as unknown as MessageEventSource);
    }
  });

  it("enforces 32 concurrent in-flight limit per frame", () => {
    const resolvers: Array<() => void> = [];
    const readPreviewResource = vi.fn(
      () =>
        new Promise<PreviewResourceResult>((resolve) => {
          resolvers.push(() =>
            resolve({ status: 200, contentType: "text/plain", body: new ArrayBuffer(0) }),
          );
        }),
    );
    const sandbox: PreviewSandboxHostApi = {
      sandboxOrigin: null,
      getActiveSandboxOrigin: () => null,
      ensureReady: async () => false,
      getFileFrameUrl: () => null,
      registerCard: () => null,
      readPreviewResource,
    };

    const source = { postMessage: vi.fn() };
    registerSdkIframe(source as unknown as MessageEventSource, { projectId: "p1", baseDir: "" });
    try {
      render(
        <HostBridgeProvider bridge={makeBridge(sandbox)}>
          <Harness projectId="p1" />
        </HostBridgeProvider>,
      );

      for (let i = 0; i < 32; i += 1) {
        window.dispatchEvent(
          new MessageEvent("message", {
            origin: "null",
            source: source as unknown as MessageEventSource,
            data: { type: "spherse:preview-fetch", requestId: `r-${i}`, path: "./a.txt" },
          }),
        );
      }
      expect(readPreviewResource).toHaveBeenCalledTimes(32);

      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "null",
          source: source as unknown as MessageEventSource,
          data: { type: "spherse:preview-fetch", requestId: "r-33", path: "./a.txt" },
        }),
      );
      expect(readPreviewResource).toHaveBeenCalledTimes(32);
      expect(source.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "spherse:preview-fetch-response",
          requestId: "r-33",
          ok: false,
          status: 429,
        }),
        "*",
      );
    } finally {
      for (const resolve of resolvers) resolve();
      unregisterSdkIframe(source as unknown as MessageEventSource);
    }
  });
});
