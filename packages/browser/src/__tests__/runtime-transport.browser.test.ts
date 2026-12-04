import { afterEach, describe, expect, it, vi } from "vitest";
import type { RpcSharedWorkerTransport } from "../client/runtime-transport.js";

const READY_SIGNAL = "spherse-worker-ready";

interface FakePort {
  postMessage: ReturnType<typeof vi.fn>;
  emit(data: unknown): void;
}

function installFakeWorker(): FakePort {
  const listeners = new Set<(ev: MessageEvent) => void>();
  const port = {
    postMessage: vi.fn(),
    start: vi.fn(),
    addEventListener: (_type: string, listener: (ev: MessageEvent) => void) => {
      listeners.add(listener);
    },
  };
  class FakeSharedWorker {
    onerror: ((event: ErrorEvent) => void) | null = null;
    port = port;
  }
  vi.stubGlobal("SharedWorker", FakeSharedWorker);
  return {
    postMessage: port.postMessage,
    emit: (data) => {
      for (const listener of [...listeners]) listener({ data } as MessageEvent);
    },
  };
}

async function connectTransport(): Promise<{ transport: RpcSharedWorkerTransport; port: FakePort }> {
  vi.resetModules();
  const { RpcSharedWorkerTransport } = await import("../client/runtime-transport.js");
  const transport = new RpcSharedWorkerTransport();
  const port = installFakeWorker();
  const connected = transport.connect();
  port.emit({ type: READY_SIGNAL });
  await connected;
  return { transport, port };
}

const closeFrames = (port: FakePort): unknown[][] =>
  port.postMessage.mock.calls.filter(([frame]) => (frame as { type?: unknown } | undefined)?.type === "close");

describe("RpcSharedWorkerTransport page lifecycle", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("tells the worker the connection is going away when the page is unloaded for good", async () => {
    const { port } = await connectTransport();

    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));

    expect(closeFrames(port)).toEqual([[{ type: "close" }]]);
  });

  it("keeps the connection when the page only enters the back/forward cache", async () => {
    const { port } = await connectTransport();

    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));

    expect(closeFrames(port)).toEqual([]);
  });

  it("does not end the shared connection when a client disposes", async () => {
    const { transport, port } = await connectTransport();

    transport.close();

    expect(closeFrames(port)).toEqual([]);
  });
});
