import { beforeEach, describe, expect, it, vi } from "vitest";
import { sessionsGroup } from "@spherse/rpc/methods";
import { callMethod, mountProjectGroup, type DispatcherHarness } from "./rpc-test-support.js";

let harness: DispatcherHarness;
let sessions: { createSession: ReturnType<typeof vi.fn> };

beforeEach(async () => {
  sessions = { createSession: vi.fn().mockResolvedValue("session-new") };
  harness = await mountProjectGroup(sessionsGroup, { services: { sessions } });
});

describe("sessions.create", () => {
  it("creates a session without a title and responds with sessionId", async () => {
    const frame = await callMethod(harness, "sessions.create", { projectId: "p1", agentId: "a1" });
    expect(frame).toMatchObject({ type: "result", ok: true, data: { sessionId: "session-new" } });
    expect(sessions.createSession).toHaveBeenCalledWith("a1", undefined, undefined);
  });

  it("passes the request title through to sessions.createSession", async () => {
    const frame = await callMethod(harness, "sessions.create", {
      projectId: "p1",
      agentId: "a1",
      title: "Trip Plan",
    });
    expect(frame).toMatchObject({ type: "result", ok: true, data: { sessionId: "session-new" } });
    expect(sessions.createSession).toHaveBeenCalledWith("a1", undefined, "Trip Plan");
  });

  it("rejects an empty title with invalid params", async () => {
    const frame = await callMethod(harness, "sessions.create", { projectId: "p1", agentId: "a1", title: "" });
    expect(frame).toMatchObject({ type: "result", ok: false, error: { code: -32602 } });
    expect(sessions.createSession).not.toHaveBeenCalled();
  });

  it("rejects a non-string title with invalid params", async () => {
    const frame = await callMethod(harness, "sessions.create", {
      projectId: "p1",
      agentId: "a1",
      title: { nope: true },
    });
    expect(frame).toMatchObject({ type: "result", ok: false, error: { code: -32602 } });
    expect(sessions.createSession).not.toHaveBeenCalled();
  });
});
