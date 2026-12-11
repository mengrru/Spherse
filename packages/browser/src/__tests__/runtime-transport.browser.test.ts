import { afterEach, describe, expect, it, vi } from "vitest";
import { RpcSharedWorkerTransport, RuntimeWorker } from "../client/runtime-transport.js";

const READY_SIGNAL = "spherse-worker-ready";
const ERROR_SIGNAL = "spherse-worker-error";

interface FakePort {
  postMessage: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  emit(data: unknown): void;
  triggerError(message: string): void;
}

const activeRuntimes: RuntimeWorker[] = [];

function createIsolatedTransport(): RpcSharedWorkerTransport {
  const runtime = new RuntimeWorker();
  activeRuntimes.push(runtime);
  return new RpcSharedWorkerTransport(runtime);
}

function installFakeWorker(): FakePort {
  const listeners = new Set<(ev: MessageEvent) => void>();
  let onerror: ((event: ErrorEvent) => void) | null = null;
  const port = {
    postMessage: vi.fn(),
    start: vi.fn(),
    close: vi.fn(),
    addEventListener: (_type: string, listener: (ev: MessageEvent) => void) => {
      listeners.add(listener);
    },
  };
  class FakeSharedWorker {
    set onerror(fn: ((event: ErrorEvent) => void) | null) {
      onerror = fn;
    }
    get onerror() {
      return onerror;
    }
    port = port;
  }
  vi.stubGlobal("SharedWorker", FakeSharedWorker);
  return {
    postMessage: port.postMessage,
    close: port.close,
    emit: (data) => {
      for (const listener of [...listeners]) listener({ data } as MessageEvent);
    },
    triggerError: (message) => {
      onerror?.({ message } as ErrorEvent);
    },
  };
}

function installFakeDedicatedWorker(): FakePort {
  const listeners = new Set<(ev: MessageEvent) => void>();
  let onerror: ((event: ErrorEvent) => void) | null = null;
  const postMessage = vi.fn();
  const terminate = vi.fn();
  class FakeWorker {
    postMessage = postMessage;
    terminate = terminate;
    addEventListener(_type: string, listener: (ev: MessageEvent) => void) {
      listeners.add(listener);
    }
    set onerror(fn: ((event: ErrorEvent) => void) | null) {
      onerror = fn;
    }
    get onerror() {
      return onerror;
    }
  }
  vi.stubGlobal("Worker", FakeWorker);
  return {
    postMessage,
    close: terminate,
    emit: (data) => {
      for (const listener of [...listeners]) listener({ data } as MessageEvent);
    },
    triggerError: (message) => {
      onerror?.({ message } as ErrorEvent);
    },
  };
}

async function connectTransport(): Promise<{ transport: RpcSharedWorkerTransport; port: FakePort }> {
  const port = installFakeWorker();
  const transport = createIsolatedTransport();
  const connected = transport.connect();
  port.emit({ type: READY_SIGNAL });
  await connected;
  return { transport, port };
}

const closeFrames = (port: FakePort): unknown[][] =>
  port.postMessage.mock.calls.filter(([frame]) => (frame as { type?: unknown } | undefined)?.type === "close");

describe("RpcSharedWorkerTransport page lifecycle", () => {
  afterEach(() => {
    for (const runtime of activeRuntimes.splice(0)) runtime.dispose();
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

describe("RpcSharedWorkerTransport fallback and error recovery", () => {
  afterEach(() => {
    for (const runtime of activeRuntimes.splice(0)) runtime.dispose();
    vi.unstubAllGlobals();
  });

  it("falls back to DedicatedWorker when SharedWorker is unavailable", async () => {
    vi.stubGlobal("SharedWorker", undefined);
    const dedicated = installFakeDedicatedWorker();
    const transport = createIsolatedTransport();

    const connected = transport.connect();
    dedicated.emit({ type: READY_SIGNAL });
    await connected;

    transport.send({ type: "ping" });
    expect(dedicated.postMessage).toHaveBeenCalledWith({ type: "ping" });
  });

  it("falls back to DedicatedWorker when SharedWorker constructor throws", async () => {
    vi.stubGlobal(
      "SharedWorker",
      class BrokenSharedWorker {
        constructor() {
          throw new Error("SharedWorker blocked");
        }
      },
    );
    const dedicated = installFakeDedicatedWorker();
    const transport = createIsolatedTransport();

    const connected = transport.connect();
    dedicated.emit({ type: READY_SIGNAL });
    await connected;

    transport.send({ type: "ping" });
    expect(dedicated.postMessage).toHaveBeenCalledWith({ type: "ping" });
  });

  it("rejects fast on worker init error and resets so retry can connect", async () => {
    const firstPort = installFakeWorker();
    const transport = createIsolatedTransport();

    const firstAttempt = transport.connect();
    firstPort.emit({ type: ERROR_SIGNAL, message: "OPFS unavailable" });
    await expect(firstAttempt).rejects.toThrow("spherse runtime worker init failed: OPFS unavailable");
    expect(firstPort.close).toHaveBeenCalledTimes(1);

    const secondPort = installFakeWorker();
    const secondAttempt = transport.connect();
    secondPort.emit({ type: READY_SIGNAL });
    await expect(secondAttempt).resolves.toBeUndefined();
  });

  it("returns a rejected promise instead of throwing synchronously when no worker API exists", async () => {
    vi.stubGlobal("SharedWorker", undefined);
    vi.stubGlobal("Worker", undefined);
    const transport = createIsolatedTransport();

    await expect(transport.connect()).rejects.toThrow("Web Workers are not supported");
  });

  it("notifies closed listeners and resets endpoint on post-boot worker error", async () => {
    const firstPort = installFakeWorker();
    const transport = createIsolatedTransport();
    const onClosed = vi.fn();
    transport.onClosed(onClosed);

    const first = transport.connect();
    firstPort.emit({ type: READY_SIGNAL });
    await first;

    firstPort.triggerError("worker crashed");
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(firstPort.close).toHaveBeenCalledTimes(1);

    const secondPort = installFakeWorker();
    const second = transport.connect();
    secondPort.emit({ type: READY_SIGNAL });
    await expect(second).resolves.toBeUndefined();
  });

  it("rejects on boot timeout and resets state for a subsequent connection", async () => {
    vi.useFakeTimers();
    try {
      const firstPort = installFakeWorker();
      const transport = createIsolatedTransport();

      const first = transport.connect();
      const rejection = expect(first).rejects.toThrow("spherse runtime worker boot timeout");
      await vi.advanceTimersByTimeAsync(30_000);
      await rejection;
      expect(firstPort.close).toHaveBeenCalledTimes(1);

      const secondPort = installFakeWorker();
      const second = transport.connect();
      secondPort.emit({ type: READY_SIGNAL });
      await expect(second).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
