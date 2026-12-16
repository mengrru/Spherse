import { describe, expect, expectTypeOf, it, vi } from "vitest";
import type { RpcClientFrame, RpcEventFrame, RpcServerFrame } from "@spherse/contracts";
import { RpcClient } from "../../client/client.js";
import type { RpcCloseInfo, RpcTransport } from "../../client/transport.js";

class FakeTransport implements RpcTransport {
  sent: RpcClientFrame[] = [];
  frameHandlers = new Set<(frame: RpcServerFrame) => void>();
  closedHandlers = new Set<(info?: RpcCloseInfo) => void>();
  connect = vi.fn(async () => {});
  reconnect?: () => Promise<void>;
  getCloseInfo?: () => RpcCloseInfo | null;
  close = vi.fn();
  probe?: () => void;

  send(frame: RpcClientFrame): void {
    this.sent.push(frame);
  }

  onFrame(handler: (frame: RpcServerFrame) => void): () => void {
    this.frameHandlers.add(handler);
    return () => this.frameHandlers.delete(handler);
  }

  onClosed(handler: (info?: RpcCloseInfo) => void): () => void {
    this.closedHandlers.add(handler);
    return () => this.closedHandlers.delete(handler);
  }

  emit(frame: RpcServerFrame): void {
    for (const handler of this.frameHandlers) handler(frame);
  }

  emitClosed(info?: RpcCloseInfo): void {
    for (const handler of this.closedHandlers) handler(info);
  }
}

function result(id: number, ok: boolean, data?: unknown, error?: { code: number; message: string }): RpcServerFrame {
  return {
    type: "result",
    id,
    ok,
    ...(data !== undefined ? { data } : {}),
    ...(error !== undefined ? { error } : {}),
  };
}

