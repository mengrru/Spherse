import { describe, it, expect, vi } from "vitest";
import { createEmitTriggerEventTool } from "../../../plugins/trigger/emit-trigger-event.js";
import type { TriggerManager } from "../../../plugins/trigger/trigger-manager.js";
import { texts } from "../../host/plugins-helpers.js";

describe("createEmitTriggerEventTool", () => {
  function makeTool(firedCount = 1) {
    const onUserEvent = vi.fn().mockResolvedValue(firedCount);
    const triggerManager = { onUserEvent } as unknown as Pick<TriggerManager, "onUserEvent">;
    const tool = createEmitTriggerEventTool(triggerManager);
    return { tool, onUserEvent };
  }

  it("emits an event and reports fired count", async () => {
    const { tool, onUserEvent } = makeTool(2);
    const result = await tool.execute(
      "tc1",
      { event_name: "chapter-done", payload: "ch1" },
      undefined,
    );
    expect(onUserEvent).toHaveBeenCalledWith("chapter-done", "ch1");
    expect(texts(result.content)).toContain("2 trigger(s) fired");
    expect(result.details).toMatchObject({ eventName: "chapter-done", payload: "ch1", firedCount: 2 });
  });

  it("defaults payload to empty string", async () => {
    const { tool, onUserEvent } = makeTool(1);
    await tool.execute("tc1", { event_name: "ping" }, undefined);
    expect(onUserEvent).toHaveBeenCalledWith("ping", "");
  });

  it("trims whitespace in event_name", async () => {
    const { tool, onUserEvent } = makeTool(1);
    await tool.execute("tc1", { event_name: "  ping  " }, undefined);
    expect(onUserEvent).toHaveBeenCalledWith("ping", "");
  });

  it("rejects empty event_name without emitting", async () => {
    const { tool, onUserEvent } = makeTool();
    const result = await tool.execute("tc1", { event_name: "   " }, undefined);
    expect(onUserEvent).not.toHaveBeenCalled();
    expect(result.details).toMatchObject({ error: true });
  });

  it("rejects reserved sp: prefix without emitting", async () => {
    const { tool, onUserEvent } = makeTool();
    const result = await tool.execute(
      "tc1",
      { event_name: "sp:time-tick" },
      undefined,
    );
    expect(onUserEvent).not.toHaveBeenCalled();
    expect(result.details).toMatchObject({ error: true, reserved: true });
    expect(texts(result.content)).toContain("reserved");
  });

  it("shares the validation rule: the bare prefix is rejected and lookalikes are emitted", async () => {
    const { tool, onUserEvent } = makeTool(1);

    const bare = await tool.execute("tc1", { event_name: "sp:" }, undefined);
    expect(bare.details).toMatchObject({ error: true, reserved: true });
    expect(onUserEvent).not.toHaveBeenCalled();

    for (const eventName of ["sp", "SP:time-tick", "xsp:time-tick"]) {
      const result = await tool.execute("tc1", { event_name: eventName }, undefined);
      expect(result.details).toMatchObject({ eventName, firedCount: 1 });
    }
    expect(onUserEvent.mock.calls).toEqual([
      ["sp", ""],
      ["SP:time-tick", ""],
      ["xsp:time-tick", ""],
    ]);
  });

  it("warns when no trigger matched", async () => {
    const { tool, onUserEvent } = makeTool(0);
    const result = await tool.execute(
      "tc1",
      { event_name: "unknown-event" },
      undefined,
    );
    expect(onUserEvent).toHaveBeenCalledWith("unknown-event", "");
    expect(texts(result.content)).toContain("no enabled event trigger matched");
    expect(result.details).toMatchObject({ eventName: "unknown-event", firedCount: 0 });
  });
});
