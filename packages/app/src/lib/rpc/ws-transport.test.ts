import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { RpcCloseInfo, RpcTransport } from "@spherse/rpc";
import {
  RPC_WS_FATAL_CLOSE_CODES,
  RPC_WS_MAX_RETRIES,
  RpcWsTransport,
} from "./ws-transport.js";
import {
  createMockWebSocket,
  openInstance,
  type MockWebSocketInstance,
} from "../../test/mock-web-socket.js";

const PING = JSON.stringify({ type: "ping" });
const PONG = JSON.stringify({ type: "pong" });

let mock: ReturnType<typeof createMockWebSocket>;
let transport: RpcWsTransport;

function lastInstance(): MockWebSocketInstance {
  const inst = mock.instances[mock.instances.length - 1];
  if (!inst) throw new Error("no websocket instance");
  return inst;
}

async function connectAndOpen(): Promise<void> {
  void transport.connect().catch(() => {});
  await vi.advanceTimersByTimeAsync(0);
  openInstance(lastInstance());
}

describe("RpcWsTransport probe", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mock = createMockWebSocket();
    vi.stubGlobal("WebSocket", mock.MockWebSocket);
    transport = new RpcWsTransport({ baseUrl: () => "http://x" });
  });

  afterEach(() => {
    transport.close();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("exposes probe as part of the transport surface", () => {
    expectTypeOf<RpcWsTransport>().toExtend<RpcTransport>();
    expectTypeOf(transport.probe).toBeFunction();
  });

  it("is a no-op while no socket is open", async () => {
    expect(() => transport.probe()).not.toThrow();
    void transport.connect().catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(() => transport.probe()).not.toThrow();
    expect(lastInstance().sent).toHaveLength(0);
    transport.close();
    expect(() => transport.probe()).not.toThrow();
  });

  it("pings a healthy socket and keeps it open once the pong arrives", async () => {
    const closed = vi.fn();
    const reopened = vi.fn();
    transport.onClosed(closed);
    transport.onReopen(reopened);
    await connectAndOpen();
    const ws = lastInstance();

    transport.probe();
    expect(ws.sent).toEqual([PING]);
    ws.onmessage?.({ data: PONG } as MessageEvent);
    await vi.advanceTimersByTimeAsync(6000);

    expect(ws.closeSpy).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
    expect(reopened).not.toHaveBeenCalled();
    await expect(transport.connect()).resolves.toBeUndefined();
    expect(mock.instances).toHaveLength(1);
  });

  it("closes a half-open socket after the probe timeout and reopens on a fresh socket", async () => {
    const closed = vi.fn();
    const reopened = vi.fn();
    transport.onClosed(closed);
    transport.onReopen(reopened);
    await connectAndOpen();
    const dead = lastInstance();

    transport.probe();
    expect(dead.sent).toEqual([PING]);
    await vi.advanceTimersByTimeAsync(4999);
    expect(dead.closeSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(dead.closeSpy).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledWith({ reason: "closed" });

    await vi.advanceTimersByTimeAsync(1000);
    expect(mock.instances).toHaveLength(2);
    expect(reopened).not.toHaveBeenCalled();
    openInstance(lastInstance());
    expect(reopened).toHaveBeenCalledTimes(1);
    expect(lastInstance().sent).toEqual([]);
  });

  it("re-arms the probe timeout against an unanswered heartbeat ping without a second ping", async () => {
    await connectAndOpen();
    const ws = lastInstance();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ws.sent).toEqual([PING]);

    transport.probe();
    expect(ws.sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(ws.closeSpy).toHaveBeenCalledTimes(1);
    expect(mock.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mock.instances).toHaveLength(2);
  });

  it("keeps the socket when a non-pong frame proves liveness", async () => {
    await connectAndOpen();
    const ws = lastInstance();
    const frames: unknown[] = [];
    transport.onFrame((frame) => frames.push(frame));

    transport.probe();
    ws.onmessage?.({
      data: JSON.stringify({ type: "event", scope: "bus:p1:agent", event: "agent_updated", payload: {}, ts: 1 }),
    } as MessageEvent);
    await vi.advanceTimersByTimeAsync(6000);

    expect(ws.closeSpy).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);
  });
});

