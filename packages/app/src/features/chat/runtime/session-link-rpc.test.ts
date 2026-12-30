import { describe, expect, it, vi } from "vitest";
import type { RpcClientFrame, RpcServerFrame } from "@spherse/contracts";
import type { RpcCloseInfo, RpcTransport } from "@spherse/rpc";
import { RpcClient } from "@spherse/rpc";
import { createRpcSessionLink } from "./session-link-rpc";
import type { SessionLinkHandlers, SessionLinkParams } from "./session-link";

class FakeTransport implements RpcTransport {
  sent: RpcClientFrame[] = [];
  frameHandlers = new Set<(frame: RpcServerFrame) => void>();
  closedHandlers = new Set<(info?: RpcCloseInfo) => void>();
  reopenHandlers = new Set<() => void>();
  closeInfo: RpcCloseInfo | null = null;
  connect = vi.fn(async () => {});
  reconnect = vi.fn(async () => {
    this.closeInfo = null;
  });
  close = vi.fn();
  probe = vi.fn();

  getCloseInfo(): RpcCloseInfo | null {
    return this.closeInfo;
  }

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

  onReopen(handler: () => void): () => void {
    this.reopenHandlers.add(handler);
    return () => this.reopenHandlers.delete(handler);
  }

  emit(frame: RpcServerFrame): void {
    for (const handler of this.frameHandlers) handler(frame);
  }

  emitReopen(): void {
    this.closeInfo = null;
    for (const handler of this.reopenHandlers) handler();
  }

  emitClosed(info?: RpcCloseInfo): void {
    this.closeInfo = info ?? { reason: "closed" };
    for (const handler of this.closedHandlers) handler(info);
  }
}

const PARAMS: SessionLinkParams = {
  rpc: {} as SessionLinkParams["rpc"],
  baseUrl: "http://x",
  projectId: "p1",
  agentId: "a1",
  sessionId: "s1",
  accessToken: null,
};

function createHarness(handlerOverrides: Partial<SessionLinkHandlers> = {}) {
  const transport = new FakeTransport();
  const client = new RpcClient(transport);
  const handlers: SessionLinkHandlers = {
    onOpen: vi.fn(),
    onClose: vi.fn(),
    onStateChange: vi.fn(),
    onFrame: vi.fn(),
    getSince: vi.fn(() => undefined),
    isAttached: vi.fn(() => true),
    ...handlerOverrides,
  };
  const link = createRpcSessionLink(() => PARAMS, handlers, () => client);
  return { link, transport, client, handlers };
}

