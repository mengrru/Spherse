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

function createFakeContainer(): SwMessageContainerLike & {
  readonly startMessages: ReturnType<typeof vi.fn>;
  dispatch(data: unknown, ports: MessagePort[], source?: unknown): void;
  listenerCount(): number;
} {
  const listeners = new Set<(ev: MessageEvent) => void>();
  const startMessages = vi.fn();
  return {
    controller: null,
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
  it("routes by clientId first, excludes nested iframes, and falls back across retryable inactive tabs", async () => {
    const nestedCalls = vi.fn();
    const blockedCalls = vi.fn();
    const activeCalls = vi.fn();

    const nestedIframe = makeClient(
      "nested-1",
      () => {
        nestedCalls();
      },
      { frameType: "nested", focused: true, visibilityState: "visible" },
    );
    const blockedTab = makeClient(
      "tab-blocked",
      (_msg, port) => {
        blockedCalls();
        const reply: SwPreviewResponseMessage = {
          ok: false,
          status: 503,
          message: "inactive",
          retryable: true,
        };
        port.postMessage(reply);
        port.close();
      },
      { focused: true, visibilityState: "visible" },
    );
    const activeTab = makeClient(
      "tab-active",
      (_msg, port) => {
        activeCalls();
        const body = new TextEncoder().encode("svg-ok").buffer;
        const reply: SwPreviewResponseMessage = {
          ok: true,
          status: 200,
          headers: { "Content-Type": "image/svg+xml" },
          body,
        };
        port.postMessage(reply, [body]);
        port.close();
      },
      { focused: false, visibilityState: "hidden" },
    );

    const clients = makeClients([nestedIframe, blockedTab, activeTab]);
    const res = await forwardPreviewRequestToClient(clients, "nested-1", {
      projectId: "p1",
      rawRelPath: "icon.svg",
      options: { urlEncoded: true },
    });

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("svg-ok");
    expect(nestedCalls).not.toHaveBeenCalled();
    expect(blockedCalls).toHaveBeenCalledTimes(1);
    expect(activeCalls).toHaveBeenCalledTimes(1);
  });

  it("returns 304 with null body and 503 when no clients exist, timed out, or aborted", async () => {
    const emptyRes = await forwardPreviewRequestToClient(makeClients([]), "", {
      projectId: "p1",
      rawRelPath: "a.png",
      options: { urlEncoded: true },
    });
    expect(emptyRes.status).toBe(503);

    const notModifiedClient = makeClient("tab-1", (_msg, port) => {
      port.postMessage({
        ok: true,
        status: 304,
        headers: { ETag: '"1-2"', "Cache-Control": "no-cache" },
        body: new ArrayBuffer(0),
      } satisfies SwPreviewResponseMessage);
      port.close();
    });
    const res304 = await forwardPreviewRequestToClient(makeClients([notModifiedClient]), "tab-1", {
      projectId: "p1",
      rawRelPath: "a.png",
      options: { ifNoneMatch: '"1-2"', urlEncoded: true },
    });
    expect(res304.status).toBe(304);
    expect(res304.body).toBeNull();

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
    const aborted = await pendingAbort;
    expect(aborted.status).toBe(503);
  });

  it("bridges booting -> active -> inactive -> disposed states and calls startMessages()", async () => {
    const container = createFakeContainer();
    const readPreview = vi.fn(async () => ({
      status: 200,
      contentType: "text/css",
      headers: { "Content-Type": "text/css" },
      body: new TextEncoder().encode("body{}").buffer,
    }));

    const bridge = createSwPreviewBridge(readPreview, container);
    expect(container.startMessages).toHaveBeenCalledTimes(1);
    expect(container.listenerCount()).toBe(1);

    const sendThroughBridge = (projectId: string, rawRelPath: string) =>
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
        );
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

    readPreview.mockRejectedValueOnce(new Error("worker suspended"));
    const failedReply = await sendThroughBridge("p1", "a.png");
    expect(failedReply).toEqual({
      ok: false,
      status: 503,
      message: "Preview gateway temporarily unavailable",
    });

    bridge.deactivate();
    const inactiveReply = await sendThroughBridge("p1", "a.png");
    expect(inactiveReply).toEqual({
      ok: false,
      status: 503,
      message: "Preview gateway inactive in this window",
      retryable: true,
    });

    bridge.dispose();
    expect(container.listenerCount()).toBe(0);
  });
});
