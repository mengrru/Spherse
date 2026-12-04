import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { RpcTransport } from "@spherse/rpc";
import { RpcWsTransport } from "./ws-transport.js";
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
    expect(closed).not.toHaveBeenCalled();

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
