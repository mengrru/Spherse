import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserPreviewSandbox, type PreviewResourceReader } from "../sandbox/host-sandbox.js";
import type { OpfsPreviewResponse } from "../sandbox/opfs-preview.js";

describe("createBrowserPreviewSandbox", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("routes readPreviewResource through the injected Worker reader without touching navigator.storage", async () => {
    const getDirSpy = vi.spyOn(navigator.storage, "getDirectory");
    const readPreview = vi.fn<PreviewResourceReader>(async () => ({
      status: 200,
      contentType: "text/html",
      body: new TextEncoder().encode("<h1>worker</h1>").buffer,
      headers: { "Content-Type": "text/html" },
    }));

    const sandbox = createBrowserPreviewSandbox({
      readPreview,
      configOverride: {
        sandboxOrigin: "https://sandbox.example.test",
        sandboxBaseUrl: "https://sandbox.example.test/",
      },
    });

    const res = await sandbox.readPreviewResource("p1", "notes/hello world.html", {
      ifNoneMatch: '"1-2"',
    });

    expect(readPreview).toHaveBeenCalledWith("p1", "notes/hello world.html", {
      ifNoneMatch: '"1-2"',
    });
    expect(res.status).toBe(200);
    expect(new TextDecoder().decode(res.body)).toBe("<h1>worker</h1>");
    expect(getDirSpy).not.toHaveBeenCalled();
  });

  it("forwards urlEncoded: true on MessagePort requests and avoids transferring 0-byte 304 bodies", async () => {
    const getDirSpy = vi.spyOn(navigator.storage, "getDirectory");
    const readPreview = vi.fn<PreviewResourceReader>(async (_projectId, relPath): Promise<OpfsPreviewResponse> => {
      if (relPath === "cached.css") {
        return {
          status: 304,
          contentType: "text/css",
          body: new ArrayBuffer(0),
          headers: { ETag: '"10-1"' },
        };
      }
      return {
        status: 200,
        contentType: "text/html",
        body: new TextEncoder().encode("ok").buffer,
        headers: { "Content-Type": "text/html" },
      };
    });

    let capturedPort: MessagePort | null = null;
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === "iframe") {
        const fakeWindow = {
          postMessage: (_msg: unknown, _origin: string, transfer?: Transferable[]) => {
            capturedPort = (transfer?.[0] as MessagePort | undefined) ?? null;
          },
        };
        Object.defineProperty(el, "contentWindow", { value: fakeWindow, configurable: true });
      }
      return el;
    }) as typeof document.createElement);

    const sandbox = createBrowserPreviewSandbox({
      readPreview,
      configOverride: {
        sandboxOrigin: "https://sandbox.example.test",
        sandboxBaseUrl: "https://sandbox.example.test/",
      },
    });

    const readyPromise = sandbox.ensureReady();
    const iframe = document.querySelector('iframe[src*="bridge.html#hostId="]') as HTMLIFrameElement;
    expect(iframe).not.toBeNull();
    const hostId = new URL(iframe.src).hash.replace(/^#hostId=/, "");

    const dispatchFromBridge = (data: unknown) => {
      const event = new Event("message");
      Object.defineProperties(event, {
        origin: { value: "https://sandbox.example.test" },
        source: { value: iframe.contentWindow },
        data: { value: data },
      });
      window.dispatchEvent(event);
    };

    dispatchFromBridge({ type: "spherse:sandbox-bridge-ready", hostId });
    dispatchFromBridge({ type: "spherse:sandbox-port-ack", hostId });
    expect(await readyPromise).toBe(true);
    expect(capturedPort).not.toBeNull();

    const askPort = (payload: Record<string, unknown>) =>
      new Promise<{ id: string; status: number; body: ArrayBuffer }>((resolve) => {
        const onMsg = (ev: MessageEvent) => {
          if (ev.data?.id !== payload.id) return;
          capturedPort!.removeEventListener("message", onMsg);
          resolve(ev.data);
        };
        capturedPort!.addEventListener("message", onMsg);
        capturedPort!.start();
        capturedPort!.postMessage(payload);
      });

    const htmlReply = await askPort({
      id: "req-1",
      kind: "file",
      projectId: "p1",
      relPath: "notes%20dir/panel.html",
    });
    expect(htmlReply.status).toBe(200);
    expect(readPreview).toHaveBeenCalledWith("p1", "notes%20dir/panel.html", {
      range: null,
      ifNoneMatch: null,
      urlEncoded: true,
    });

    const cachedReply = await askPort({
      id: "req-2",
      kind: "file",
      projectId: "p1",
      relPath: "cached.css",
      ifNoneMatch: '"10-1"',
    });
    expect(cachedReply.status).toBe(304);
    expect(cachedReply.body.byteLength).toBe(0);

    const headReply = await askPort({
      id: "req-3",
      kind: "file",
      projectId: "p1",
      relPath: "clip.webm",
      head: true,
    });
    expect(headReply.status).toBe(200);
    expect(readPreview).toHaveBeenLastCalledWith("p1", "clip.webm", {
      range: null,
      ifNoneMatch: null,
      urlEncoded: true,
      head: true,
    });
    expect(getDirSpy).not.toHaveBeenCalled();

    iframe.remove();
    capturedPort!.close();
  });
});
