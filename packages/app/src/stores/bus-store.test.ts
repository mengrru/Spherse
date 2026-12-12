import { beforeEach, describe, expect, it, vi } from "vitest";
import { useBusStore } from "./bus-store";
import { installFakeRpc } from "../test/rpc";

vi.mock("../lib/rpc/shared", async (importOriginal) =>
  (await import("../test/rpc")).mockSharedRpcClient(importOriginal));
vi.mock("../lib/host-bridge", () => ({}));

function bridge(baseUrl = "http://x") {
  return {
    getServerBaseUrl: vi.fn(async () => baseUrl),
    getServerAccessToken: vi.fn(async () => null),
  } as never;
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("bus store", () => {
  beforeEach(() => {
    useBusStore.getState().teardown();
    vi.clearAllMocks();
  });

  it("subscribes bus scopes and dispatches events by project+channel", async () => {
    const { transport } = installFakeRpc();
    await useBusStore.getState().init(bridge());
    await tick();

    const handler = vi.fn();
    useBusStore.getState().addHandler("p1", "trigger", handler);
    await tick();
    expect(transport.sent).toContainEqual({
      type: "sub",
      id: 1,
      scope: "bus:p1:trigger",
    });
    transport.emit({ type: "snapshot", id: 1, events: [] });
    await tick();

    transport.emit({
      type: "event",
      scope: "bus:p1:trigger",
      event: "trigger_triggered",
      payload: { triggerId: "t1" },
      ts: 1,
    });
    expect(handler).toHaveBeenCalledWith("trigger_triggered", { triggerId: "t1" });
  });

  it("subscribes handlers registered before init when the bus binds", async () => {
    const { transport } = installFakeRpc();
    const handler = vi.fn();
    useBusStore.getState().addHandler("p1", "agent", handler);
    expect(transport.sent).toHaveLength(0);

    await useBusStore.getState().init(bridge());
    await tick();
    expect(transport.sent).toContainEqual({ type: "sub", id: 1, scope: "bus:p1:agent" });

    transport.emit({ type: "snapshot", id: 1, events: [] });
    transport.emit({
      type: "event",
      scope: "bus:p1:agent",
      event: "agent_updated",
      payload: { action: "created" },
      ts: 1,
    });
    expect(handler).toHaveBeenCalledWith("agent_updated", { action: "created" });
  });

  it("removing the last handler unsubscribes the scope", async () => {
    const { transport } = installFakeRpc();
    await useBusStore.getState().init(bridge());
    await tick();

    const handler = vi.fn();
    useBusStore.getState().addHandler("p1", "session", handler);
    await tick();
    useBusStore.getState().removeHandler("p1", "session", handler);
    await tick();
    const unsubs = transport.sent.filter((f) => f.type === "unsub");
    expect(unsubs).toHaveLength(1);
    expect(unsubs[0]).toMatchObject({ scope: "bus:p1:session" });
  });

  it("emits trigger events through the bus method", async () => {
    const { transport } = installFakeRpc();
    await useBusStore.getState().init(bridge());
    await tick();
    useBusStore.getState().emitAgentTriggerEvent("p1", "user-event", "data");
    await tick();
    expect(transport.sent).toContainEqual({
      type: "call",
      id: 1,
      method: "bus.emitTriggerEvent",
      params: { projectId: "p1", eventName: "user-event", payload: "data" },
    });
  });

  it("resubscribes all scopes on reopen and bumps resumedAt", async () => {
    const { transport } = installFakeRpc();
    await useBusStore.getState().init(bridge());
    await tick();
    const handler = vi.fn();
    useBusStore.getState().addHandler("p1", "agent", handler);
    await tick();
    transport.emit({ type: "snapshot", id: 1, events: [] });
    await tick();

    const before = useBusStore.getState().resumedAt;
    transport.emitReopen();
    await tick();
    const subs = transport.sent.filter((f) => f.type === "sub");
    expect(subs).toHaveLength(2);
    expect(useBusStore.getState().resumedAt).toBeGreaterThanOrEqual(before ?? 0);
    expect(useBusStore.getState().status).toBe("open");
  });

  it("resumeProbe asks the transport to probe the live connection", async () => {
    const { transport } = installFakeRpc();
    await useBusStore.getState().init(bridge());
    await tick();
    useBusStore.getState().resumeProbe();
    expect(transport.probe).toHaveBeenCalledTimes(1);
  });

  it("resumeProbe is a no-op before the bus is bound", () => {
    const { transport } = installFakeRpc();
    expect(() => useBusStore.getState().resumeProbe()).not.toThrow();
    expect(transport.probe).not.toHaveBeenCalled();
  });

  it("re-binding on the same shared client dispatches each event exactly once", async () => {
    const { transport } = installFakeRpc();
    const agentUpdated = () => ({
      type: "event" as const,
      scope: "bus:p1:agent",
      event: "agent_updated",
      payload: { action: "created" },
      ts: 1,
    });
    const first = vi.fn();
    useBusStore.getState().addHandler("p1", "agent", first);
    await useBusStore.getState().init(bridge());
    await tick();
    transport.emit(agentUpdated());
    expect(first).toHaveBeenCalledTimes(1);

    useBusStore.getState().teardown();
    const second = vi.fn();
    useBusStore.getState().addHandler("p1", "agent", second);
    transport.emit(agentUpdated());
    expect(second).not.toHaveBeenCalled();

    await useBusStore.getState().init(bridge());
    await tick();
    transport.emit(agentUpdated());
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledTimes(1);
  });

  it("serializes concurrent init() calls without leaking duplicate listeners", async () => {
    const { transport } = installFakeRpc();
    let releaseUrl!: (url: string) => void;
    const slowBridge = {
      getServerBaseUrl: vi
        .fn<() => Promise<string>>()
        .mockImplementationOnce(
          () =>
            new Promise<string>((resolve) => {
              releaseUrl = resolve;
            }),
        )
        .mockResolvedValue("http://x"),
      getServerAccessToken: vi.fn(async () => "tok-1"),
    } as never;

    const handler = vi.fn();
    useBusStore.getState().addHandler("p1", "agent", handler);
    const p1 = useBusStore.getState().init(slowBridge);
    const p2 = useBusStore.getState().init(slowBridge);
    await tick();
    releaseUrl("http://x");
    await Promise.all([p1, p2]);
    await tick();

    transport.emit({
      type: "event",
      scope: "bus:p1:agent",
      event: "agent_updated",
      payload: { action: "created" },
      ts: 1,
    });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("aborts in-flight init when teardown() runs while awaiting baseUrl", async () => {
    const { transport } = installFakeRpc();
    let releaseUrl!: (url: string) => void;
    const slowBridge = {
      getServerBaseUrl: vi.fn(
        () =>
          new Promise<string>((resolve) => {
            releaseUrl = resolve;
          }),
      ),
      getServerAccessToken: vi.fn(async () => null),
    } as never;

    const pending = useBusStore.getState().init(slowBridge);
    await tick();
    useBusStore.getState().teardown();
    releaseUrl("http://x");
    await pending;

    expect(useBusStore.getState().status).toBe("idle");
    expect(transport.sent).toHaveLength(0);
  });

  it("propagates failed/fatal close status and reconnects cleanly on subsequent init()", async () => {
    const { transport } = installFakeRpc();
    await useBusStore.getState().init(bridge());
    await tick();

    transport.emitClosed({ reason: "failed" });
    expect(useBusStore.getState().status).toBe("failed");

    await useBusStore.getState().init(bridge());
    expect(transport.reconnect).toHaveBeenCalledTimes(1);
    expect(useBusStore.getState().status).toBe("open");

    transport.emitClosed({ reason: "fatal", closeCode: 4401 });
    expect(useBusStore.getState().status).toBe("fatal");
  });

  it("does not leave unhandled rejections when initial connect fails", async () => {
    const { transport } = installFakeRpc();
    transport.closeInfo = { reason: "failed" };
    transport.connect.mockRejectedValueOnce(new Error("rpc transport failed"));

    await expect(useBusStore.getState().init(bridge())).resolves.toBeUndefined();
    expect(useBusStore.getState().status).toBe("failed");
  });

  it("switches to a new baseUrl and replays existing handlers", async () => {
    const { transport } = installFakeRpc();
    const handler = vi.fn();
    useBusStore.getState().addHandler("p1", "agent", handler);
    await useBusStore.getState().init(bridge("http://server-a"));
    await tick();

    const next = installFakeRpc();
    await useBusStore.getState().init(bridge("http://server-b"));
    await tick();

    expect(next.transport.sent).toContainEqual({ type: "sub", id: 1, scope: "bus:p1:agent" });
    next.transport.emit({
      type: "event",
      scope: "bus:p1:agent",
      event: "agent_updated",
      payload: { action: "updated" },
      ts: 2,
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(transport.sent.some((f) => f.type === "unsub")).toBe(true);
  });

  it("does not block switching to a new baseUrl while a previous connect() is still pending", async () => {
    const first = installFakeRpc();
    let releaseFirstConnect!: () => void;
    first.transport.connect.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseFirstConnect = resolve;
        }),
    );

    const firstInit = useBusStore.getState().init(bridge("http://server-a"));
    await tick();
    expect(useBusStore.getState().status).toBe("connecting");

    installFakeRpc();
    await useBusStore.getState().init(bridge("http://server-b"));
    expect(useBusStore.getState().status).toBe("open");

    releaseFirstConnect();
    await firstInit;
    expect(useBusStore.getState().status).toBe("open");
  });

  it("does not double-bump resumedAt when onReopen already marked bus open during reconnect()", async () => {
    const { transport } = installFakeRpc();
    await useBusStore.getState().init(bridge());
    await tick();
    transport.emitClosed({ reason: "failed" });

    const observedResumedAt: Array<number | null> = [];
    const unsubscribe = useBusStore.subscribe((state, prev) => {
      if (state.resumedAt !== prev.resumedAt) observedResumedAt.push(state.resumedAt);
    });

    transport.reconnect.mockImplementationOnce(async () => {
      transport.emitReopen();
    });
    await useBusStore.getState().init(bridge());
    unsubscribe();

    expect(observedResumedAt).toHaveLength(1);
  });
});