function event(scope: string, seq?: number): RpcEventFrame {
  return {
    type: "event",
    scope,
    event: "assistant_delta",
    payload: { text: "hi" },
    ...(seq !== undefined ? { seq } : {}),
    ts: 1000,
  };
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("rpc client", () => {
  it("sends call frames with monotonic ids and resolves on result", async () => {
    const transport = new FakeTransport();
    const client = new RpcClient(transport);
    const first = client.call<{ ok: boolean }>("sessions.listProject", { projectId: "p1" });
    const second = client.call("sessions.search", { projectId: "p1", q: "x" });
    await tick();
    expect(transport.sent).toEqual([
      { type: "call", id: 1, method: "sessions.listProject", params: { projectId: "p1" } },
      { type: "call", id: 2, method: "sessions.search", params: { projectId: "p1", q: "x" } },
    ]);
    transport.emit(result(2, true, { results: [] }));
    transport.emit(result(1, true, { ok: true }));
    await expect(first).resolves.toEqual({ ok: true });
    await expect(second).resolves.toEqual({ results: [] });
  });

  it("rejects the pending call when result carries an error", async () => {
    const transport = new FakeTransport();
    const client = new RpcClient(transport);
    const pending = client.call("sessions.get", { projectId: "p", agentId: "a", sessionId: "s" });
    await tick();
    transport.emit(result(1, false, undefined, { code: 100, message: "Session not found" }));
    await expect(pending).rejects.toThrow("Session not found");
  });

  it("dispatches events only to matching scope handlers", () => {
    const transport = new FakeTransport();
    const client = new RpcClient(transport);
    const chatHandler = vi.fn();
    const otherHandler = vi.fn();
    client.onEvent("chat:p:a:s", chatHandler);
    client.onEvent("trigger:p", otherHandler);
    transport.emit(event("chat:p:a:s", 3));
    expect(chatHandler).toHaveBeenCalledTimes(1);
    expect(chatHandler.mock.calls[0][0]).toMatchObject({ seq: 3 });
    expect(otherHandler).not.toHaveBeenCalled();
  });

  it("subscribe resolves on snapshot and replays its events", async () => {
    const transport = new FakeTransport();
    const client = new RpcClient(transport);
    const handler = vi.fn();
    client.onEvent("chat:p:a:s", handler);
    const pending = client.subscribe("chat:p:a:s", { since: 5 });
    await tick();
    expect(transport.sent).toEqual([{ type: "sub", id: 1, scope: "chat:p:a:s", since: 5 }]);
    transport.emit({
      type: "snapshot",
      id: 1,
      events: [event("chat:p:a:s", 6), event("chat:p:a:s", 7)],
    });
    await expect(pending).resolves.toBeUndefined();
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("subscribe rejects when the server replies with an error result", async () => {
    const transport = new FakeTransport();
    const client = new RpcClient(transport);
    const pending = client.subscribe("chat:p:a:s");
    await tick();
    transport.emit(result(1, false, undefined, { code: -32000, message: "Scope not supported" }));
    await expect(pending).rejects.toThrow("Scope not supported");
  });

  it("resubscribeAll re-sends active subscriptions with fresh ids", async () => {
    const transport = new FakeTransport();
    const client = new RpcClient(transport);
    const first = client.subscribe("chat:p:a:s", { since: 2 });
    await tick();
    transport.emit({ type: "snapshot", id: 1, events: [] });
    await first;
    const all = client.resubscribeAll();
    await tick();
    expect(transport.sent.slice(-1)).toEqual([
      { type: "sub", id: 2, scope: "chat:p:a:s", since: 2 },
    ]);
    transport.emit({ type: "snapshot", id: 2, events: [] });
    await expect(all).resolves.toBeUndefined();
  });

  it("rejects all pending work when the transport closes", async () => {
    const transport = new FakeTransport();
    const client = new RpcClient(transport);
    const call = client.call("sessions.listProject", { projectId: "p" });
    const sub = client.subscribe("chat:p:a:s");
    await tick();
    transport.emitClosed();
    await expect(call).rejects.toThrow("rpc transport closed");
    await expect(sub).rejects.toThrow("rpc transport closed");
  });

  it("dispose rejects pending calls and closes the transport", async () => {
    const transport = new FakeTransport();
    const client = new RpcClient(transport);
    const call = client.call("sessions.listProject", { projectId: "p" });
    await tick();
    client.dispose();
    await expect(call).rejects.toThrow("rpc client disposed");
    expect(transport.close).toHaveBeenCalledTimes(1);
    expect(client.call("sessions.get")).rejects.toThrow("rpc client disposed");
  });

  it("ignores result frames for unknown ids", () => {
    const transport = new FakeTransport();
    new RpcClient(transport);
    expect(() => transport.emit(result(99, true, {}))).not.toThrow();
  });

  it("handles synchronous responses emitted during transport.send for call, subscribe, and resubscribeAll", async () => {
    const transport = new FakeTransport();
    transport.send = (frame: RpcClientFrame) => {
      transport.sent.push(frame);
      if (frame.type === "call") {
        transport.emit(result(frame.id, true, { synced: true }));
      } else if (frame.type === "sub") {
        transport.emit({ type: "snapshot", id: frame.id, events: [] });
      }
    };
    const client = new RpcClient(transport);

    await expect(client.call("sessions.get")).resolves.toEqual({ synced: true });
    await expect(client.subscribe("chat:p:a:s")).resolves.toBeUndefined();
    await expect(client.resubscribeAll()).resolves.toBeUndefined();
  });

  it("rejects call, subscribe, and resubscribeAll when transport.send returns false or throws", async () => {
    const transport = new FakeTransport();
    const client = new RpcClient(transport);

    const initialSub = client.subscribe("chat:p:a:s");
    await tick();
    transport.emit({ type: "snapshot", id: 1, events: [] });
    await initialSub;

    transport.send = () => false;
    await expect(client.call("sessions.get")).rejects.toThrow("rpc transport not ready");
    await expect(client.subscribe("chat:p:a:s2")).rejects.toThrow("rpc transport not ready");
    await expect(client.resubscribeAll()).rejects.toThrow("rpc transport not ready");

    transport.send = () => {
      throw new Error("port closed");
    };
    await expect(client.call("sessions.get")).rejects.toThrow("port closed");
    await expect(client.subscribe("chat:p:a:s3")).rejects.toThrow("port closed");
    await expect(client.resubscribeAll()).rejects.toThrow("port closed");
  });
});

describe("rpc client connect gating", () => {
  it("defers frames until the transport connect promise resolves", async () => {
    const transport = new FakeTransport();
    let releaseConnect: (() => void) | undefined;
    transport.connect = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseConnect = resolve;
        }),
    );
    const client = new RpcClient(transport);
    const pending = client.call("sessions.listProject", { projectId: "p" });
    await tick();
    expect(transport.sent).toEqual([]);
    releaseConnect?.();
    await tick();
    expect(transport.sent).toMatchObject([{ type: "call", id: 1, method: "sessions.listProject" }]);
    transport.emit(result(1, true, { ok: true }));
    await expect(pending).resolves.toEqual({ ok: true });
  });

  it("rejects calls when connect fails", async () => {
    const transport = new FakeTransport();
    transport.connect = vi.fn(async () => {
      throw new Error("socket failed");
    });
    const client = new RpcClient(transport);
    await expect(client.call("sessions.get")).rejects.toThrow("socket failed");
    expect(transport.sent).toEqual([]);
  });
});

