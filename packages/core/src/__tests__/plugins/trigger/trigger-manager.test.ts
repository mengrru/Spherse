import { afterEach, describe, expect, it, vi } from "vitest";
import YAML from "yaml";
import { agentStore, rawService } from "../../host/sessions-helpers.js";
import { readFile, writeFile } from "../../helpers.js";
import {
  makeEventEntry,
  makeTimeEntry,
  openTriggerHarness,
  type TriggerHarness,
} from "./trigger-harness.js";

let harness: TriggerHarness | undefined;

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await harness?.close();
  harness = undefined;
});

async function boot(): Promise<TriggerHarness> {
  harness = await openTriggerHarness();
  return harness;
}

const sessionsOf = (h: TriggerHarness) => rawService(h.sessions());

async function withMockedClock(start: number, run: () => Promise<void>): Promise<void> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  try {
    await run();
  } finally {
    vi.useRealTimers();
  }
}

describe("TriggerService (trigger plugin) CRUD and scheduling", () => {
  it("creates and lists triggers", async () => {
    const h = await boot();
    await h.triggers.create(h.agentId, makeTimeEntry());
    expect(await h.triggers.list(h.agentId)).toHaveLength(1);
  });

  it("deletes a trigger", async () => {
    const h = await boot();
    const entry = makeTimeEntry();
    await h.triggers.create(h.agentId, entry);
    await h.triggers.delete(h.agentId, entry.id);
    expect(await h.triggers.list(h.agentId)).toHaveLength(0);
  });

  it("updates and emits trigger_updated", async () => {
    const h = await boot();
    const entry = makeTimeEntry();
    await h.triggers.create(h.agentId, entry);
    const emitted = vi.fn();
    const off = h.triggers.on("trigger_updated", emitted);
    await h.triggers.update(h.agentId, entry.id, { enabled: false });
    expect((await h.triggers.list(h.agentId))[0].enabled).toBe(false);
    expect(emitted).toHaveBeenCalledTimes(1);
    expect(emitted.mock.calls[0][0]).toMatchObject({ agentId: h.agentId, triggerId: entry.id, trigger: { enabled: false } });

    off();
    h.triggers.off("trigger_updated", emitted);
    await h.triggers.update(h.agentId, entry.id, { enabled: true });
    expect(emitted).toHaveBeenCalledTimes(1);
  });

  it("returns null for next trigger when disabled", async () => {
    const h = await boot();
    const entry = makeTimeEntry({ enabled: false });
    await h.triggers.create(h.agentId, entry);
    expect(await h.triggers.getNextTrigger(h.agentId, entry.id)).toBeNull();
  });

  it("returns null for next trigger on event type", async () => {
    const h = await boot();
    const entry = makeEventEntry();
    await h.triggers.create(h.agentId, entry);
    expect(await h.triggers.getNextTrigger(h.agentId, entry.id)).toBeNull();
  });

  it("computes next trigger from cron for time type", async () => {
    const h = await boot();
    const entry = makeTimeEntry({ cron: "*/30 * * * *" });
    await h.triggers.create(h.agentId, entry);
    const next = await h.triggers.getNextTrigger(h.agentId, entry.id);
    expect(next).not.toBeNull();
    expect(next!.getTime()).toBeGreaterThan(Date.now());
  });

  it("returns null for bad cron", async () => {
    const h = await boot();
    const entry = makeTimeEntry({ cron: "invalid" });
    await h.triggers.create(h.agentId, entry);
    expect(await h.triggers.getNextTrigger(h.agentId, entry.id)).toBeNull();
  });

  it("reads triggers from disk on every call, without registration", async () => {
    const h = await boot();
    const entry = makeTimeEntry({ name: "Disk Trigger" });
    const rel = agentStore(h.opened, h.agentId).getRelAgentDir();
    await writeFile(h.opened.root, `${rel}/triggers/index.yml`, YAML.stringify([entry]));

    expect(await h.triggers.get(h.agentId, entry.id)).toMatchObject({ id: entry.id, name: "Disk Trigger" });
    expect(await h.triggers.list(h.agentId)).toHaveLength(1);

    const created = makeTimeEntry({ name: "Via service" });
    await h.triggers.create(h.agentId, created);
    const onDisk = YAML.parse(await readFile(h.opened.root, `${rel}/triggers/index.yml`)) as Array<{ name?: string }>;
    expect(onDisk.map((item) => item.name)).toEqual(["Disk Trigger", "Via service"]);
  });

  it("writes and reads logs", async () => {
    const h = await boot();
    const sessions = sessionsOf(h);
    vi.spyOn(sessions, "createSession").mockResolvedValue("fake-session");
    vi.spyOn(sessions, "sendMessage").mockResolvedValue(undefined);
    const entry = makeTimeEntry({ cron: "0 9 1 1 2099" });
    await h.triggers.create(h.agentId, entry);

    await h.triggers.runNow(h.agentId, entry.id);

    await vi.waitFor(async () => {
      expect(await h.triggers.getRecentLogs(h.agentId)).toHaveLength(1);
    });
    const logs = await h.triggers.getRecentLogs(h.agentId);
    expect(logs[0]).toMatchObject({ triggerId: entry.id, sessionId: "fake-session", status: "running" });
  });

  it("does not allow one agent to access another agent's trigger by id", async () => {
    const h = await boot();
    const otherEntry = makeTimeEntry({ name: "Other Agent Trigger" });
    await h.triggers.create(h.otherAgentId, otherEntry);

    expect(await h.triggers.get(h.agentId, otherEntry.id)).toBeNull();
    expect(await h.triggers.update(h.agentId, otherEntry.id, { enabled: false })).toBeNull();
    expect(await h.triggers.runNow(h.agentId, otherEntry.id)).toBeNull();

    expect(await h.triggers.get(h.otherAgentId, otherEntry.id)).not.toBeNull();
    expect(await h.triggers.list(h.otherAgentId)).toHaveLength(1);
  });
});

