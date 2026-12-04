import { describe, expect, it, vi } from "vitest";
import { triggersGroup } from "../../../methods/triggers-group.js";
import { mountGroup } from "../../../testing.js";
import { conn, type TriggerEntry } from "./support.js";

function stubTriggers() {
  const entry: TriggerEntry = {
    id: "t1",
    enabled: true,
    type: "time",
    cron: "* * * * *",
    mode: "new_session",
    message: "hello",
    notify: false,
    createdAt: 100,
    updatedAt: 100,
  };
  const log = { triggerId: "t1", sessionId: "s1", triggeredAt: 1, status: "success" as const };
  return {
    entry,
    log,
    triggers: {
      list: vi.fn(async () => [entry]),
      listProject: vi.fn(async () => []),
      get: vi.fn(async (): Promise<TriggerEntry | null> => entry),
      create: vi.fn(async () => {}),
      update: vi.fn(async () => entry),
      delete: vi.fn(async () => {}),
      runNow: vi.fn(async () => entry),
      getNextTrigger: vi.fn(async () => new Date(1_700_000_000_000)),
      getRecentLogs: vi.fn(async () => [log]),
      onUserEvent: vi.fn(async () => 1),
    },
  };
}

describe("rpc-triggers handler wiring", () => {
  it("bus.emitTriggerEvent defaults the payload to an empty string and answers ok", async () => {
    const { triggers } = stubTriggers();
    const mounted = await mountGroup(triggersGroup, { services: { triggers } });
    const emit = mounted.methods.get("bus.emitTriggerEvent");
    if (!emit) throw new Error("bus.emitTriggerEvent missing");

    expect(await emit.handler({ projectId: "p1", eventName: "user:ping" }, conn)).toEqual({ ok: true });
    expect(await emit.handler({ projectId: "p1", eventName: "user:ping", payload: "hi" }, conn)).toEqual({ ok: true });
    expect(triggers.onUserEvent).toHaveBeenNthCalledWith(1, "user:ping", "");
    expect(triggers.onUserEvent).toHaveBeenNthCalledWith(2, "user:ping", "hi");
    await mounted.dispose();
  });

  it("triggers.run checks the entry first and does not call runNow for an unknown trigger", async () => {
    const { triggers } = stubTriggers();
    triggers.get.mockResolvedValue(null);
    const mounted = await mountGroup(triggersGroup, { services: { triggers } });
    const run = mounted.methods.get("triggers.run");
    if (!run) throw new Error("triggers.run missing");

    await expect(run.handler({ projectId: "p1", agentId: "a1", triggerId: "t1" }, conn)).rejects.toMatchObject({
      code: 100,
      message: "Trigger not found",
    });
    expect(triggers.runNow).not.toHaveBeenCalled();
    await mounted.dispose();
  });

  it("triggers.update hands the service a patch without projectId, agentId or triggerId", async () => {
    const { triggers } = stubTriggers();
    const mounted = await mountGroup(triggersGroup, { services: { triggers } });
    const update = mounted.methods.get("triggers.update");
    if (!update) throw new Error("triggers.update missing");

    await update.handler({ projectId: "p1", agentId: "a1", triggerId: "t1", enabled: false, message: "m" }, conn);
    expect(triggers.get).toHaveBeenCalledWith("a1", "t1");
    expect(triggers.update).toHaveBeenCalledExactlyOnceWith("a1", "t1", { enabled: false, message: "m" });
    await mounted.dispose();
  });

  it("triggers.logs and triggers.list await the service promises", async () => {
    const { triggers, log } = stubTriggers();
    const mounted = await mountGroup(triggersGroup, { services: { triggers } });
    const ref = { projectId: "p1", agentId: "a1" };

    expect(await mounted.methods.get("triggers.logs")?.handler({ ...ref, limit: 5 }, conn)).toEqual([log]);
    expect(triggers.getRecentLogs).toHaveBeenCalledExactlyOnceWith("a1", 5);
    expect(await mounted.methods.get("triggers.list")?.handler(ref, conn)).toEqual([
      expect.objectContaining({ id: "t1", nextTriggerAt: 1_700_000_000_000 }),
    ]);
    expect(triggers.getNextTrigger).toHaveBeenCalledExactlyOnceWith("a1", "t1");
    await mounted.dispose();
  });
});