function event(scope: string, payload: unknown): RpcServerFrame {
  return { type: "event", scope, event: "x", payload, ts: 1 };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

describe("rpc session link", () => {
  it("subscribes with since and reports open after the snapshot ack", async () => {
    const { link, transport, handlers } = createHarness({
      getSince: vi.fn(() => 7),
    });
    link.connect();
    await flush();
    const sub = transport.sent.find((f): f is Extract<typeof f, { type: "sub" }> => f.type === "sub");
    expect(sub).toEqual({ type: "sub", id: 1, scope: "chat:p1:a1:s1", since: 7 });
    if (!sub) throw new Error("sub frame missing");
    transport.emit({ type: "snapshot", id: sub.id, events: [] });
    await flush();
    expect(handlers.onOpen).toHaveBeenCalledWith(7);
    expect(link.isOpen()).toBe(true);
  });

  it("decodes forwarded chat events from the scope payload", () => {
    const { link, transport, handlers } = createHarness();
    link.connect();
    transport.emit(event("chat:p1:a1:s1", { type: "session_ready", lastSeq: 4, replay: true, running: false }));
    expect(handlers.onFrame).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "session-ready", lastSeq: 4, running: false }),
    );
    transport.emit(event("chat:other:a:s", { type: "session_ready", lastSeq: 9, replay: false, running: false }));
    expect(handlers.onFrame).toHaveBeenCalledTimes(1);
  });

  it("maps client messages to chat methods", async () => {
    const { link, transport } = createHarness();
    link.connect();
    await flush();
    const sub = transport.sent.find((f): f is Extract<typeof f, { type: "sub" }> => f.type === "sub");
    if (!sub) throw new Error("sub frame missing");
    transport.emit({ type: "snapshot", id: sub.id, events: [] });
    await flush();
    link.send({ type: "message", content: "hi", clientId: "c1" });
    link.send({ type: "retry" });
    link.send({ type: "withdraw" });
    link.send({ type: "abort" });
    link.send({
      type: "resolve_control_request",
      requestId: "r1",
      kind: "approval",
      approved: true,
    });
    link.send({
      type: "resolve_control_request",
      requestId: "r2",
      kind: "question",
      answer: "yes",
    });
    await flush();
    await flush();
    const calls = transport.sent.filter((f) => f.type === "call");
    expect(calls.map((c) => (c as { method: string }).method)).toEqual([
      "chat.send",
      "chat.retry",
      "chat.withdraw",
      "chat.abort",
      "chat.resolveControlRequest",
      "chat.resolveControlRequest",
    ]);
    expect((calls[0] as { params: unknown }).params).toEqual({
      projectId: "p1",
      agentId: "a1",
      sessionId: "s1",
      content: "hi",
      clientId: "c1",
    });
    expect((calls[4] as { params: unknown }).params).toMatchObject({
      requestId: "r1",
      kind: "approval",
      approved: true,
    });
    expect((calls[5] as { params: unknown }).params).toMatchObject({
      requestId: "r2",
      kind: "question",
      answer: "yes",
    });
  });

  it("surfaces call failures as error frames", async () => {
    const { link, transport, handlers } = createHarness();
    link.connect();
    await flush();
    const sub = transport.sent.find((f): f is Extract<typeof f, { type: "sub" }> => f.type === "sub");
    if (!sub) throw new Error("sub frame missing");
    transport.emit({ type: "snapshot", id: sub.id, events: [] });
    await flush();
    const call = transport.sent.find((f) => f.type === "call") as { id: number };
    expect(call).toBeUndefined();
    link.send({ type: "message", content: "hi" });
    await flush();
    const callFrame = transport.sent.find((f) => f.type === "call") as { id: number };
    transport.emit({
      type: "result",
      id: callFrame.id,
      ok: false,
      error: { code: 102, message: "Session is already running" },
    });
    await flush();
    expect(handlers.onFrame).toHaveBeenCalledWith(expect.objectContaining({ kind: "event" }));
  });

  it("resubscribes with a fresh since on transport reopen", async () => {
    const { link, transport, handlers } = createHarness({
      getSince: vi.fn()
        .mockReturnValueOnce(undefined)
        .mockReturnValue(12),
    });
    link.connect();
    await flush();
    transport.emit({ type: "snapshot", id: 1, events: [] });
    await flush();
    transport.emitReopen();
    await flush();
    const subs = transport.sent.filter((f) => f.type === "sub");
    expect(subs).toHaveLength(2);
    expect(subs[1]).toMatchObject({ scope: "chat:p1:a1:s1", since: 12 });
    transport.emit({ type: "snapshot", id: subs[1].id, events: [] });
    await flush();
    expect(handlers.onOpen).toHaveBeenCalledTimes(2);
  });

  it("probe asks the shared transport to probe the live connection instead of resubscribing", async () => {
    const { link, transport, handlers } = createHarness();
    link.connect();
    await flush();
    transport.emit({ type: "snapshot", id: 1, events: [] });
    await flush();
    expect(link.isOpen()).toBe(true);
    const stateChangesBefore = vi.mocked(handlers.onStateChange).mock.calls.length;
    const connectsBefore = transport.connect.mock.calls.length;

    link.probe();

    expect(transport.probe).toHaveBeenCalledTimes(1);
    expect(transport.connect).toHaveBeenCalledTimes(connectsBefore);
    expect(transport.sent.filter((f) => f.type === "sub")).toHaveLength(1);
    expect(handlers.onStateChange).toHaveBeenCalledTimes(stateChangesBefore);
    expect(link.isOpen()).toBe(true);
  });

  it("dispose unsubscribes and stops delivering events", async () => {
    const { link, transport, handlers } = createHarness();
    link.connect();
    await flush();
    transport.emit({ type: "snapshot", id: 1, events: [] });
    await flush();
    link.dispose();
    await flush();
    const unsub = transport.sent.find((f) => f.type === "unsub");
    expect(unsub).toMatchObject({ scope: "chat:p1:a1:s1" });
    transport.emit(event("chat:p1:a1:s1", { type: "session_ready", lastSeq: 4, replay: true, running: false }));
    expect(handlers.onFrame).toHaveBeenCalledTimes(0);
    expect(link.send({ type: "message", content: "x" })).toBe(false);
  });

  it("preserves failed/fatal states when pending subscribe rejects and reconnects via rpc.reconnect()", async () => {
    const { link, transport, handlers } = createHarness();
    link.connect();
    await flush();

    transport.emitClosed({ reason: "fatal", closeCode: 4401 });
    await flush();

    const states = vi.mocked(handlers.onStateChange).mock.calls.map(([c]) => c);
    expect(states.at(-1)).toMatchObject({ state: "fatal", closeCode: 4401 });

    link.reconnect();
    await flush();
    expect(transport.reconnect).toHaveBeenCalledTimes(1);
    expect(transport.sent.filter((f) => f.type === "sub")).toHaveLength(1);

    transport.emitReopen();
    await flush();
    expect(transport.sent.filter((f) => f.type === "sub")).toHaveLength(2);
  });

  it("reports existing terminal transport state immediately on late connect()", async () => {
    const { link, transport, handlers } = createHarness();
    transport.closeInfo = { reason: "failed" };

    link.connect();
    await flush();

    expect(handlers.onStateChange).toHaveBeenCalledWith(
      expect.objectContaining({ state: "failed" }),
    );
    expect(transport.sent).toHaveLength(0);
  });

  it("does not invoke getRpc() during dispose()", async () => {
    const transport = new FakeTransport();
    const client = new RpcClient(transport);
    const getRpc = vi.fn(() => client);
    const handlers: SessionLinkHandlers = {
      onOpen: vi.fn(),
      onClose: vi.fn(),
      onStateChange: vi.fn(),
      onFrame: vi.fn(),
      getSince: vi.fn(() => undefined),
      isAttached: vi.fn(() => true),
    };
    const link = createRpcSessionLink(() => PARAMS, handlers, getRpc);
    link.connect();
    await flush();
    const callsBeforeDispose = getRpc.mock.calls.length;

    link.dispose();
    expect(getRpc).toHaveBeenCalledTimes(callsBeforeDispose);
  });

  it("restores terminal state when link.reconnect() rejects without emitting onClosed", async () => {
    const { link, transport, handlers } = createHarness();
    link.connect();
    await flush();

    transport.emitClosed({ reason: "failed" });
    await flush();

    transport.reconnect.mockRejectedValueOnce(new Error("rpc client disposed"));
    link.reconnect();
    await flush();

    const states = vi.mocked(handlers.onStateChange).mock.calls.map(([c]) => c);
    expect(states.at(-1)).toMatchObject({ state: "failed" });
  });

  it("auto-resubscribes and silently retries once with original clientId on structured not_subscribed error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { link, transport, handlers } = createHarness({
        getSince: vi.fn().mockReturnValueOnce(undefined).mockReturnValue(5),
      });
      link.connect();
      await flush();
      transport.emit({ type: "snapshot", id: 1, events: [] });
      await flush();

      link.send({ type: "message", content: "second turn", clientId: "c-2" });
      await flush();
      const firstCall = transport.sent.find((f): f is Extract<typeof f, { type: "call" }> => f.type === "call");
      expect(firstCall).toBeDefined();
      transport.emit({
        type: "result",
        id: firstCall!.id,
        ok: false,
        error: { code: 102, message: "Not subscribed to session", data: { code: "not_subscribed" } },
      });
      await flush();

      const subs = transport.sent.filter((f): f is Extract<typeof f, { type: "sub" }> => f.type === "sub");
      expect(subs).toHaveLength(2);
      expect(subs[1]).toMatchObject({ scope: "chat:p1:a1:s1", since: 5 });

      transport.emit({ type: "snapshot", id: subs[1].id, events: [] });
      await flush();

      const calls = transport.sent.filter((f): f is Extract<typeof f, { type: "call" }> => f.type === "call");
      expect(calls).toHaveLength(2);
      expect(calls[1]).toMatchObject({
        method: "chat.send",
        params: {
          projectId: "p1",
          agentId: "a1",
          sessionId: "s1",
          content: "second turn",
          clientId: "c-2",
        },
      });

      transport.emit({ type: "result", id: calls[1].id, ok: true, data: { ok: true } });
      await flush();

      expect(handlers.onFrame).not.toHaveBeenCalled();
      expect(link.isOpen()).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("auto-resubscribes and retries once for legacy not_subscribed error without data field", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { link, transport, handlers } = createHarness();
      link.connect();
      await flush();
      transport.emit({ type: "snapshot", id: 1, events: [] });
      await flush();

      link.send({ type: "retry" });
      await flush();
      const firstCall = transport.sent.find((f): f is Extract<typeof f, { type: "call" }> => f.type === "call");
      transport.emit({
        type: "result",
        id: firstCall!.id,
        ok: false,
        error: { code: 102, message: "Not subscribed to session" },
      });
      await flush();

      const subs = transport.sent.filter((f): f is Extract<typeof f, { type: "sub" }> => f.type === "sub");
      expect(subs).toHaveLength(2);
      transport.emit({ type: "snapshot", id: subs[1].id, events: [] });
      await flush();

      const calls = transport.sent.filter((f): f is Extract<typeof f, { type: "call" }> => f.type === "call");
      expect(calls).toHaveLength(2);
      expect(calls[1].method).toBe("chat.retry");
      transport.emit({ type: "result", id: calls[1].id, ok: true, data: { ok: true } });
      await flush();
      expect(handlers.onFrame).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("coalesces concurrent not_subscribed auto-heal attempts onto a single resubscribe", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { link, transport, handlers } = createHarness();
      link.connect();
      await flush();
      transport.emit({ type: "snapshot", id: 1, events: [] });
      await flush();

      link.send({ type: "message", content: "m1", clientId: "c1" });
      link.send({ type: "abort" });
      await flush();

      const initialCalls = transport.sent.filter((f): f is Extract<typeof f, { type: "call" }> => f.type === "call");
      expect(initialCalls).toHaveLength(2);

      for (const call of initialCalls) {
        transport.emit({
          type: "result",
          id: call.id,
          ok: false,
          error: { code: 102, message: "Not subscribed to session", data: { code: "not_subscribed" } },
        });
      }
      await flush();

      const subs = transport.sent.filter((f): f is Extract<typeof f, { type: "sub" }> => f.type === "sub");
      expect(subs).toHaveLength(2);
      transport.emit({ type: "snapshot", id: subs[1].id, events: [] });
      await flush();

      const allCalls = transport.sent.filter((f): f is Extract<typeof f, { type: "call" }> => f.type === "call");
      expect(allCalls).toHaveLength(4);
      for (const retryCall of allCalls.slice(2)) {
        transport.emit({ type: "result", id: retryCall.id, ok: true, data: { ok: true } });
      }
      await flush();
      expect(handlers.onFrame).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("tears down link state before emitting error when retry still fails with not_subscribed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const order: string[] = [];
      const { link, transport, handlers } = createHarness({
        onClose: vi.fn(() => {
          order.push("onClose");
        }),
        onStateChange: vi.fn((change) => {
          order.push(`state:${change.state}`);
        }),
        onFrame: vi.fn(() => {
          order.push("onFrame");
        }),
      });
      link.connect();
      await flush();
      transport.emit({ type: "snapshot", id: 1, events: [] });
      await flush();
      order.length = 0;

      link.send({ type: "message", content: "hi" });
      await flush();
      const firstCall = transport.sent.find((f): f is Extract<typeof f, { type: "call" }> => f.type === "call");
      transport.emit({
        type: "result",
        id: firstCall!.id,
        ok: false,
        error: { code: 102, message: "Not subscribed to session", data: { code: "not_subscribed" } },
      });
      await flush();

      const secondSub = transport.sent.filter((f): f is Extract<typeof f, { type: "sub" }> => f.type === "sub")[1];
      transport.emit({ type: "snapshot", id: secondSub.id, events: [] });
      await flush();

      const retryCall = transport.sent.filter((f): f is Extract<typeof f, { type: "call" }> => f.type === "call")[1];
      order.length = 0;
      transport.emit({
        type: "result",
        id: retryCall.id,
        ok: false,
        error: { code: 102, message: "Not subscribed to session", data: { code: "not_subscribed" } },
      });
      await flush();

      expect(transport.sent.filter((f) => f.type === "sub")).toHaveLength(2);
      expect(transport.sent.filter((f) => f.type === "call")).toHaveLength(2);
      expect(link.isOpen()).toBe(false);
      expect(handlers.onClose).toHaveBeenCalledTimes(2);
      expect(order).toEqual(["onClose", "state:closed", "onFrame"]);
    } finally {
      warn.mockRestore();
    }
  });

  it("gates send() behind in-flight subscribe after non-terminal reconnect()", async () => {
    const { link, transport, handlers } = createHarness();
    link.connect();
    await flush();
    transport.emit({ type: "snapshot", id: 1, events: [] });
    await flush();
    expect(link.isOpen()).toBe(true);

    link.reconnect();
    expect(link.isOpen()).toBe(false);
    expect(handlers.onClose).toHaveBeenCalledTimes(1);

    link.send({ type: "message", content: "queued-during-reconnect" });
    await flush();
    expect(transport.sent.filter((f) => f.type === "call")).toHaveLength(0);

    const subs = transport.sent.filter((f): f is Extract<typeof f, { type: "sub" }> => f.type === "sub");
    expect(subs).toHaveLength(2);
    transport.emit({ type: "snapshot", id: subs[1].id, events: [] });
    await flush();

    const calls = transport.sent.filter((f): f is Extract<typeof f, { type: "call" }> => f.type === "call");
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("chat.send");
  });

  it("does not emit chat error frames when subscribe rejects due to transient closed transport", async () => {
    const { link, transport, handlers } = createHarness();
    link.connect();
    await flush();

    transport.emitClosed({ reason: "closed" });
    await flush();

    expect(handlers.onFrame).not.toHaveBeenCalled();
    expect(link.isOpen()).toBe(false);
    const states = vi.mocked(handlers.onStateChange).mock.calls.map(([c]) => c.state);
    expect(states.at(-1)).toBe("closed");
  });

  it("emits error frame for outbound sendCall when in-flight subscribe fails due to transient close", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { link, transport, handlers } = createHarness();
      link.connect();
      await flush();
      transport.emit({ type: "snapshot", id: 1, events: [] });
      await flush();

      link.send({ type: "message", content: "hi", clientId: "c1" });
      await flush();
      const firstCall = transport.sent.find((f): f is Extract<typeof f, { type: "call" }> => f.type === "call");
      transport.emit({
        type: "result",
        id: firstCall!.id,
        ok: false,
        error: { code: 102, message: "Not subscribed to session", data: { code: "not_subscribed" } },
      });
      await flush();

      transport.emitClosed({ reason: "closed" });
      await flush();

      expect(handlers.onFrame).toHaveBeenCalledTimes(1);
      expect(handlers.onFrame).toHaveBeenCalledWith(expect.objectContaining({ kind: "event" }));
      const states = vi.mocked(handlers.onStateChange).mock.calls.map(([c]) => c.state);
      expect(states.at(-1)).toBe("closed");
    } finally {
      warn.mockRestore();
    }
  });

  it("does not resubscribe on not_subscribed when transport is already closed, failed, or fatal", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const reason of ["closed", "failed", "fatal"] as const) {
        const { link, transport, handlers } = createHarness();
        link.connect();
        await flush();
        transport.emit({ type: "snapshot", id: 1, events: [] });
        await flush();

        link.send({ type: "message", content: "hi" });
        await flush();
        const firstCall = transport.sent.find((f): f is Extract<typeof f, { type: "call" }> => f.type === "call");
        transport.emitClosed({ reason });
        transport.emit({
          type: "result",
          id: firstCall!.id,
          ok: false,
          error: { code: 102, message: "Not subscribed to session", data: { code: "not_subscribed" } },
        });
        await flush();

        expect(transport.sent.filter((f) => f.type === "sub")).toHaveLength(1);
        expect(handlers.onFrame).toHaveBeenCalledTimes(1);
      }
    } finally {
      warn.mockRestore();
    }
  });

  it("waits across superseded subscribe generations before dispatching queued send()", async () => {
    const { link, transport } = createHarness();
    link.connect();
    await flush();
    expect(transport.sent.filter((f) => f.type === "sub")).toHaveLength(1);

    link.send({ type: "message", content: "queued" });
    transport.emitReopen();
    await flush();

    const subs = transport.sent.filter((f): f is Extract<typeof f, { type: "sub" }> => f.type === "sub");
    expect(subs).toHaveLength(2);
    transport.emit({ type: "snapshot", id: subs[0].id, events: [] });
    await flush();
    expect(transport.sent.filter((f) => f.type === "call")).toHaveLength(0);

    transport.emit({ type: "snapshot", id: subs[1].id, events: [] });
    await flush();
    const calls = transport.sent.filter((f): f is Extract<typeof f, { type: "call" }> => f.type === "call");
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("chat.send");
  });

  it("avoids duplicate sub when connect() runs while transport is already closed and reconnecting", async () => {
    const { link, transport, handlers } = createHarness();
    let releaseConnect!: () => void;
    transport.closeInfo = { reason: "closed" };
    transport.connect = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseConnect = resolve;
        }),
    );

    link.connect();
    await flush();
    expect(transport.sent.filter((f) => f.type === "sub")).toHaveLength(0);

    transport.connect = vi.fn(async () => {});
    transport.emitReopen();
    releaseConnect();
    await flush();

    const subs = transport.sent.filter((f): f is Extract<typeof f, { type: "sub" }> => f.type === "sub");
    expect(subs).toHaveLength(1);
    transport.emit({ type: "snapshot", id: subs[0].id, events: [] });
    await flush();
    expect(link.isOpen()).toBe(true);
    expect(handlers.onOpen).toHaveBeenCalledTimes(1);
  });

  it("extracts valid errorCode from sub and chat RPC error data and ignores invalid values", async () => {
    const { link: subLink, transport: subTransport, handlers: subHandlers } = createHarness();
    subLink.connect();
    await flush();
    const sub = subTransport.sent.find((f): f is Extract<typeof f, { type: "sub" }> => f.type === "sub");
    subTransport.emit({
      type: "result",
      id: sub!.id,
      ok: false,
      error: { code: 100, message: "Unknown project", data: { errorCode: "RUNTIME_CLOSED" } },
    });
    await flush();
    expect(subHandlers.onFrame).toHaveBeenCalledWith({
      kind: "event",
      event: {
        type: "error",
        message: "Unknown project",
        code: "RUNTIME_CLOSED",
      },
    });

    const { link: callLink, transport: callTransport, handlers: callHandlers } = createHarness();
    callLink.connect();
    await flush();
    callTransport.emit({ type: "snapshot", id: 1, events: [] });
    await flush();

    callLink.send({ type: "message", content: "first" });
    await flush();
    const firstCall = callTransport.sent.find((f): f is Extract<typeof f, { type: "call" }> => f.type === "call");
    callTransport.emit({
      type: "result",
      id: firstCall!.id,
      ok: false,
      error: { code: 102, message: "already running", data: { errorCode: "SESSION_BUSY" } },
    });
    await flush();
    expect(callHandlers.onFrame).toHaveBeenCalledWith({
      kind: "event",
      event: {
        type: "error",
        message: "already running",
        code: "SESSION_BUSY",
      },
    });

    callLink.send({ type: "message", content: "second" });
    await flush();
    const calls = callTransport.sent.filter((f): f is Extract<typeof f, { type: "call" }> => f.type === "call");
    callTransport.emit({
      type: "result",
      id: calls[1]!.id,
      ok: false,
      error: { code: 102, message: "weird error", data: { errorCode: "NOT_A_REAL_CODE" } },
    });
    await flush();
    expect(callHandlers.onFrame).toHaveBeenLastCalledWith({
      kind: "event",
      event: {
        type: "error",
        message: "weird error",
      },
    });
  });
});