describe("TriggerService event triggers", () => {
  it("onUserEvent fires matching event triggers through the sessions service", async () => {
    const h = await boot();
    const sessions = sessionsOf(h);
    const sendMessage = vi.spyOn(sessions, "sendMessage").mockResolvedValue(undefined);
    const createSession = vi.spyOn(sessions, "createSession").mockResolvedValue("fake-session");
    vi.spyOn(sessions, "restoreSession").mockResolvedValue("fake-session");

    const entry = makeEventEntry({ eventName: "user-login", message: "Hello {{payload}}" });
    await h.triggers.create(h.agentId, entry);

    expect(await h.triggers.onUserEvent("user-login", "Alice")).toBe(1);

    expect(createSession).toHaveBeenCalledWith(h.agentId, "triggered");
    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(
        "fake-session",
        "Hello Alice",
        [],
        expect.any(Function),
        { source: "triggered", triggerName: "user-login" },
      );
    });
  });

  it("onUserEvent does not fire non-matching event triggers", async () => {
    const h = await boot();
    const sendMessage = vi.spyOn(sessionsOf(h), "sendMessage").mockResolvedValue(undefined);

    await h.triggers.create(h.agentId, makeEventEntry({ eventName: "user-login" }));

    expect(await h.triggers.onUserEvent("different-event", "test")).toBe(0);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("onUserEvent rejects sp: reserved prefix", async () => {
    const h = await boot();
    const sendMessage = vi.spyOn(sessionsOf(h), "sendMessage").mockResolvedValue(undefined);

    await h.triggers.create(h.agentId, makeEventEntry({ eventName: "sp:time-tick" }));

    expect(await h.triggers.onUserEvent("sp:time-tick", "test")).toBe(0);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("onUserEvent shares the validation rule: the bare prefix is reserved and lookalikes fire", async () => {
    const h = await boot();
    const sessions = sessionsOf(h);
    const sendMessage = vi.spyOn(sessions, "sendMessage").mockResolvedValue(undefined);
    vi.spyOn(sessions, "createSession").mockResolvedValue("fake-session");
    const lookalikes = ["sp", "SP:time-tick", "xsp:time-tick"];
    for (const eventName of ["sp:", ...lookalikes]) {
      await h.triggers.create(h.agentId, makeEventEntry({ eventName }));
    }

    expect(await h.triggers.onUserEvent("sp:", "test")).toBe(0);
    expect(sendMessage).not.toHaveBeenCalled();
    for (const eventName of lookalikes) {
      expect(await h.triggers.onUserEvent(eventName, "test")).toBe(1);
    }
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(lookalikes.length));
    expect(sendMessage.mock.calls.map(([, , , , meta]) => meta)).toEqual(
      lookalikes.map((eventName) => ({ source: "triggered", triggerName: eventName })),
    );
  });

  it("onUserEvent fires event trigger with empty payload when none provided", async () => {
    const h = await boot();
    const sessions = sessionsOf(h);
    const sendMessage = vi.spyOn(sessions, "sendMessage").mockResolvedValue(undefined);
    vi.spyOn(sessions, "createSession").mockResolvedValue("fake-session");

    await h.triggers.create(h.agentId, makeEventEntry({ message: "Payload: [{{payload}}]" }));

    await h.triggers.onUserEvent("test-event", "");

    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(
        "fake-session",
        "Payload: []",
        [],
        expect.any(Function),
        { source: "triggered", triggerName: "test-event" },
      );
    });
  });

  it("emits trigger_triggered then trigger_completed and logs success when the turn ends normally", async () => {
    const h = await boot();
    const sessions = sessionsOf(h);
    vi.spyOn(sessions, "createSession").mockResolvedValue("fake-session");
    vi.spyOn(sessions, "sendMessage").mockImplementation(async (_sid, _msg, _attachments, onEvent) => {
      onEvent({ type: "agent_end", messages: [] });
    });

    const entry = makeEventEntry();
    await h.triggers.create(h.agentId, entry);
    const seen: string[] = [];
    h.triggers.on("trigger_triggered", (payload) => seen.push(`triggered:${payload.triggerId}`));
    h.triggers.on("trigger_completed", (payload) => seen.push(`completed:${payload.sessionId}:${payload.status}`));

    await h.triggers.onUserEvent("test-event", "data");

    await vi.waitFor(async () => {
      const logs = await h.triggers.getRecentLogs(h.agentId);
      expect(logs.at(-1)).toMatchObject({ status: "success", sessionId: "fake-session", triggerName: "test-event" });
    });
    expect(await h.triggers.getRecentLogs(h.agentId)).toHaveLength(2);
    expect(seen).toEqual([`triggered:${entry.id}`, "completed:fake-session:success"]);
  });
});

