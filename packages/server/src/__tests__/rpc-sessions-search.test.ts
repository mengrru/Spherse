import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionSearchHit } from "@spherse/contracts";
import { sessionsGroup } from "@spherse/rpc/methods";
import { callMethod, mountProjectGroup, type DispatcherHarness } from "./rpc-test-support.js";

function hit(overrides: Partial<SessionSearchHit> = {}): SessionSearchHit {
  return {
    agentId: "a1",
    sessionId: "s1",
    sessionTitle: "session",
    seq: 3,
    role: "user",
    snippet: "…needle…",
    time: 100,
    ...overrides,
  };
}

let harness: DispatcherHarness;
let sessions: { searchProjectMessages: ReturnType<typeof vi.fn> };

beforeEach(async () => {
  sessions = { searchProjectMessages: vi.fn(() => [hit()]) };
  harness = await mountProjectGroup(sessionsGroup, { services: { sessions } });
});

describe("sessions.search", () => {
  it("passes q and the default limit to the manager", async () => {
    const frame = await callMethod(harness, "sessions.search", { projectId: "p1", q: "needle" });
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect(frame.data).toEqual({ results: [hit()] });
    expect(sessions.searchProjectMessages).toHaveBeenCalledWith("needle", 50);
  });

  it("passes a trimmed q through to the manager", async () => {
    const frame = await callMethod(harness, "sessions.search", { projectId: "p1", q: "  needle  " });
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect(sessions.searchProjectMessages).toHaveBeenCalledWith("needle", 50);
  });

  it("returns empty results without calling the manager for blank q", async () => {
    const frame = await callMethod(harness, "sessions.search", { projectId: "p1", q: "  " });
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect(frame.data).toEqual({ results: [] });
    expect(sessions.searchProjectMessages).not.toHaveBeenCalled();
  });

  it("accepts limit at both bounds", async () => {
    await callMethod(harness, "sessions.search", { projectId: "p1", q: "a", limit: 1 });
    expect(sessions.searchProjectMessages).toHaveBeenLastCalledWith("a", 1);

    await callMethod(harness, "sessions.search", { projectId: "p1", q: "a", limit: 100 });
    expect(sessions.searchProjectMessages).toHaveBeenLastCalledWith("a", 100);
  });

  it("rejects a limit above 100 with invalid params instead of clamping", async () => {
    const frame = await callMethod(harness, "sessions.search", { projectId: "p1", q: "a", limit: 500 });
    expect(frame).toMatchObject({ type: "result", ok: false, error: { code: -32602 } });
    expect(sessions.searchProjectMessages).not.toHaveBeenCalled();
  });

  it("rejects a limit below 1 with invalid params instead of clamping", async () => {
    const frame = await callMethod(harness, "sessions.search", { projectId: "p1", q: "a", limit: 0 });
    expect(frame).toMatchObject({ type: "result", ok: false, error: { code: -32602 } });
    expect(sessions.searchProjectMessages).not.toHaveBeenCalled();
  });

  it("rejects a non-integer limit with invalid params instead of falling back to the default", async () => {
    const frame = await callMethod(harness, "sessions.search", { projectId: "p1", q: "a", limit: "50" });
    expect(frame).toMatchObject({ type: "result", ok: false, error: { code: -32602 } });
    expect(sessions.searchProjectMessages).not.toHaveBeenCalled();
  });

  it("omits hits without a session title so the contract parses", async () => {
    (
      sessions.searchProjectMessages as ReturnType<typeof vi.fn>
    ).mockReturnValue([hit({ sessionTitle: undefined, snippet: "needle" })]);
    const frame = await callMethod(harness, "sessions.search", { projectId: "p1", q: "needle" });
    expect(frame).toMatchObject({ type: "result", ok: true });
    expect(frame.data).toEqual({
      results: [{ agentId: "a1", sessionId: "s1", seq: 3, role: "user", snippet: "needle", time: 100 }],
    });
  });
});
