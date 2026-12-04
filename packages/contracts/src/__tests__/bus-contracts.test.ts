import { describe, expect, it } from "vitest";
import { parseContract, parseTriggerServerEvent, schemas } from "../index.js";

describe("bus event payload contract", () => {
  it("accepts trigger_triggered payload", () => {
    const payload = { agentId: "a1", triggerId: "t1", triggeredAt: 123 };
    expect(parseContract(schemas.triggerTriggeredPayload, payload)).toEqual(payload);
  });

  it("accepts trigger_triggered payload with optional sessionId and eventName", () => {
    const payload = { agentId: "a1", triggerId: "t1", sessionId: "sess1", eventName: "evt", triggeredAt: 1 };
    expect(parseContract(schemas.triggerTriggeredPayload, payload)).toEqual(payload);
  });

  it("accepts trigger_completed payload", () => {
    const payload = { agentId: "a1", triggerId: "t1", sessionId: "sess1", status: "success" };
    expect(parseContract(schemas.triggerCompletedPayload, payload)).toEqual(payload);
  });

  it("accepts trigger_failed payload", () => {
    const payload = { agentId: "a1", triggerId: "t1", error: "boom" };
    expect(parseContract(schemas.triggerFailedPayload, payload)).toEqual(payload);
  });

  it("accepts trigger_updated payload with optional trigger", () => {
    const payload = { agentId: "a1", triggerId: "t1" };
    expect(parseContract(schemas.triggerUpdatedPayload, payload)).toEqual(payload);
  });

  it("accepts agent_updated payload", () => {
    const payload = { agentId: "a1", action: "created" };
    expect(parseContract(schemas.agentUpdatedPayload, payload)).toEqual(payload);
  });

  it("rejects an unknown agent_updated action", () => {
    expect(() =>
      parseContract(schemas.agentUpdatedPayload, { agentId: "a1", action: "renamed" }),
    ).toThrow();
  });

  it("accepts session_updated payload", () => {
    const payload = { agentId: "a1", sessionId: "s1", action: "updated" };
    expect(parseContract(schemas.sessionUpdatedPayload, payload)).toEqual(payload);
  });

  it("rejects session_updated with an unknown action", () => {
    expect(() =>
      parseContract(schemas.sessionUpdatedPayload, { agentId: "a1", sessionId: "s1", action: "renamed" }),
    ).toThrow();
  });

  it("rejects session_updated missing sessionId", () => {
    expect(() =>
      parseContract(schemas.sessionUpdatedPayload, { agentId: "a1", action: "deleted" }),
    ).toThrow(/Invalid payload/);
  });

  it("accepts fs-watch change payload", () => {
    const payload = { eventType: "rename", path: "/a/b.md" };
    expect(parseContract(schemas.fsWatchChangeEvent, payload)).toEqual(payload);
  });

  it("accepts debug log payload", () => {
    const payload = { line: "hello" };
    expect(parseContract(schemas.debugLogEvent, payload)).toEqual(payload);
  });

  it("rejects trigger_triggered payload missing agentId", () => {
    expect(() =>
      parseContract(schemas.triggerTriggeredPayload, { triggerId: "t1", triggeredAt: 1 }),
    ).toThrow(/Invalid payload/);
  });

  it("rejects trigger_completed with wrong status", () => {
    expect(() =>
      parseContract(schemas.triggerCompletedPayload, {
        agentId: "a1",
        triggerId: "t1",
        sessionId: "x",
        status: "failed",
      }),
    ).toThrow(/Invalid payload/);
  });

  it("rejects non-object payloads", () => {
    expect(() => parseContract(schemas.agentUpdatedPayload, "nope")).toThrow(/Invalid payload/);
    expect(() => parseContract(schemas.agentUpdatedPayload, null)).toThrow(/Invalid payload/);
    expect(() => parseContract(schemas.agentUpdatedPayload, 42)).toThrow(/Invalid payload/);
  });
});

describe("trigger server event contract", () => {
  it("accepts trigger_triggered shape", () => {
    expect(
      parseTriggerServerEvent({
        type: "trigger_triggered",
        agentId: "a1",
        triggerId: "t1",
        triggeredAt: 5,
      }),
    ).toEqual({
      type: "trigger_triggered",
      agentId: "a1",
      triggerId: "t1",
      triggeredAt: 5,
    });
  });

  it("accepts trigger_failed shape", () => {
    expect(
      parseTriggerServerEvent({
        type: "trigger_failed",
        agentId: "a1",
        triggerId: "t1",
        error: "boom",
      }),
    ).toEqual({
      type: "trigger_failed",
      agentId: "a1",
      triggerId: "t1",
      error: "boom",
    });
  });

  it("rejects malformed trigger event", () => {
    expect(() =>
      parseTriggerServerEvent({ type: "trigger_failed", agentId: "a1" }),
    ).toThrow(/Invalid payload/);
  });
});
