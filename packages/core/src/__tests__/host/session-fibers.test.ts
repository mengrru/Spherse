import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerSessionResourceCleanup } from "@earendil-works/pi-ai/session-resources";
import { FIBER_STATE_CODE, symbols, type Context as Ctx } from "../../cordis.js";
import { NotFoundError } from "../../errors.js";
import { closeProject, openTempProject, type OpenedProject } from "../helpers.js";
import {
  TEST_AGENT_PROFILE,
  createTestAgent,
  rawService,
  sessionFiberOf,
  sessionFibers,
  stubModels,
  unwrap,
  type ModelStubs,
} from "./sessions-helpers.js";

describe("session fibers", () => {
  let opened: OpenedProject;
  let stubs: ModelStubs;
  let agentId: string;

  beforeEach(async () => {
    opened = await openTempProject({ existing: true, runConfig: { defaultModel: "openai/gpt-4o" } });
    stubs = stubModels(opened);
    stubs.scripted([{ role: "assistant", content: [], timestamp: 0 } as never]);
    agentId = (await createTestAgent(opened)).id;
  });

  afterEach(async () => {
    stubs.restore();
    vi.restoreAllMocks();
    await closeProject(opened);
  });

  const sessions = () => opened.handle.sessions;

  it("runs one isolated session fiber per session and provides the runner the service dispatches to", async () => {
    const first = await sessions().createSession(agentId);
    const second = await sessions().createSession(agentId);
    const firstFiber = sessionFiberOf(opened, first)!;
    const secondFiber = sessionFiberOf(opened, second)!;

    expect(sessionFibers(opened)).toHaveLength(2);
    expect(firstFiber).not.toBe(secondFiber);
    expect(firstFiber.name).toBe("session");
    expect(firstFiber.state).toBe(FIBER_STATE_CODE.ACTIVE);
    expect(firstFiber.parent.fiber.name).toBe("SessionsService");
    expect(firstFiber.ctx.session).not.toBe(secondFiber.ctx.session);
    expect(firstFiber.ctx.session.getAgentId()).toBe(agentId);
    expect(Reflect.get(firstFiber.ctx, symbols.isolate).session).not.toBe(
      Reflect.get(secondFiber.ctx, symbols.isolate).session,
    );
    expect(unwrap(firstFiber.ctx.sessions)).toBe(unwrap(sessions()));
    expect(unwrap(firstFiber.ctx.agents)).toBe(unwrap(opened.handle.agents));
    expect(unwrap(firstFiber.ctx.project)).toBe(unwrap(opened.handle.project));
    expect(unwrap(firstFiber.ctx.access)).toBe(unwrap(opened.handle.access));
    expect(unwrap(firstFiber.ctx.models)).toBe(unwrap(opened.host.models));
    expect(unwrap(secondFiber.ctx.sessions)).toBe(unwrap(sessions()));

    const firstEvents: string[] = [];
    const secondEvents: string[] = [];
    firstFiber.ctx.session.subscribeEvents((event) => firstEvents.push(event.type));
    secondFiber.ctx.session.subscribeEvents((event) => secondEvents.push(event.type));
    await sessions().sendMessage(first, "hi", [], () => {});

    expect(firstEvents).toEqual(["user/message", "turn/start", "assistant/message", "turn/end"]);
    expect(secondEvents).toEqual([]);

    expect(sessions().releaseSession(second)).toBe(true);
    await vi.waitFor(() => expect(sessionFibers(opened)).toEqual([firstFiber]));
    expect(firstFiber.state).toBe(FIBER_STATE_CODE.ACTIVE);
    expect(sessions().hasActiveSession(first)).toBe(true);
  });

  it("keeps the session service out of the project scope", async () => {
    const sessionId = await sessions().createSession(agentId);

    expect(() => opened.handle.ctx.session).toThrow(/without inject/);
    const apply = vi.fn();
    const probe = opened.handle.ctx.use({ name: "session-probe", inject: ["session"], apply });
    await probe;

    expect(probe.state).toBe(FIBER_STATE_CODE.PENDING);
    expect(apply).not.toHaveBeenCalled();
    await probe.dispose();
    expect(sessionFiberOf(opened, sessionId)?.ctx.session.getAgentId()).toBe(agentId);
  });

  it("lets a component under the session fiber read the runner and dispose with the session", async () => {
    const sessionId = await sessions().createSession(agentId);
    const fiber = sessionFiberOf(opened, sessionId)!;
    const seen: string[] = [];
    const tenant = fiber.ctx.use({
      name: "session-tenant",
      inject: ["session"],
      apply(ctx: Ctx) {
        seen.push(`tenant:${ctx.session.getAgentId()}`);
        ctx.effect(() => () => seen.push("tenant cleaned"));
      },
    });
    await tenant;

    expect(seen).toEqual([`tenant:${agentId}`]);
    await sessions().destroySession(sessionId);

    expect(seen).toEqual([`tenant:${agentId}`, "tenant cleaned"]);
    expect(tenant.state).toBe(FIBER_STATE_CODE.DISPOSED);
  });

  it("dispatches session/closed exactly once per session and with its scope", async () => {
    const closed: Array<{ agentId: string; sessionId: string }> = [];
    opened.handle.ctx.on("session/closed", (scope) => closed.push({ agentId: scope.agentId, sessionId: scope.sessionId }));
    const sessionId = await sessions().createSession(agentId);

    await sessions().destroySession(sessionId);
    await sessions().destroySession(sessionId);

    expect(closed).toEqual([{ agentId, sessionId }]);
    expect(sessionFibers(opened)).toEqual([]);
  });
});

