import { describe, it, expect, vi, beforeEach } from "vitest";
import { createManageTriggerTool, isManageTriggerWriteAction } from "../../../plugins/trigger/manage-trigger.js";
import type { TriggerManager } from "../../../plugins/trigger/trigger-manager.js";
import type { AgentsService } from "../../../services/agents/agents-service.js";
import type { TriggerEntry } from "../../../types.js";
import { texts } from "../../host/plugins-helpers.js";

const AGENT_ID = "agent-1";

type Manager = {
  list: ReturnType<typeof vi.fn>;
  get: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
  getNextTrigger: ReturnType<typeof vi.fn>;
};

function makeEntry(overrides: Partial<TriggerEntry> = {}): TriggerEntry {
  return {
    id: "trg-1",
    name: "Daily",
    enabled: true,
    type: "time",
    cron: "0 9 * * *",
    mode: "new_session",
    message: "Write the daily digest",
    notify: false,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe("createManageTriggerTool", () => {
  let manager: Manager;
  let agents: { get: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    manager = {
      list: vi.fn().mockReturnValue([]),
      get: vi.fn().mockReturnValue(null),
      create: vi.fn(),
      update: vi.fn((_a: string, _t: string, patch: Partial<TriggerEntry>) => ({ ...makeEntry(), ...patch })),
      delete: vi.fn(),
      getNextTrigger: vi.fn().mockReturnValue(null),
    };
    agents = { get: vi.fn().mockReturnValue({}) };
  });

  function makeTool(currentAgentId: string = AGENT_ID) {
    return createManageTriggerTool(
      manager as unknown as Pick<TriggerManager, "list" | "get" | "getNextTrigger" | "create" | "update" | "delete">,
      agents as unknown as Pick<AgentsService, "get">,
      currentAgentId,
    );
  }

  it("lists triggers of the current agent", async () => {
    manager.list.mockReturnValue([makeEntry()]);
    const result = await makeTool().execute("tc", { action: "list" }, undefined);
    expect(manager.list).toHaveBeenCalledWith(AGENT_ID);
    expect(texts(result.content)).toContain("trg-1");
  });

  it("rejects an unknown agent", async () => {
    agents.get.mockReturnValue(undefined);
    const result = await makeTool().execute("tc", { action: "list" }, undefined);
    expect(result.details.error).toBe(true);
    expect(texts(result.content)).toContain("not found");
  });

  it("rejects when no agent id is available", async () => {
    const tool = makeTool("");
    const result = await tool.execute("tc", { action: "list" }, undefined);
    expect(result.details.error).toBe(true);
    expect(agents.get).not.toHaveBeenCalled();
  });

  it("creates a time trigger with a generated id", async () => {
    const result = await makeTool().execute(
      "tc",
      {
        action: "create",
        type: "time",
        cron: "*/5 * * * *",
        mode: "new_session",
        message: "check inbox",
      },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    const [agentId, entry] = manager.create.mock.calls[0] as [string, TriggerEntry];
    expect(agentId).toBe(AGENT_ID);
    expect(entry.id).toBeTruthy();
    expect(entry.enabled).toBe(true);
    expect(entry.cron).toBe("*/5 * * * *");
    expect(entry.eventName).toBeUndefined();
    expect(entry.notify).toBe(false);
  });

  it("rejects an invalid cron expression", async () => {
    const result = await makeTool().execute(
      "tc",
      { action: "create", type: "time", cron: "not a cron", mode: "new_session", message: "m" },
      undefined,
    );
    expect(result.details.error).toBe(true);
    expect(manager.create).not.toHaveBeenCalled();
  });

  it("rejects reserved event names", async () => {
    const result = await makeTool().execute(
      "tc",
      { action: "create", type: "event", event_name: "sp:internal", mode: "new_session", message: "m" },
      undefined,
    );
    expect(result.details.error).toBe(true);
    expect(manager.create).not.toHaveBeenCalled();
  });

  it("requires target_session_id for existing_session mode", async () => {
    const result = await makeTool().execute(
      "tc",
      { action: "create", type: "event", event_name: "done", mode: "existing_session", message: "m" },
      undefined,
    );
    expect(result.details.error).toBe(true);
    expect(manager.create).not.toHaveBeenCalled();
  });

  it("creates a reusable_session trigger without a target session", async () => {
    const result = await makeTool().execute(
      "tc",
      { action: "create", type: "event", event_name: "done", mode: "reusable_session", message: "m" },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    const [, entry] = manager.create.mock.calls[0] as [string, TriggerEntry];
    expect(entry.mode).toBe("reusable_session");
    expect(entry.targetSessionId).toBeUndefined();
  });

  it("rejects an over-long notification message", async () => {
    const result = await makeTool().execute(
      "tc",
      {
        action: "create",
        type: "time",
        cron: "0 9 * * *",
        mode: "new_session",
        message: "m",
        notify: true,
        notification_message: "x".repeat(31),
      },
      undefined,
    );
    expect(result.details.error).toBe(true);
  });

  it("patches only the supplied fields on update", async () => {
    manager.get.mockReturnValue(makeEntry());
    const result = await makeTool().execute(
      "tc",
      { action: "update", trigger_id: "trg-1", enabled: false },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    const [, , patch] = manager.update.mock.calls[0] as [string, string, Partial<TriggerEntry>];
    expect(patch.enabled).toBe(false);
    expect(patch.message).toBe("Write the daily digest");
    expect(patch.cron).toBe("0 9 * * *");
  });

  it("clears cron when switching a trigger to event type", async () => {
    manager.get.mockReturnValue(makeEntry());
    await makeTool().execute(
      "tc",
      { action: "update", trigger_id: "trg-1", type: "event", event_name: "chapter-done" },
      undefined,
    );
    const [, , patch] = manager.update.mock.calls[0] as [string, string, Partial<TriggerEntry>];
    expect(patch.cron).toBeUndefined();
    expect(patch.eventName).toBe("chapter-done");
  });

  it("rejects update of a missing trigger", async () => {
    manager.get.mockReturnValue(null);
    const result = await makeTool().execute(
      "tc",
      { action: "update", trigger_id: "nope", enabled: false },
      undefined,
    );
    expect(result.details.error).toBe(true);
    expect(manager.update).not.toHaveBeenCalled();
  });

  it("deletes an existing trigger", async () => {
    manager.get.mockReturnValue(makeEntry());
    const result = await makeTool().execute(
      "tc",
      { action: "delete", trigger_id: "trg-1" },
      undefined,
    );
    expect(manager.delete).toHaveBeenCalledWith(AGENT_ID, "trg-1");
    expect(result.details).toMatchObject({ triggerId: "trg-1" });
  });

  it("rejects delete without trigger_id", async () => {
    const result = await makeTool().execute("tc", { action: "delete" }, undefined);
    expect(result.details.error).toBe(true);
    expect(manager.delete).not.toHaveBeenCalled();
  });

  it("reset_binding clears the bound session of a reusable_session trigger", async () => {
    manager.get.mockReturnValue(makeEntry({ mode: "reusable_session", boundSessionId: "sess-1" }));
    const result = await makeTool().execute(
      "tc",
      { action: "reset_binding", trigger_id: "trg-1" },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    expect(manager.update).toHaveBeenCalledWith(AGENT_ID, "trg-1", { boundSessionId: undefined });
  });

  it("reset_binding rejects a non-reusable_session trigger", async () => {
    manager.get.mockReturnValue(makeEntry({ mode: "new_session" }));
    const result = await makeTool().execute(
      "tc",
      { action: "reset_binding", trigger_id: "trg-1" },
      undefined,
    );
    expect(result.details.error).toBe(true);
    expect(manager.update).not.toHaveBeenCalled();
  });
});

describe("isManageTriggerWriteAction", () => {
  it("treats create/update/delete/reset_binding as write actions", () => {
    expect(isManageTriggerWriteAction({ action: "create" })).toBe(true);
    expect(isManageTriggerWriteAction({ action: "update" })).toBe(true);
    expect(isManageTriggerWriteAction({ action: "delete" })).toBe(true);
    expect(isManageTriggerWriteAction({ action: "reset_binding" })).toBe(true);
    expect(isManageTriggerWriteAction({ action: "list" })).toBe(false);
    expect(isManageTriggerWriteAction(undefined)).toBe(false);
  });
});