describe("rpc client probe", () => {
  it("forwards probe to a transport that supports probing without touching connect", () => {
    const transport = new FakeTransport();
    const probe = vi.fn();
    transport.probe = probe;
    const client = new RpcClient(transport);
    client.probe();
    client.probe();
    expect(probe).toHaveBeenCalledTimes(2);
    expect(transport.connect).not.toHaveBeenCalled();
    expect(transport.sent).toEqual([]);
  });

  it("is a no-op for transports without probe support", () => {
    const transport = new FakeTransport();
    const client = new RpcClient(transport);
    expect(() => client.probe()).not.toThrow();
    expect(transport.connect).not.toHaveBeenCalled();
    expect(transport.sent).toEqual([]);
  });

  it("exposes probe as an optional transport capability", () => {
    expectTypeOf<RpcTransport["probe"]>().toEqualTypeOf<(() => void) | undefined>();
    expectTypeOf<RpcClient["probe"]>().toBeFunction();
    expectTypeOf(new RpcClient(new FakeTransport()).probe).toBeFunction();
  });
});

describe("rpc client close info, reconnect, and unsubscribe resilience", () => {
  it("forwards close info to onClosed listeners and getCloseInfo", async () => {
    const transport = new FakeTransport();
    let closeInfo: RpcCloseInfo | null = null;
    transport.getCloseInfo = () => closeInfo;
    const client = new RpcClient(transport);
    const closed = vi.fn();
    client.onClosed(closed);

    const call = client.call("sessions.get");
    await tick();
    closeInfo = { reason: "fatal", closeCode: 4401 };
    transport.emitClosed(closeInfo);

    await expect(call).rejects.toThrow("rpc transport fatal");
    expect(closed).toHaveBeenCalledWith({ reason: "fatal", closeCode: 4401 });
    expect(client.getCloseInfo()).toEqual({ reason: "fatal", closeCode: 4401 });

    client.dispose();
    expect(client.getCloseInfo()).toEqual({ reason: "closed" });
  });

  it("reconnect fails stale pending calls and delegates to transport.reconnect", async () => {
    const transport = new FakeTransport();
    const reconnect = vi.fn(async () => {});
    transport.reconnect = reconnect;
    const client = new RpcClient(transport);

    const pending = client.call("sessions.get");
    await tick();
    await client.reconnect();

    await expect(pending).rejects.toThrow("rpc transport reconnecting");
    expect(reconnect).toHaveBeenCalledTimes(1);

    client.dispose();
    await expect(client.reconnect()).rejects.toThrow("rpc client disposed");
  });

  it("unsubscribe swallows rejected connect promises without unhandled rejections", async () => {
    const transport = new FakeTransport();
    const client = new RpcClient(transport);
    const sub = client.subscribe("bus:p1:agent");
    await tick();
    transport.emit({ type: "snapshot", id: 1, events: [] });
    await sub;

    transport.connect = vi.fn(async () => {
      throw new Error("rpc transport failed");
    });
    expect(() => client.unsubscribe("bus:p1:agent")).not.toThrow();
    await tick();
  });

  it("reconnect falls back to transport.connect when transport.reconnect is absent", async () => {
    const transport = new FakeTransport();
    const client = new RpcClient(transport);
    await client.reconnect();
    expect(transport.connect).toHaveBeenCalledTimes(1);
  });

  it("dispose clears closed/reopen listeners and rejects subsequent connect()", async () => {
    const transport = new FakeTransport();
    const client = new RpcClient(transport);
    const closed = vi.fn();
    client.onClosed(closed);
    client.dispose();
    transport.emitClosed({ reason: "closed" });
    expect(closed).not.toHaveBeenCalled();
    await expect(client.connect()).rejects.toThrow("rpc client disposed");
  });
});
