import { afterEach, describe, expect, it, vi } from "vitest";
import { SESSION_DRAIN_TIMEOUT_MS } from "../../services/session/session-runner.js";
import { TEST_AGENT_PROFILE, assistantMessage, sessionFiberOf, sessionFibers } from "./sessions-helpers.js";
import { errors, openHarness, pluginOf, type Harness } from "./plugins-helpers.js";

describe("session drain timeout", () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    vi.useRealTimers();
    await harness?.close();
    harness = undefined;
  });

  it("pins the drain bound at 10s", () => {
    expect(SESSION_DRAIN_TIMEOUT_MS).toBe(10_000);
  });

  it("dispose waits at most SESSION_DRAIN_TIMEOUT_MS for an aborted turn that never settles, then logs an error and releases the session", async () => {
    const h = await openHarness({ profile: TEST_AGENT_PROFILE });
    harness = h;
    const hanging = h.stubs.hanging();
    const closed: string[] = [];
    h.opened.handle.ctx.on("session/closed", (scope) => closed.push(scope.sessionId));
    const sessionId = await h.sessions().createSession(h.agentId);

    let sendState = "pending";
    void h.sessions().sendMessage(sessionId, "hi", [], () => {}).then(
      () => (sendState = "resolved"),
      () => (sendState = "rejected"),
    );
    await vi.waitFor(() => expect(hanging.started()).toBe(1));

    vi.useFakeTimers();
    const disposing = h.sessions().destroySession(sessionId);
    let disposeState = "pending";
    void disposing.then(() => (disposeState = "resolved"));
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
    expect(disposeState).toBe("pending");
    expect(closed).toEqual([]);
    expect(errors(h.entries).filter((text) => text.includes("did not settle"))).toEqual([]);

    await vi.advanceTimersByTimeAsync(SESSION_DRAIN_TIMEOUT_MS);
    await vi.waitFor(() => expect(disposeState).toBe("resolved"));
    await disposing;

    expect(disposeState).toBe("resolved");
    expect(sendState).toBe("pending");
    expect(closed).toEqual([sessionId]);
    expect(h.sessions().hasActiveSession(sessionId)).toBe(false);
    expect(sessionFibers(h.opened)).toEqual([]);
    expect(errors(h.entries).filter((text) => text.includes(`session ${sessionId} did not settle within 10000ms after abort; releasing anyway`))).toHaveLength(1);
  });

  it("a turn that honors abort still settles by itself and no timeout error is logged", async () => {
    const h = await openHarness({ profile: TEST_AGENT_PROFILE });
    harness = h;
    const gate = h.stubs.gated();
    const sessionId = await h.sessions().createSession(h.agentId);
    const send = h.sessions().sendMessage(sessionId, "hi", [], () => {});
    await vi.waitFor(() => expect(gate.started()).toBe(1));

    await h.sessions().destroySession(sessionId);
    await send;

    expect(await h.sessions().getSessionLastSeq(h.agentId, sessionId)).toBe(3);
    expect(sessionFiberOf(h.opened, sessionId)).toBeUndefined();
    expect(errors(h.entries).filter((text) => text.includes("did not settle"))).toEqual([]);
  });

  it("also bounds a turn stuck in a preflight hook that cannot observe the abort", async () => {
    let started = false;
    let release: (() => void) | undefined;
    const h = await openHarness({
      profile: TEST_AGENT_PROFILE,
      plugins: [
        pluginOf("stuck-turn-start", (ctx) => {
          ctx.on("agent/turn/before", () => {
            started = true;
            return new Promise<void>((resolve) => {
              release = resolve;
            });
          });
        }),
      ],
    });
    harness = h;
    h.stubs.scripted([assistantMessage("ok")]);
    const sessionId = await h.sessions().createSession(h.agentId);

    vi.useFakeTimers();
    const send = h.sessions().sendMessage(sessionId, "hi", [], () => {}).then(
      () => "resolved",
      (err: unknown) => `rejected:${(err as Error).message}`,
    );
    await vi.waitFor(() => expect(started).toBe(true));
    const disposing = h.sessions().destroySession(sessionId);
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
    await vi.advanceTimersByTimeAsync(SESSION_DRAIN_TIMEOUT_MS);
    await disposing;
    vi.useRealTimers();

    expect(sessionFibers(h.opened)).toEqual([]);
    expect(errors(h.entries).some((text) => text.includes("did not settle within 10000ms"))).toBe(true);

    release?.();
    await expect(send).resolves.toBe(`rejected:Session "${sessionId}" is not available`);
    expect(await h.sessions().getSessionLastSeq(h.agentId, sessionId)).toBe(-1);
  });
});