describe("TriggerService time triggers", () => {
  it("onTimeTick fires time triggers with due cron", async () => {
    const h = await boot();
    const sessions = sessionsOf(h);
    const sendMessage = vi.spyOn(sessions, "sendMessage").mockResolvedValue(undefined);
    vi.spyOn(sessions, "createSession").mockResolvedValue("fake-session");

    await withMockedClock(Date.now(), async () => {
      const start = Date.now();
      const future = new Date(start + 2 * 60 * 1000);
      const cronStr = `${future.getMinutes()} ${future.getHours()} * * *`;
      const entry = makeTimeEntry({ cron: cronStr });
      await h.triggers.create(h.agentId, entry);

      await h.triggers.onTimeTick();
      expect(sendMessage).not.toHaveBeenCalled();
      vi.setSystemTime(start + 5 * 60 * 1000);
      await h.triggers.onTimeTick();
      await vi.waitFor(() => {
        expect(sendMessage).toHaveBeenCalledTimes(1);
      });
      expect(sendMessage.mock.calls[0][4]).toEqual({ source: "triggered", triggerName: cronStr });
    });
  });

  it("onTimeTick fires the occurrence scheduled shortly after a cron change", async () => {
    const h = await boot();
    const sessions = sessionsOf(h);
    const sendMessage = vi.spyOn(sessions, "sendMessage").mockResolvedValue(undefined);
    vi.spyOn(sessions, "createSession").mockResolvedValue("fake-session");

    await withMockedClock(Date.now(), async () => {
      const start = Date.now();
      const farCron = "0 0 1 1 2099";
      const near = new Date(start + 2 * 60 * 1000);
      const nearCron = `${near.getMinutes()} ${near.getHours()} * * *`;
      const entry = makeTimeEntry({ cron: farCron });
      await h.triggers.create(h.agentId, entry);

      await h.triggers.onTimeTick();
      vi.setSystemTime(start + 30_000);
      await h.triggers.update(h.agentId, entry.id, { cron: nearCron });
      vi.setSystemTime(start + 5 * 60 * 1000);
      await h.triggers.onTimeTick();
      await vi.waitFor(() => {
        expect(sendMessage).toHaveBeenCalledTimes(1);
      });
    });
  });

  it("does not fire a cached occurrence that elapsed while the trigger was disabled", async () => {
    const h = await boot();
    const sessions = sessionsOf(h);
    const sendMessage = vi.spyOn(sessions, "sendMessage").mockResolvedValue(undefined);
    vi.spyOn(sessions, "createSession").mockResolvedValue("fake-session");

    await withMockedClock(Date.now(), async () => {
      const start = Date.now();
      const near = new Date(start + 2 * 60 * 1000);
      const cronStr = `${near.getMinutes()} ${near.getHours()} * * *`;
      const entry = makeTimeEntry({ cron: cronStr });
      await h.triggers.create(h.agentId, entry);

      await h.triggers.onTimeTick();
      vi.setSystemTime(start + 30_000);
      await h.triggers.update(h.agentId, entry.id, { enabled: false });
      vi.setSystemTime(start + 3 * 60 * 1000);
      await h.triggers.update(h.agentId, entry.id, { enabled: true });
      await h.triggers.onTimeTick();
      await new Promise((r) => setTimeout(r, 20));
      expect(sendMessage).not.toHaveBeenCalled();
    });
  });

  it("onTimeTick does not fire event type triggers", async () => {
    const h = await boot();
    const sendMessage = vi.spyOn(sessionsOf(h), "sendMessage").mockResolvedValue(undefined);

    await h.triggers.create(h.agentId, makeEventEntry());
    await h.triggers.onTimeTick();

    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("runNow manually fires a trigger", async () => {
    const h = await boot();
    const sessions = sessionsOf(h);
    const sendMessage = vi.spyOn(sessions, "sendMessage").mockResolvedValue(undefined);
    vi.spyOn(sessions, "createSession").mockResolvedValue("fake-session");

    const entry = makeTimeEntry({ cron: "0 9 1 1 2099" });
    await h.triggers.create(h.agentId, entry);

    await h.triggers.runNow(h.agentId, entry.id);
    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });
  });

  it("deleteAllForAgent removes all triggers for an agent", async () => {
    const h = await boot();
    await h.triggers.create(h.agentId, makeTimeEntry());
    await h.triggers.create(h.agentId, makeEventEntry());
    await h.triggers.create(h.otherAgentId, makeTimeEntry());

    await h.triggers.deleteAllForAgent(h.agentId);

    expect(await h.triggers.list(h.agentId)).toHaveLength(0);
    expect(await h.triggers.list(h.otherAgentId)).toHaveLength(1);
  });
});