describe("session drain", () => {
  let opened: OpenedProject;
  let stubs: ModelStubs;
  let agentId: string;
  const facts: Array<{ sessionId: string; type: string; reason?: string }> = [];
  const closed: string[] = [];

  beforeEach(async () => {
    facts.length = 0;
    closed.length = 0;
    opened = await openTempProject({ existing: true, runConfig: { defaultModel: "openai/gpt-4o" } });
    stubs = stubModels(opened);
    agentId = (await createTestAgent(opened)).id;
    opened.host.ctx.on(
      "session/event",
      (scope, event) =>
        facts.push({ sessionId: scope.sessionId, type: event.type, reason: (event.data as { reason?: string }).reason }),
      { global: true },
    );
    opened.host.ctx.on("session/closed", (scope) => closed.push(scope.sessionId), { global: true });
  });

  afterEach(async () => {
    stubs.restore();
    vi.restoreAllMocks();
    await closeProject(opened);
  });

  const sessions = () => opened.handle.sessions;

  it("dispose aborts an in-flight turn, waits for it to settle and only then reports session/closed", async () => {
    const gate = stubs.gated();
    const sessionId = await sessions().createSession(agentId);
    let sendState = "pending";
    const send = sessions().sendMessage(sessionId, "hi", [], () => {}).then(
      () => (sendState = "resolved"),
      (err: unknown) => (sendState = `rejected:${(err as Error).message}`),
    );
    await vi.waitFor(() => expect(gate.started()).toBe(1));

    const disposing = sessions().destroySession(sessionId);
    await vi.waitFor(() => expect(sendState).not.toBe("pending"));
    await disposing;
    await send;

    expect(sendState).toBe("resolved");
    expect(facts).toEqual([
      { sessionId, type: "user/message", reason: undefined },
      { sessionId, type: "turn/start", reason: undefined },
      { sessionId, type: "assistant/message", reason: undefined },
      { sessionId, type: "turn/end", reason: "aborted" },
    ]);
    expect(closed).toEqual([sessionId]);
    expect(sessions().hasActiveSession(sessionId)).toBe(false);
    expect(await sessions().getSessionHistory(agentId, sessionId)).toHaveLength(2);
  });

  it("does not start a provider request for a turn whose session is destroyed during its preflight", async () => {
    const gate = stubs.gated();
    const sessionId = await sessions().createSession(agentId);
    await opened.handle.agents.update(agentId, TEST_AGENT_PROFILE.replace("Test agent for sessions.", "Reloaded prompt body."));
    const readIndex = vi.spyOn(rawService(opened.handle.project), "readIndex");
    let release!: () => void;
    readIndex.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          release = () => resolve("");
        }),
    );

    const send = sessions().sendMessage(sessionId, "hi", [], () => {});
    await vi.waitFor(() => expect(readIndex).toHaveBeenCalledTimes(1));
    const destroying = sessions().destroySession(sessionId);
    release();

    await expect(send).rejects.toThrow(`Session "${sessionId}" is not available`);
    await destroying;
    expect(gate.calls()).toHaveLength(0);
    expect(facts).toEqual([]);
    expect(closed).toEqual([sessionId]);
    expect(await sessions().getSessionLastSeq(agentId, sessionId)).toBe(-1);
  });

  it("refuses new turns once the session is closing", async () => {
    const sessionId = await sessions().createSession(agentId);
    const closing = sessions().destroySession(sessionId);
    const send = (): Promise<void> => sessions().sendMessage(sessionId, "late", [], () => {});

    await expect(send()).rejects.toThrow(/No active session/);
    await closing;
    await expect(send()).rejects.toThrow(/No active session/);
    expect(closed).toEqual([sessionId]);
  });

  it("drains the agent's sessions before the agent data is deleted and agent/deleted is broadcast", async () => {
    const gate = stubs.gated();
    const idle = await sessions().createSession(agentId);
    const busy = await sessions().createSession(agentId);
    const send = sessions().sendMessage(busy, "hi", [], () => {}).catch(() => undefined);
    await vi.waitFor(() => expect(gate.started()).toBe(1));
    const order: string[] = [];
    opened.host.ctx.on(
      "agent/deleted",
      (id) => {
        order.push(`agent/deleted:${id === agentId}:${sessions().hasActiveSession(busy)}:${facts.at(-1)?.type}`);
      },
      { global: true },
    );

    const deleting = opened.handle.deleteAgent(agentId);
    expect(opened.handle.agents.get(agentId)).toBeDefined();
    expect(order).toEqual([]);
    await send;
    await deleting;

    expect(closed.sort()).toEqual([idle, busy].sort());
    expect(order).toEqual(["agent/deleted:true:false:turn/end"]);
    expect(opened.handle.agents.get(agentId)).toBeUndefined();
    expect(sessionFibers(opened)).toEqual([]);
  });

  it("agents.delete drains the agent's sessions by itself, without the handle's orchestration", async () => {
    const gate = stubs.gated();
    const idle = await sessions().createSession(agentId);
    const busy = await sessions().createSession(agentId);
    const send = sessions().sendMessage(busy, "hi", [], () => {}).catch(() => undefined);
    await vi.waitFor(() => expect(gate.started()).toBe(1));
    const order: string[] = [];
    opened.host.ctx.on(
      "agent/deleted",
      (id) => {
        order.push(`agent/deleted:${id === agentId}:${sessions().hasActiveSession(busy)}:${facts.at(-1)?.type}`);
      },
      { global: true },
    );

    const deleting = opened.handle.agents.delete(agentId);
    expect(opened.handle.agents.get(agentId)).toBeDefined();
    expect(order).toEqual([]);
    await send;
    await deleting;

    expect(order).toEqual(["agent/deleted:true:false:turn/end"]);
    expect(closed.sort()).toEqual([idle, busy].sort());
    expect(opened.handle.agents.get(agentId)).toBeUndefined();
    expect(sessionFibers(opened)).toEqual([]);
  });

  it("a failing drain step aborts the deletion before the agent data is touched", async () => {
    const broadcast: string[] = [];
    opened.host.ctx.on("agent/deleted", (id) => void broadcast.push(id), { global: true });
    const removeFailing = opened.handle.agents.beforeDelete(() => {
      throw new Error("drain boom");
    });

    await expect(opened.handle.agents.delete(agentId)).rejects.toThrow("drain boom");

    expect(broadcast).toEqual([]);
    expect(opened.handle.agents.get(agentId)).toBeDefined();
    expect(opened.handle.agents.getProfile(agentId)?.name).toBe("Test Agent");

    removeFailing();
    await opened.handle.agents.delete(agentId);

    expect(opened.handle.agents.get(agentId)).toBeUndefined();
    expect(broadcast).toEqual([agentId]);
  });

  it("runs the sessions drain before later-registered drains and drops a drain with the fiber that registered it", async () => {
    const drained: string[] = [];
    const plugin = opened.handle.ctx.use({
      name: "delete-observer",
      inject: ["agents"],
      apply(ctx: Ctx) {
        ctx.agents.beforeDelete((id) => {
          drained.push(`${id}:${sessions().hasActiveSession(idle)}`);
        });
      },
    });
    await plugin;
    const idle = await sessions().createSession(agentId);

    await opened.handle.agents.delete(agentId);

    expect(drained).toEqual([`${agentId}:false`]);

    await plugin.dispose();
    const other = (await opened.handle.agents.create("other-agent", TEST_AGENT_PROFILE)).id;
    await opened.handle.agents.delete(other);

    expect(drained).toEqual([`${agentId}:false`]);
    expect(opened.handle.agents.list()).toEqual([]);
  });

  it.each(["project close", "agent deletion"] as const)(
    "does not dispatch agent/turn/after for a turn aborted by %s",
    async (cause) => {
      const gate = stubs.gated();
      const after: string[] = [];
      opened.host.ctx.on("agent/turn/after", (scope) => void after.push(scope.sessionId), { global: true });
      const sessionId = await sessions().createSession(agentId);
      const send = sessions().sendMessage(sessionId, "hi", [], () => {}).catch(() => undefined);
      await vi.waitFor(() => expect(gate.started()).toBe(1));

      if (cause === "project close") {
        await opened.handle.fiber.dispose();
      } else {
        await opened.handle.agents.delete(agentId);
      }
      await send;

      expect(after).toEqual([]);
      expect(facts.at(-1)).toMatchObject({ sessionId, type: "turn/end", reason: "aborted" });
      expect(closed).toEqual([sessionId]);
    },
  );

  it("closes the project in order: session drain → sessions cleanup → stores closed", async () => {
    const gate = stubs.gated();
    const sessionId = await sessions().createSession(agentId);
    void sessions().sendMessage(sessionId, "hi", [], () => {}).catch(() => undefined);
    await vi.waitFor(() => expect(gate.started()).toBe(1));
    const order: string[] = [];
    opened.host.ctx.on("internal/status", (fiber) => {
      if (fiber.state === FIBER_STATE_CODE.DISPOSED) order.push(`${fiber.name} disposed`);
    });
    const sessionStore = opened.handle.agents.get(agentId)!.sessions;
    vi.spyOn(sessionStore, "close").mockImplementation(async () => {
      order.push("session store closed");
    });
    opened.host.ctx.on(
      "session/event",
      (_scope, event) => {
        if (event.type === "turn/end") order.push("turn drained");
      },
      { global: true },
    );
    opened.host.ctx.on("session/closed", () => order.push("session/closed"), { global: true });

    await opened.handle.fiber.dispose();

    expect(order.indexOf("turn drained")).toBeLessThan(order.indexOf("session disposed"));
    expect(order.indexOf("session/closed")).toBeLessThan(order.indexOf("session disposed"));
    expect(order.indexOf("session disposed")).toBeLessThan(order.indexOf("SessionsService disposed"));
    expect(order.indexOf("SessionsService disposed")).toBeLessThan(order.indexOf("session store closed"));
    expect(order.indexOf("session store closed")).toBeLessThan(order.indexOf("AgentsService disposed"));
    expect(order.indexOf("AgentsService disposed")).toBeLessThan(order.indexOf("ProjectService disposed"));
    expect(facts.at(-1)).toMatchObject({ sessionId, type: "turn/end", reason: "aborted" });
  });

  it("maps a restore that arrives while the project is draining its sessions to NotFoundError", async () => {
    const gate = stubs.gated();
    const busy = await sessions().createSession(agentId);
    void sessions().sendMessage(busy, "hi", [], () => {}).catch(() => undefined);
    await vi.waitFor(() => expect(gate.started()).toBe(1));
    const cold = await opened.handle.agents.get(agentId)!.sessions.createSession();

    const disposing = opened.handle.fiber.dispose();
    await expect(sessions().restoreSession(agentId, cold)).rejects.toBeInstanceOf(NotFoundError);
    await disposing;

    expect(closed).toEqual([busy]);
    expect(sessionFibers(opened)).toEqual([]);
  });

  it("fails a restore that is still initializing when the project closes, and closes that session exactly once", async () => {
    const readIndex = vi.spyOn(rawService(opened.handle.project), "readIndex");
    let release!: () => void;
    readIndex.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          release = () => resolve("");
        }),
    );
    const cold = await opened.handle.agents.get(agentId)!.sessions.createSession();
    const restore = sessions().restoreSession(agentId, cold);
    await vi.waitFor(() => expect(readIndex).toHaveBeenCalledTimes(1));

    const disposing = opened.handle.fiber.dispose();
    let disposed = false;
    void disposing.then(() => (disposed = true));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(disposed).toBe(false);
    release();

    await expect(restore).rejects.toThrow(`Session "${cold}" is not available`);
    await disposing;
    expect(closed).toEqual([cold]);
    expect(facts).toEqual([]);
    expect(sessionFibers(opened)).toEqual([]);
  });

  it("releases pi-ai session resources when a session fiber disposes", async () => {
    const cleaned: (string | undefined)[] = [];
    const unregister = registerSessionResourceCleanup((id) => {
      cleaned.push(id);
    });
    try {
      const sessionId = await sessions().createSession(agentId);
      await opened.handle.fiber.dispose();
      expect(cleaned).toContain(sessionId);
    } finally {
      unregister();
    }
  });
});
