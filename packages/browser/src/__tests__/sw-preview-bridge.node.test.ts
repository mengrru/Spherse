import { describe, expect, it, vi } from "vitest";
import {
  forwardPreviewRequestToClient,
  SW_PREVIEW_REQUEST_TYPE,
  type SwClientsLike,
  type SwPreviewResponseMessage,
  type SwWindowClient,
} from "../sw/preview-channel.js";
import {
  createSwPreviewBridge,
  type SwMessageContainerLike,
} from "../client/sw-preview-bridge.js";

function createFakeContainer(controller: unknown = null): SwMessageContainerLike & {
  controller: unknown;
  readonly startMessages: ReturnType<typeof vi.fn>;
  dispatch(data: unknown, ports: MessagePort[], source?: unknown): void;
  listenerCount(): number;
} {
  const listeners = new Set<(ev: MessageEvent) => void>();
  const startMessages = vi.fn();
  return {
    controller,
    startMessages,
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
    dispatch(data, ports, source) {
      const event = { data, ports, source: source ?? null } as unknown as MessageEvent;
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
    listenerCount() {
      return listeners.size;
    },
  };
}

function makeClient(
  id: string,
  handler: (msg: unknown, port: MessagePort) => void,
  opts: Partial<SwWindowClient> = {},
): SwWindowClient {
  return {
    id,
    type: "window",
    frameType: "top-level",
    focused: false,
    visibilityState: "hidden",
    ...opts,
    postMessage(message, transfer) {
      const port = transfer?.[0] as MessagePort;
      handler(message, port);
    },
  };
}

function makeClients(list: readonly SwWindowClient[]): SwClientsLike {
  return {
    async get(id) {
      return list.find((c) => c.id === id);
    },
    async matchAll() {
      return list;
    },
  };
}

describe("sw preview channel & bridge", () => {
  it("filters by scopeUrl, excludes nested iframes, prefers direct clientId, and falls back across retryable tabs", async () => {
    const landingCalls = vi.fn();
    const otherAppCalls = vi.fn();
    const nestedCalls = vi.fn();
    const blockedCalls = vi.fn();
    const activeCalls = vi.fn();

    const landingTab = makeClient(
      "landing",
      () => {
        landingCalls();
      },
      { url: "https://spherse.mengru.work/", focused: true, visibilityState: "visible" },
    );
    const otherPrefixTab = makeClient(
      "other-prefix",
      () => {
        otherAppCalls();
      },
      { url: "https://spherse.mengru.work/dev/browser-other/", focused: true, visibilityState: "visible" },
    );
    const nestedIframe = makeClient(
      "nested-1",
      () => {
        nestedCalls();
      },
      {
        url: "https://spherse.mengru.work/dev/browser/",
        frameType: "nested",
        focused: true,
        visibilityState: "visible",
      },
    );
    const blockedTab = makeClient(
      "tab-blocked",
      (_msg, port) => {
        blockedCalls();
        port.postMessage({
          ok: false,
          status: 503,
          message: "inactive",
          retryable: true,
        } satisfies SwPreviewResponseMessage);
        port.close();
      },
      { url: "https://spherse.mengru.work/dev/browser/#/gate", focused: true, visibilityState: "visible" },
    );
    const activeTab = makeClient(
      "tab-active",
      (_msg, port) => {
        activeCalls();
        const body = new TextEncoder().encode("svg-ok").buffer;
        port.postMessage(
          {
            ok: true,
            status: 200,
            headers: { "Content-Type": "image/svg+xml" },
            body,
          } satisfies SwPreviewResponseMessage,
          [body],
        );
        port.close();
      },
      { url: "https://spherse.mengru.work/dev/browser#/project/p1", focused: false, visibilityState: "hidden" },
    );

    const clients = makeClients([landingTab, otherPrefixTab, nestedIframe, blockedTab, activeTab]);
    const res = await forwardPreviewRequestToClient(
      clients,
      "nested-1",
      {
        projectId: "p1",
        rawRelPath: "icon.svg",
        options: { urlEncoded: true },
      },
      { scopeUrl: "https://spherse.mengru.work/dev/browser/" },
    );

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("svg-ok");
    expect(landingCalls).not.toHaveBeenCalled();
    expect(otherAppCalls).not.toHaveBeenCalled();
    expect(nestedCalls).not.toHaveBeenCalled();
    expect(blockedCalls).toHaveBeenCalledTimes(1);
    expect(activeCalls).toHaveBeenCalledTimes(1);

    const directCalls = vi.fn();
    const focusedOtherCalls = vi.fn();
    const directClient = makeClient(
      "direct-bg",
      (_msg, port) => {
        directCalls();
        const body = new TextEncoder().encode("direct").buffer;
        port.postMessage(
          { ok: true, status: 200, headers: { "Content-Type": "text/plain" }, body } satisfies SwPreviewResponseMessage,
          [body],
        );
        port.close();
      },
      { focused: false, visibilityState: "hidden" },
    );
    const focusedOther = makeClient(
      "focused-other",
      () => {
        focusedOtherCalls();
      },
      { focused: true, visibilityState: "visible" },
    );
    const directRes = await forwardPreviewRequestToClient(
      makeClients([focusedOther, directClient]),
      "direct-bg",
      { projectId: "p1", rawRelPath: "a.txt", options: { urlEncoded: true } },
    );
    expect(await directRes.text()).toBe("direct");
    expect(directCalls).toHaveBeenCalledTimes(1);
    expect(focusedOtherCalls).not.toHaveBeenCalled();
  });

  it("handles 206 ranges, 304 null bodies, postMessage throws, non-retryable short-circuit, invalid status, timeout, and abort", async () => {
    const emptyRes = await forwardPreviewRequestToClient(makeClients([]), "", {
      projectId: "p1",
      rawRelPath: "a.png",
      options: { urlEncoded: true },
    });
    expect(emptyRes.status).toBe(503);

    const rangeClient = makeClient("tab-range", (msg, port) => {
      expect((msg as { options: { range?: string } }).options.range).toBe("bytes=0-3");
      const body = new Uint8Array([1, 2, 3, 4]).buffer;
      port.postMessage(
        {
          ok: true,
          status: 206,
          headers: { "Content-Type": "video/mp4", "Content-Range": "bytes 0-3/10" },
          body,
        } satisfies SwPreviewResponseMessage,
        [body],
      );
      port.close();
    });
    const res206 = await forwardPreviewRequestToClient(makeClients([rangeClient]), "tab-range", {
      projectId: "p1",
      rawRelPath: "clip.mp4",
      options: { range: "bytes=0-3", urlEncoded: true },
    });
    expect(res206.status).toBe(206);
    expect(res206.headers.get("content-range")).toBe("bytes 0-3/10");
    expect((await res206.arrayBuffer()).byteLength).toBe(4);

    const notModifiedClient = makeClient("tab-304", (_msg, port) => {
      port.postMessage({
        ok: true,
        status: 304,
        headers: { ETag: '"1-2"', "Cache-Control": "no-cache" },
        body: new ArrayBuffer(0),
      } satisfies SwPreviewResponseMessage);
      port.close();
    });
    const res304 = await forwardPreviewRequestToClient(makeClients([notModifiedClient]), "tab-304", {
      projectId: "p1",
      rawRelPath: "a.png",
      options: { ifNoneMatch: '"1-2"', urlEncoded: true },
    });
    expect(res304.status).toBe(304);
    expect(res304.body).toBeNull();

    const throwingClient: SwWindowClient = {
      id: "tab-throw",
      type: "window",
      frameType: "top-level",
      focused: true,
      postMessage() {
        throw new Error("detached");
      },
    };
    const resAfterThrow = await forwardPreviewRequestToClient(
      makeClients([throwingClient, rangeClient]),
      "tab-throw",
      { projectId: "p1", rawRelPath: "clip.mp4", options: { range: "bytes=0-3", urlEncoded: true } },
    );
    expect(resAfterThrow.status).toBe(206);

    const secondCandidateCalls = vi.fn();
    const fatalClient = makeClient("tab-fatal", (_msg, port) => {
      port.postMessage({
        ok: false,
        status: 503,
        message: "worker unavailable",
      } satisfies SwPreviewResponseMessage);
      port.close();
    });
    const backupClient = makeClient("tab-backup", () => {
      secondCandidateCalls();
    });
    const fatalRes = await forwardPreviewRequestToClient(
      makeClients([fatalClient, backupClient]),
      "tab-fatal",
      { projectId: "p1", rawRelPath: "a.png", options: { urlEncoded: true } },
    );
    expect(fatalRes.status).toBe(503);
    expect(secondCandidateCalls).not.toHaveBeenCalled();

    const badStatusClient = makeClient("tab-bad-status", (_msg, port) => {
      port.postMessage({
        ok: true,
        status: 999,
        headers: {},
        body: new ArrayBuffer(0),
      } satisfies SwPreviewResponseMessage);
      port.close();
    });
    const badStatusRes = await forwardPreviewRequestToClient(
      makeClients([badStatusClient]),
      "tab-bad-status",
      { projectId: "p1", rawRelPath: "a.png", options: { urlEncoded: true } },
    );
    expect(badStatusRes.status).toBe(503);

    const silentClient = makeClient("tab-hang", () => {});
    const timedOut = await forwardPreviewRequestToClient(
      makeClients([silentClient]),
      "tab-hang",
      { projectId: "p1", rawRelPath: "a.png", options: { urlEncoded: true } },
      { timeoutMs: 30 },
    );
    expect(timedOut.status).toBe(503);

    const ac = new AbortController();
    const pendingAbort = forwardPreviewRequestToClient(
      makeClients([silentClient]),
      "tab-hang",
      { projectId: "p1", rawRelPath: "a.png", options: { urlEncoded: true } },
      { signal: ac.signal, timeoutMs: 5_000 },
    );
    ac.abort();
    expect((await pendingAbort).status).toBe(503);
  });

  it("bridges booting/active/inactive/disposed states, controller mismatch, and in-flight takeover rejection", async () => {
    const controller = { id: "sw-v1" };
    const container = createFakeContainer(controller);
    const readPreview = vi.fn(async () => ({
      status: 200,
      contentType: "text/css",
      headers: { "Content-Type": "text/css" },
      body: new TextEncoder().encode("body{}").buffer,
    }));

    const bridge = createSwPreviewBridge(readPreview, container);
    expect(container.startMessages).toHaveBeenCalledTimes(1);
    expect(container.listenerCount()).toBe(1);

    const sendThroughBridge = (projectId: string, rawRelPath: string, source: unknown = controller) =>
      new Promise<SwPreviewResponseMessage>((resolve) => {
        const ch = new MessageChannel();
        ch.port1.onmessage = (ev) => {
          ch.port1.close();
          resolve(ev.data as SwPreviewResponseMessage);
        };
        container.dispatch(
          {
            type: SW_PREVIEW_REQUEST_TYPE,
            projectId,
            rawRelPath,
            options: { urlEncoded: true },
          },
          [ch.port2],
          source,
        );
      });

    const mismatchReply = await sendThroughBridge("p1", "a.png", { id: "sw-v2" });
    expect(mismatchReply).toEqual({
      ok: false,
      status: 503,
      message: "Preview gateway controller mismatch",
      retryable: true,
    });

    const whileBooting = sendThroughBridge("p1", ".spherse/theme.css");
    expect(readPreview).not.toHaveBeenCalled();

    bridge.activate();
    const activeReply = await whileBooting;
    expect(activeReply.ok).toBe(true);
    if (activeReply.ok) {
      expect(activeReply.status).toBe(200);
      expect(new TextDecoder().decode(activeReply.body)).toBe("body{}");
    }
    expect(readPreview).toHaveBeenCalledTimes(1);

    let rejectInflight!: (err: Error) => void;
    readPreview.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectInflight = reject;
        }),
    );
    const inflightTakeover = sendThroughBridge("p1", "a.png");
    bridge.deactivate();
    rejectInflight(new Error("worker shut down"));
    expect(await inflightTakeover).toEqual({
      ok: false,
      status: 503,
      message: "Preview gateway inactive in this window",
      retryable: true,
    });

    const bootingContainer = createFakeContainer();
    const bootingBridge = createSwPreviewBridge(readPreview, bootingContainer);
    const queuedBeforeDeactivate = new Promise<SwPreviewResponseMessage>((resolve) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = (ev) => {
        ch.port1.close();
        resolve(ev.data as SwPreviewResponseMessage);
      };
      bootingContainer.dispatch(
        {
          type: SW_PREVIEW_REQUEST_TYPE,
          projectId: "p1",
          rawRelPath: "a.png",
          options: { urlEncoded: true },
        },
        [ch.port2],
      );
    });
    bootingBridge.deactivate();
    expect(await queuedBeforeDeactivate).toEqual({
      ok: false,
      status: 503,
      message: "Preview gateway inactive in this window",
      retryable: true,
    });
    bootingBridge.dispose();

    bridge.dispose();
    expect(container.listenerCount()).toBe(0);
  });

  it("wires forwardPreviewRequestToClient end-to-end across inactive and active createSwPreviewBridge instances", async () => {
    const inactiveContainer = createFakeContainer();
    const activeContainer = createFakeContainer();
    const inactiveBridge = createSwPreviewBridge(vi.fn(), inactiveContainer);
    inactiveBridge.deactivate();

    const activeBridge = createSwPreviewBridge(async (_projectId, relPath) => ({
      status: 200,
      contentType: "image/svg+xml",
      headers: { "Content-Type": "image/svg+xml" },
      body: new TextEncoder().encode(`served:${relPath}`).buffer,
    }), activeContainer);
    activeBridge.activate();

    const clients = makeClients([
      makeClient(
        "tab-inactive",
        (msg, port) => inactiveContainer.dispatch(msg, [port]),
        { url: "https://app.test/browser/", focused: true, visibilityState: "visible" },
      ),
      makeClient(
        "tab-active",
        (msg, port) => activeContainer.dispatch(msg, [port]),
        { url: "https://app.test/browser/#/project/p1", focused: false, visibilityState: "hidden" },
      ),
    ]);

    const res = await forwardPreviewRequestToClient(
      clients,
      "tab-inactive",
      { projectId: "p1", rawRelPath: "logo.svg", options: { urlEncoded: true } },
      { scopeUrl: "https://app.test/browser/" },
    );

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("served:logo.svg");

    const headRes = await forwardPreviewRequestToClient(
      clients,
      "tab-active",
      { projectId: "p1", rawRelPath: "clip.webm", options: { urlEncoded: true, head: true } },
      { scopeUrl: "https://app.test/browser/" },
    );
    expect(headRes.status).toBe(200);
    expect(await headRes.text()).toBe("");

    const headUnavailable = await forwardPreviewRequestToClient(
      makeClients([]),
      "missing",
      { projectId: "p1", rawRelPath: "clip.webm", options: { urlEncoded: true, head: true } },
    );
    expect(headUnavailable.status).toBe(503);
    expect(await headUnavailable.text()).toBe("");

    inactiveBridge.dispose();
    activeBridge.dispose();
  });
});
