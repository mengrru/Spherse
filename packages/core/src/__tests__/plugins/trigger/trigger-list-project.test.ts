import { afterEach, describe, expect, it, vi } from "vitest";
import { makeEventEntry, makeTimeEntry, openTriggerHarness, type TriggerHarness } from "./trigger-harness.js";

let harness: TriggerHarness | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await harness?.close();
  harness = undefined;
});

async function boot(): Promise<TriggerHarness> {
  harness = await openTriggerHarness();
  return harness;
}

function timeEntry(id: string) {
  return makeTimeEntry({ id, createdAt: 1, updatedAt: 1 });
}

function eventEntry(id: string) {
  return makeEventEntry({ id, eventName: "user-event", createdAt: 1, updatedAt: 1 });
}

describe("TriggerService.listProject", () => {
  it("returns an empty list for a project without triggers", async () => {
    const h = await boot();
    expect(await h.triggers.listProject()).toEqual([]);
  });

  it("merges triggers across agents with agentId attached", async () => {
    const h = await boot();
    await h.triggers.create(h.agentId, timeEntry("t-a1"));
    await h.triggers.create(h.otherAgentId, eventEntry("t-b1"));

    const result = await h.triggers.listProject();

    expect(result).toHaveLength(2);
    const byId = Object.fromEntries(result.map((item) => [item.entry.id, item]));
    expect(byId["t-a1"].agentId).toBe(h.agentId);
    expect(byId["t-b1"].agentId).toBe(h.otherAgentId);
  });

  it("computes nextTriggerAt for enabled time triggers and null otherwise", async () => {
    const h = await boot();
    await h.triggers.create(h.agentId, timeEntry("t-time"));
    await h.triggers.create(h.otherAgentId, eventEntry("t-event"));

    const result = await h.triggers.listProject();
    const byId = Object.fromEntries(result.map((item) => [item.entry.id, item]));

    expect(byId["t-time"].nextTriggerAt).toBeInstanceOf(Date);
    expect(byId["t-time"].nextTriggerAt!.getTime()).toBeGreaterThan(Date.now() - 1000);
    expect(byId["t-event"].nextTriggerAt).toBeNull();
  });

  it("returns null nextTriggerAt for disabled time triggers", async () => {
    const h = await boot();
    await h.triggers.create(h.agentId, { ...timeEntry("t-off"), enabled: false });

    const [item] = await h.triggers.listProject();

    expect(item.nextTriggerAt).toBeNull();
  });
});
