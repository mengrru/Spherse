import { describe, expect, it } from "vitest";
import { GLOBAL_BUS_PROJECT_ID, busScope } from "@spherse/contracts";
import { RpcAppError } from "../../host/index.js";
import { createFixture } from "./connection-test-support.js";

const AGENT_SCOPE = busScope("p1", "agent");
const DEBUG_SCOPE = busScope(GLOBAL_BUS_PROJECT_ID, "debug");

describe("RpcConnectionHandler bus subscriptions", () => {
  it("rejects scopes that are neither chat nor bus with -32000", () => {
    const h = createFixture();

    h.receive({ type: "sub", id: 31, scope: "trigger:p1" });

    expect(h.frames()).toEqual([
      { type: "result", id: 31, ok: false, error: { code: -32000, message: "Scope not supported: trigger:p1" } },
    ]);
    expect(h.resolveProject).not.toHaveBeenCalled();
  });

  it("subscribes project channels through the bus source and acks with an empty snapshot", () => {
    const h = createFixture();

    h.receive({ type: "sub", id: 21, scope: AGENT_SCOPE });

    expect(h.frames()).toEqual([{ type: "snapshot", id: 21, events: [] }]);
    expect(h.agent.emits.size).toBe(1);
    expect(h.debug.emits.size).toBe(0);
  });

  it("routes the global scope to the host-level table without resolving a project", () => {
    const h = createFixture();

    h.receive({ type: "sub", id: 21, scope: DEBUG_SCOPE });

    expect(h.frames()).toEqual([{ type: "snapshot", id: 21, events: [] }]);
    expect(h.debug.emits.size).toBe(1);
    expect(h.resolveProject).not.toHaveBeenCalled();
  });

  it("forwards bus events as rpc event frames", () => {
    const h = createFixture();
    h.receive({ type: "sub", id: 21, scope: AGENT_SCOPE });

    h.agent.emit({ type: "agent_updated", payload: { agentId: "a1", action: "created" } });

    expect(h.frames()[1]).toEqual({
      type: "event",
      scope: AGENT_SCOPE,
      event: "agent_updated",
      payload: { agentId: "a1", action: "created" },
      ts: expect.any(Number),
    });
  });

  it("delivers -32000 when the addressed table does not provide the channel", () => {
    const h = createFixture();

    for (const [id, scope, channel] of [
      [21, busScope("p1", "debug"), "debug"],
      [22, busScope(GLOBAL_BUS_PROJECT_ID, "agent"), "agent"],
    ] as const) {
      h.receive({ type: "sub", id, scope });

      expect(h.frames().at(-1)).toEqual({
        type: "result",
        id,
        ok: false,
        error: { code: -32000, message: `Unsupported bus channel: ${channel}` },
      });
    }

    expect(h.agent.emits.size).toBe(0);
    expect(h.debug.emits.size).toBe(0);
  });

  it("delivers 100 when the project is unknown", () => {
    const h = createFixture();

    h.receive({ type: "sub", id: 23, scope: busScope("nobody", "agent") });

    expect(h.frames()).toEqual([
      { type: "result", id: 23, ok: false, error: { code: 100, message: "Unknown project: nobody" } },
    ]);
    expect(h.agent.emits.size).toBe(0);
  });

  it("delivers the code and message of a provider that refuses the subscription", () => {
    const refused = createFixture({
      attach: () => {
        throw new RpcAppError(100, "watcher unavailable");
      },
    });
    const broken = createFixture({
      attach: () => {
        throw new Error("watch boom");
      },
    });

    refused.receive({ type: "sub", id: 21, scope: AGENT_SCOPE });
    broken.receive({ type: "sub", id: 21, scope: AGENT_SCOPE });

    expect(refused.frames()).toEqual([
      { type: "result", id: 21, ok: false, error: { code: 100, message: "watcher unavailable" } },
    ]);
    expect(broken.frames()).toEqual([
      { type: "result", id: 21, ok: false, error: { code: -32603, message: "watch boom" } },
    ]);
  });

  it("releases the previous subscription when the same scope is subscribed again", () => {
    const h = createFixture();

    h.receive({ type: "sub", id: 21, scope: AGENT_SCOPE });
    h.receive({ type: "sub", id: 22, scope: AGENT_SCOPE });

    expect(h.frames()[1]).toEqual({ type: "snapshot", id: 22, events: [] });
    expect(h.agent.detachCalls()).toBe(1);
  });

  it("detaches bus subscriptions on unsub and when the connection closes", () => {
    const h = createFixture();
    h.receive({ type: "sub", id: 21, scope: AGENT_SCOPE });
    h.receive({ type: "sub", id: 22, scope: DEBUG_SCOPE });

    h.receive({ type: "unsub", id: 23, scope: AGENT_SCOPE });

    expect(h.frames()[2]).toEqual({ type: "result", id: 23, ok: true, data: { ok: true } });
    expect(h.agent.detachCalls()).toBe(1);
    expect(h.debug.detachCalls()).toBe(0);

    h.receive({ type: "unsub", id: 24, scope: AGENT_SCOPE });
    expect(h.agent.detachCalls()).toBe(1);

    h.handler.onClose();

    expect(h.agent.detachCalls()).toBe(1);
    expect(h.debug.detachCalls()).toBe(1);
  });

  it("detaches every bus subscription on a close frame, without answering it", () => {
    const h = createFixture();
    h.receive({ type: "sub", id: 21, scope: AGENT_SCOPE });
    h.receive({ type: "sub", id: 22, scope: DEBUG_SCOPE });

    h.receive({ type: "close" });

    expect(h.agent.detachCalls()).toBe(1);
    expect(h.debug.detachCalls()).toBe(1);
    expect(h.frames().map((frame) => frame.type)).toEqual(["snapshot", "snapshot"]);
  });
});
