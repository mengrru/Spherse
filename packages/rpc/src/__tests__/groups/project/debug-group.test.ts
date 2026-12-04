import { afterEach, describe, expect, it } from "vitest";
import type { SessionEvent } from "@spherse/core";
import { debugGroup } from "../../../methods/debug-group.js";
import { createAgent, createSession, dataOf, projectPool, type GroupedProject } from "./support.js";

const DEBUG_METHODS = ["debug.turnContext", "debug.sessionEvents"];

interface Snapshot {
  sessionId: string;
  capturedAt: string;
  systemPrompt: string;
  messages: Array<{ role: string; content?: unknown }>;
  tools: Array<{ name: string }>;
}

const PROFILE_BODY = "Agent used by rpc registry contract tests.";

async function seedPersistedEvents(project: GroupedProject): Promise<{ agentId: string; sessionId: string; events: SessionEvent[] }> {
  const agent = await createAgent(project);
  const sessionId = await createSession(project, agent.id);
  const now = Date.now();
  const events: SessionEvent[] = [
    {
      type: "user/message",
      seq: 0,
      time: now,
      data: { message: { role: "user", content: "hi", timestamp: now } as never },
    },
    { type: "turn/start", seq: 1, time: now, data: {} },
  ];
  project.handle.agents.get(agent.id)!.sessions.appendEvents(sessionId, events, 1);
  await project.handle.sessions.destroySession(sessionId);
  return { agentId: agent.id, sessionId, events };
}

describe("rpc-debug on a real core project", () => {
  const pool = projectPool();

  afterEach(() => pool.closeAll());

  it("registers exactly the two debug methods in declaration order", async () => {
    const project = await pool.open({ groups: [debugGroup] });

    expect([...project.rpc.methods.keys()]).toEqual(DEBUG_METHODS);
    expect(debugGroup).toMatchObject({ name: "rpc-debug", inject: ["sessions"], optional: false });
  });

  it("debug.turnContext returns a contract-valid snapshot of a live session", async () => {
    const project = await pool.open({ groups: [debugGroup] });
    const agent = await createAgent(project);
    const sessionId = await createSession(project, agent.id);

    const snapshot = dataOf<Snapshot>(await project.call("debug.turnContext", { sessionId }));
    expect(snapshot.sessionId).toBe(sessionId);
    expect(typeof snapshot.systemPrompt).toBe("string");
    expect(snapshot.tools.map((tool) => tool.name)).toEqual(["read_file"]);
    expect(snapshot.messages).toHaveLength(1);
    expect(snapshot.messages[0]).toMatchObject({
      role: "system",
      content: expect.stringContaining(PROFILE_BODY),
    });
    expect(Number.isNaN(Date.parse(snapshot.capturedAt))).toBe(false);

    expect(await project.call("debug.turnContext", { sessionId: "no-active-session" })).toMatchObject({
      ok: false,
      error: { code: 100, message: 'No active session "no-active-session"' },
    });
  });

  it("debug.sessionEvents reads the persisted log of a closed session", async () => {
    const project = await pool.open({ groups: [debugGroup] });
    const { agentId, sessionId, events } = await seedPersistedEvents(project);

    expect(dataOf(await project.call("debug.sessionEvents", { agentId, sessionId }))).toEqual({ sessionId, events });
    expect(await project.call("debug.sessionEvents", { sessionId })).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for debug.sessionEvents" },
    });
    expect(await project.call("debug.sessionEvents", { agentId: "", sessionId })).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for debug.sessionEvents" },
    });
  });

  it("debug.sessionEvents and debug.turnContext reflect a turn that ran on the real session", async () => {
    const project = await pool.open({ groups: [debugGroup], scripted: true });
    const agent = await createAgent(project);
    const sessionId = await createSession(project, agent.id);
    await project.handle.sessions.sendMessage(sessionId, "hi", [], () => {});

    const log = dataOf<{ sessionId: string; events: Array<{ seq: number; type: string }> }>(
      await project.call("debug.sessionEvents", { agentId: agent.id, sessionId }),
    );
    expect(log.sessionId).toBe(sessionId);
    expect(log.events.map((event) => [event.seq, event.type])).toEqual([
      [0, "user/message"],
      [1, "turn/start"],
      [2, "assistant/message"],
      [3, "turn/end"],
    ]);

    const snapshot = dataOf<Snapshot>(await project.call("debug.turnContext", { sessionId }));
    expect(snapshot.messages.map((message) => message.role)).toEqual(["system", "user", "assistant"]);
    expect(snapshot.messages[1]).toMatchObject({ role: "user", content: [{ type: "text", text: "hi" }] });
  });
});