describe("RpcWsTransport retries, fatal codes, and reconnect", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mock = createMockWebSocket();
    vi.stubGlobal("WebSocket", mock.MockWebSocket);
  });

  afterEach(() => {
    transport?.close();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("stops retrying immediately on fatal close codes and does not resurrect on connect() or probe()", async () => {
    for (const code of [1008, 4001, 4401, 4403]) {
      expect(RPC_WS_FATAL_CLOSE_CODES.has(code)).toBe(true);
    }
    transport = new RpcWsTransport({ baseUrl: () => "http://x" });
    const closed: Array<RpcCloseInfo | undefined> = [];
    transport.onClosed((info) => closed.push(info));

    const pending = transport.connect();
    await vi.advanceTimersByTimeAsync(0);
    const ws = lastInstance();
    ws.readyState = 3;
    ws.onclose?.({ code: 4401 } as CloseEvent);

    await expect(pending).rejects.toThrow("rpc transport fatal");
    expect(closed).toEqual([{ reason: "fatal", closeCode: 4401 }]);
    expect(transport.getCloseInfo()).toEqual({ reason: "fatal", closeCode: 4401 });

    await vi.advanceTimersByTimeAsync(60_000);
    expect(mock.instances).toHaveLength(1);

    await expect(transport.connect()).rejects.toThrow("rpc transport fatal");
    transport.probe();
    await vi.advanceTimersByTimeAsync(0);
    expect(mock.instances).toHaveLength(1);
  });

  it("stops retrying after maxRetries, reports failed, and recovers via probe() or reconnect() with updated token", async () => {
    expect(RPC_WS_MAX_RETRIES).toBe(10);
    let token = "old-token";
    transport = new RpcWsTransport({
      baseUrl: () => "http://x",
      accessToken: () => token,
      maxRetries: 2,
    });
    const closed: Array<RpcCloseInfo | undefined> = [];
    const reopened = vi.fn();
    transport.onClosed((info) => closed.push(info));
    transport.onReopen(reopened);

    const firstConnect = transport.connect();
    await vi.advanceTimersByTimeAsync(0);
    expect(lastInstance().url).toBe("ws://x/ws/rpc?token=old-token");

    lastInstance().close();
    await vi.advanceTimersByTimeAsync(1000);
    lastInstance().close();
    await vi.advanceTimersByTimeAsync(2000);
    lastInstance().close();

    await expect(firstConnect).rejects.toThrow("rpc transport failed");
    expect(closed).toEqual([{ reason: "failed" }]);
    expect(transport.getCloseInfo()).toEqual({ reason: "failed" });
    expect(mock.instances).toHaveLength(3);

    await expect(transport.connect()).rejects.toThrow("rpc transport failed");
    expect(mock.instances).toHaveLength(3);

    token = "new-token";
    transport.probe();
    transport.probe();
    await vi.advanceTimersByTimeAsync(0);
    expect(mock.instances).toHaveLength(4);
    expect(lastInstance().url).toBe("ws://x/ws/rpc?token=new-token");

    openInstance(lastInstance());
    expect(reopened).toHaveBeenCalledTimes(1);
    expect(transport.getCloseInfo()).toBeNull();
  });

  it("resets closed notification across reconnect so a subsequent fatal close still notifies", async () => {
    transport = new RpcWsTransport({ baseUrl: () => "http://x", maxRetries: 0 });
    const closed: Array<RpcCloseInfo | undefined> = [];
    transport.onClosed((info) => closed.push(info));

    const first = transport.connect();
    await vi.advanceTimersByTimeAsync(0);
    lastInstance().close();
    await expect(first).rejects.toThrow("rpc transport failed");
    expect(closed).toEqual([{ reason: "failed" }]);

    const second = transport.reconnect();
    await vi.advanceTimersByTimeAsync(0);
    const ws = lastInstance();
    ws.readyState = 3;
    ws.onclose?.({ code: 4401 } as CloseEvent);
    await expect(second).rejects.toThrow("rpc transport fatal");
    expect(closed).toEqual([{ reason: "failed" }, { reason: "fatal", closeCode: 4401 }]);
  });

  it("queues concurrent connect() while async reconnect() url resolution is in flight", async () => {
    let releaseToken!: (val: string) => void;
    let first = true;
    transport = new RpcWsTransport({
      baseUrl: () => "http://x",
      accessToken: () => {
        if (first) {
          first = false;
          return "tok-1";
        }
        return new Promise<string>((resolve) => {
          releaseToken = resolve;
        });
      },
    });
    await connectAndOpen();

    const reconnecting = transport.reconnect();
    const concurrentConnect = transport.connect();
    let concurrentResolved = false;
    void concurrentConnect.then(() => {
      concurrentResolved = true;
    });
    await Promise.resolve();
    expect(concurrentResolved).toBe(false);

    releaseToken("tok-2");
    await vi.advanceTimersByTimeAsync(0);
    expect(lastInstance().url).toBe("ws://x/ws/rpc?token=tok-2");
    openInstance(lastInstance());
    await expect(reconnecting).resolves.toBeUndefined();
    await expect(concurrentConnect).resolves.toBeUndefined();
  });

  it("rejects openWaiters instead of hanging when baseUrl resolves empty", async () => {
    transport = new RpcWsTransport({ baseUrl: () => "" });
    const pending = transport.connect();
    const assertion = expect(pending).rejects.toThrow("rpc transport idle");
    await vi.advanceTimersByTimeAsync(0);
    await assertion;
  });

  it("coalesces concurrent connect() calls during async accessToken resolution without premature rejection", async () => {
    const resolvers: Array<(value: string) => void> = [];
    transport = new RpcWsTransport({
      baseUrl: () => "http://x",
      accessToken: () =>
        new Promise<string>((resolve) => {
          resolvers.push(resolve);
        }),
    });

    const p1 = transport.connect();
    const p2 = transport.connect();
    const p3 = transport.connect();
    await Promise.resolve();
    expect(resolvers).toHaveLength(1);

    resolvers[0]("tok-async");
    await vi.advanceTimersByTimeAsync(0);
    expect(mock.instances).toHaveLength(1);
    expect(lastInstance().url).toBe("ws://x/ws/rpc?token=tok-async");
    openInstance(lastInstance());
    await expect(Promise.all([p1, p2, p3])).resolves.toEqual([undefined, undefined, undefined]);
  });

  it("ignores stale attempt settlement when two reconnect() calls overlap during async url resolution", async () => {
    const resolvers: Array<(value: string) => void> = [];
    transport = new RpcWsTransport({
      baseUrl: () => "http://x",
      accessToken: () =>
        new Promise<string>((resolve) => {
          resolvers.push(resolve);
        }),
      maxRetries: 0,
    });

    const first = transport.reconnect();
    await Promise.resolve();
    const second = transport.reconnect();
    await Promise.resolve();
    expect(resolvers).toHaveLength(2);

    resolvers[0]("tok-stale");
    await vi.advanceTimersByTimeAsync(0);
    expect(mock.instances).toHaveLength(0);

    resolvers[1]("tok-fresh");
    await vi.advanceTimersByTimeAsync(0);
    expect(mock.instances).toHaveLength(1);
    expect(lastInstance().url).toBe("ws://x/ws/rpc?token=tok-fresh");
    openInstance(lastInstance());
    await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
  });

  it("transitions to closed and rejects openWaiters when reconnect() from open resolves empty baseUrl", async () => {
    let base = "http://x";
    transport = new RpcWsTransport({ baseUrl: () => base });
    await connectAndOpen();

    base = "";
    const pending = transport.reconnect();
    const assertion = expect(pending).rejects.toThrow("rpc transport closed");
    await vi.advanceTimersByTimeAsync(0);
    await assertion;
    expect(transport.getCloseInfo()).toEqual({ reason: "closed" });

    base = "http://x";
    const recovered = transport.connect();
    await vi.advanceTimersByTimeAsync(0);
    openInstance(lastInstance());
    await expect(recovered).resolves.toBeUndefined();
  });

  it("notifies closed once on open -> waiting-backoff, keeps connect() waiting, and escalates to failed", async () => {
    transport = new RpcWsTransport({ baseUrl: () => "http://x", maxRetries: 1 });
    const closed: Array<RpcCloseInfo | undefined> = [];
    transport.onClosed((info) => closed.push(info));

    await connectAndOpen();
    expect(transport.send({ type: "ping" })).toBe(true);

    lastInstance().close();
    expect(closed).toEqual([{ reason: "closed" }]);
    expect(transport.send({ type: "ping" })).toBe(false);

    let settled = false;
    const queuedConnect = transport.connect();
    void queuedConnect.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await Promise.resolve();
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1000);
    lastInstance().close();

    await expect(queuedConnect).rejects.toThrow("rpc transport failed");
    expect(closed).toEqual([{ reason: "closed" }, { reason: "failed" }]);
    expect(transport.getCloseInfo()).toEqual({ reason: "failed" });
  });

  it("escalates open -> waiting-backoff -> fatal without suppressing fatal close notification", async () => {
    transport = new RpcWsTransport({ baseUrl: () => "http://x", maxRetries: 2 });
    const closed: Array<RpcCloseInfo | undefined> = [];
    transport.onClosed((info) => closed.push(info));

    await connectAndOpen();
    lastInstance().close();
    expect(closed).toEqual([{ reason: "closed" }]);

    await vi.advanceTimersByTimeAsync(1000);
    const retryWs = lastInstance();
    retryWs.readyState = 3;
    retryWs.onclose?.({ code: 4401 } as CloseEvent);

    expect(closed).toEqual([{ reason: "closed" }, { reason: "fatal", closeCode: 4401 }]);
    expect(transport.getCloseInfo()).toEqual({ reason: "fatal", closeCode: 4401 });
  });

  it("does not emit closed on cold-boot connecting -> waiting-backoff before ever opening", async () => {
    transport = new RpcWsTransport({ baseUrl: () => "http://x", maxRetries: 2 });
    const closed = vi.fn();
    transport.onClosed(closed);

    const pending = transport.connect();
    await vi.advanceTimersByTimeAsync(0);
    lastInstance().close();
    expect(closed).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    openInstance(lastInstance());
    await expect(pending).resolves.toBeUndefined();
    expect(closed).not.toHaveBeenCalled();
  });

  it("emits closed synchronously when reconnect() replaces an open socket and still escalates to fatal", async () => {
    transport = new RpcWsTransport({ baseUrl: () => "http://x", maxRetries: 0 });
    const closed: Array<RpcCloseInfo | undefined> = [];
    transport.onClosed((info) => closed.push(info));

    await connectAndOpen();
    const reconnecting = transport.reconnect();
    expect(closed).toEqual([{ reason: "closed" }]);
    expect(transport.getCloseInfo()).toEqual({ reason: "closed" });

    await vi.advanceTimersByTimeAsync(0);
    const nextWs = lastInstance();
    nextWs.readyState = 3;
    nextWs.onclose?.({ code: 4401 } as CloseEvent);

    await expect(reconnecting).rejects.toThrow("rpc transport fatal");
    expect(closed).toEqual([{ reason: "closed" }, { reason: "fatal", closeCode: 4401 }]);
    expect(transport.getCloseInfo()).toEqual({ reason: "fatal", closeCode: 4401 });
  });
});