describe("TriggerService session modes", () => {
  it("existing_session restores the configured target session", async () => {
    const h = await boot();
    const sessions = sessionsOf(h);
    const targetId = await h.sessions().createSession(h.agentId);
    const restoreSession = vi.spyOn(sessions, "restoreSession").mockResolvedValue(targetId);
    vi.spyOn(sessions, "sendMessage").mockResolvedValue(undefined);
    const createSession = vi.spyOn(sessions, "createSession").mockResolvedValue("nope");

    const entry = makeEventEntry({ mode: "existing_session", targetSessionId: targetId });
    await h.triggers.create(h.agentId, entry);

    await h.triggers.onUserEvent("test-event", "data");

    await vi.waitFor(() => expect(restoreSession).toHaveBeenCalledWith(h.agentId, targetId));
    expect(createSession).not.toHaveBeenCalled();
  });

  it("existing_session restores a persisted target that has no live runner", async () => {
    const h = await boot();
    const sessions = sessionsOf(h);
    const targetId = await h.sessions().createSession(h.agentId);
    await h.sessions().destroySession(targetId);
    expect(h.sessions().hasActiveSession(targetId)).toBe(false);
    const restoreSession = vi.spyOn(sessions, "restoreSession");
    const sendMessage = vi.spyOn(sessions, "sendMessage").mockResolvedValue(undefined);
    const createSession = vi.spyOn(sessions, "createSession").mockResolvedValue("nope");

    const entry = makeEventEntry({ mode: "existing_session", targetSessionId: targetId });
    await h.triggers.create(h.agentId, entry);
    await h.triggers.onUserEvent("test-event", "data");

    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith(targetId, "Event fired: data", [], expect.any(Function), expect.any(Object)));
    expect(restoreSession).toHaveBeenCalledWith(h.agentId, targetId);
    expect(createSession).not.toHaveBeenCalled();
  });

  it("existing_session fails when the target session is not active", async () => {
    const h = await boot();
    const sessions = sessionsOf(h);
    const targetId = await h.sessions().createSession(h.agentId);
    await agentStore(h.opened, h.agentId).sessions.archiveSession(targetId);
    await h.sessions().destroySession(targetId);

    const sendMessage = vi.spyOn(sessions, "sendMessage").mockResolvedValue(undefined);
    const restoreSession = vi.spyOn(sessions, "restoreSession");
    const failed = vi.fn();
    h.triggers.on("trigger_failed", failed);

    const entry = makeEventEntry({ mode: "existing_session", targetSessionId: targetId });
    await h.triggers.create(h.agentId, entry);

    await h.triggers.onUserEvent("test-event", "data");

    await vi.waitFor(async () => {
      const logs = await h.triggers.getRecentLogs(h.agentId, 1);
      expect(logs[0]).toMatchObject({ status: "failed", triggerId: entry.id });
    });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(restoreSession).not.toHaveBeenCalled();
    expect((await h.triggers.getRecentLogs(h.agentId, 1))[0].error).toContain("not an active session");
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("reusable_session creates and binds a session on first fire", async () => {
    const h = await boot();
    const sessions = sessionsOf(h);
    const createSession = vi.spyOn(sessions, "createSession").mockResolvedValue("new-sess");
    vi.spyOn(sessions, "sendMessage").mockResolvedValue(undefined);

    const entry = makeEventEntry({ mode: "reusable_session" });
    await h.triggers.create(h.agentId, entry);

    await h.triggers.onUserEvent("test-event", "data");

    expect(createSession).toHaveBeenCalledWith(h.agentId, "triggered");
    await vi.waitFor(async () => {
      expect((await h.triggers.get(h.agentId, entry.id))?.boundSessionId).toBe("new-sess");
    });
  });

  it("reusable_session binding does not emit trigger_updated", async () => {
    const h = await boot();
    const sessions = sessionsOf(h);
    vi.spyOn(sessions, "createSession").mockResolvedValue("new-sess");
    vi.spyOn(sessions, "sendMessage").mockResolvedValue(undefined);

    const entry = makeEventEntry({ mode: "reusable_session" });
    await h.triggers.create(h.agentId, entry);

    const updated = vi.fn();
    h.triggers.on("trigger_updated", updated);
    await h.triggers.onUserEvent("test-event", "data");

    await vi.waitFor(async () => {
      expect((await h.triggers.get(h.agentId, entry.id))?.boundSessionId).toBe("new-sess");
    });
    expect(updated).not.toHaveBeenCalled();
  });

  it("reusable_session reuses the bound session on subsequent fire", async () => {
    const h = await boot();
    const sessions = sessionsOf(h);
    const targetId = await h.sessions().createSession(h.agentId);
    const createSession = vi.spyOn(sessions, "createSession").mockResolvedValue("should-not-happen");
    vi.spyOn(sessions, "restoreSession").mockResolvedValue(targetId);
    const sendMessage = vi.spyOn(sessions, "sendMessage").mockResolvedValue(undefined);

    const entry = makeEventEntry({ mode: "reusable_session", boundSessionId: targetId });
    await h.triggers.create(h.agentId, entry);

    await h.triggers.onUserEvent("test-event", "data");

    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage.mock.calls[0][0]).toBe(targetId);
    expect(createSession).not.toHaveBeenCalled();
    expect((await h.triggers.get(h.agentId, entry.id))?.boundSessionId).toBe(targetId);
  });

  it("reusable_session reuses the bound session across a restart (persisted, no live runner)", async () => {
    const h = await boot();
    const sessions = sessionsOf(h);
    const bound = await h.sessions().createSession(h.agentId);
    await h.sessions().destroySession(bound);
    const createSession = vi.spyOn(sessions, "createSession").mockResolvedValue("should-not-happen");
    const restoreSession = vi.spyOn(sessions, "restoreSession");
    const sendMessage = vi.spyOn(sessions, "sendMessage").mockResolvedValue(undefined);

    const entry = makeEventEntry({ mode: "reusable_session", boundSessionId: bound });
    await h.triggers.create(h.agentId, entry);

    await h.triggers.onUserEvent("test-event", "data");

    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(restoreSession).toHaveBeenCalledWith(h.agentId, bound);
    expect(createSession).not.toHaveBeenCalled();
    expect(h.sessions().hasActiveSession(bound)).toBe(true);
  });

  it("reusable_session recreates when the bound session is no longer active", async () => {
    const h = await boot();
    const sessions = sessionsOf(h);
    const gone = await h.sessions().createSession(h.agentId);
    await agentStore(h.opened, h.agentId).sessions.archiveSession(gone);
    await h.sessions().destroySession(gone);
    const createSession = vi.spyOn(sessions, "createSession").mockResolvedValue("fresh-sess");
    vi.spyOn(sessions, "restoreSession").mockResolvedValue("fresh-sess");
    vi.spyOn(sessions, "sendMessage").mockResolvedValue(undefined);

    const entry = makeEventEntry({ mode: "reusable_session", boundSessionId: gone });
    await h.triggers.create(h.agentId, entry);

    await h.triggers.onUserEvent("test-event", "data");

    await vi.waitFor(() => {
      expect(createSession).toHaveBeenCalledWith(h.agentId, "triggered");
    });
    await vi.waitFor(async () => {
      expect((await h.triggers.get(h.agentId, entry.id))?.boundSessionId).toBe("fresh-sess");
    });
  });

  it("does not double-bind when a reusable_session trigger fires while one is in progress", async () => {
    const h = await boot();
    const sessions = sessionsOf(h);
    let resolveCreate: (id: string) => void = () => {};
    const createSession = vi.spyOn(sessions, "createSession").mockImplementation(
      () =>
        new Promise<string>((r) => {
          resolveCreate = r;
        }),
    );
    vi.spyOn(sessions, "sendMessage").mockResolvedValue(undefined);

    const entry = makeEventEntry({ mode: "reusable_session" });
    await h.triggers.create(h.agentId, entry);

    await h.triggers.onUserEvent("test-event", "1");
    await h.triggers.onUserEvent("test-event", "2");

    expect(createSession).toHaveBeenCalledTimes(1);

    resolveCreate("new-sess");
    await vi.waitFor(async () => {
      expect((await h.triggers.get(h.agentId, entry.id))?.boundSessionId).toBe("new-sess");
    });
  });
});
