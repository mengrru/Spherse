import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import type { Writable } from "node:stream";

vi.mock("../bus/fs-watcher.js", () => ({
  acquireFsWatch: vi.fn(() => ({ ok: true as const })),
  releaseFsWatch: vi.fn(),
}));

import { acquireFsWatch, releaseFsWatch } from "../bus/fs-watcher.js";
import { attachBusChannel, type BusChannel } from "../bus/bus-channels.js";
import { addDebugSubscriber, removeDebugSubscriber, createDebugBusStream } from "../lib/debug-sink.js";

function createMockTriggerManager() {
  const triggerManager = new EventEmitter();
  vi.spyOn(triggerManager, "on");
  vi.spyOn(triggerManager, "off");
  return triggerManager;
}

function createMockRegistry(triggerManager: EventEmitter, projectRoot = "/proj/p1", projectId = "p1") {
  const agentEmitter = new EventEmitter();
  const sessionEmitter = new EventEmitter();
  const ctx = {
    triggerManager,
    projectManager: {
      getRootPath: () => projectRoot,
      getFsPort: () => ({
        capabilities: { atomicRename: true, watch: true },
        watch: () => () => undefined,
      }),
      onAgentChange: vi.fn((listener: (...args: unknown[]) => void) => {
        agentEmitter.on("agent_updated", listener);
      }),
      offAgentChange: vi.fn((listener: (...args: unknown[]) => void) => {
        agentEmitter.off("agent_updated", listener);
      }),
      onSessionChange: vi.fn((listener: (...args: unknown[]) => void) => {
        sessionEmitter.on("session_updated", listener);
      }),
      offSessionChange: vi.fn((listener: (...args: unknown[]) => void) => {
        sessionEmitter.off("session_updated", listener);
      }),
      agentEmitter,
      sessionEmitter,
    },
    projectId,
  };
  return {
    registry: { get: vi.fn((id: string) => (id === projectId ? ctx : undefined)) },
    ctx,
  };
}

function writeAsync(stream: Writable, chunk: Buffer | string): Promise<void> {
  return new Promise((resolve) => {
    stream.write(chunk, () => resolve());
  });
}

const logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

describe("attachBusChannel", () => {
  let triggerManager: EventEmitter;
  let agentEmitter: EventEmitter;
  let sessionEmitter: EventEmitter;
  let registry: ReturnType<typeof createMockRegistry>["registry"];
  let ctx: ReturnType<typeof createMockRegistry>["ctx"];
  let emit: ReturnType<typeof vi.fn>;

  const attach = (projectId: string, channel: BusChannel) =>
    attachBusChannel(registry as never, projectId, channel, emit, logger as never);

  beforeEach(() => {
    triggerManager = createMockTriggerManager();
    const mock = createMockRegistry(triggerManager);
    registry = mock.registry;
    ctx = mock.ctx;
    agentEmitter = ctx.projectManager.agentEmitter;
    sessionEmitter = ctx.projectManager.sessionEmitter;
    emit = vi.fn();
    vi.mocked(acquireFsWatch).mockReturnValue({ ok: true });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("trigger channel", () => {
    it("attaches 4 trigger listeners and forwards events", () => {
      const result = attach("p1", "trigger");

      expect(result.ok).toBe(true);
      expect(triggerManager.on).toHaveBeenCalledTimes(4);
      expect(triggerManager.on).toHaveBeenCalledWith("trigger_triggered", expect.any(Function));
      expect(triggerManager.on).toHaveBeenCalledWith("trigger_completed", expect.any(Function));
      expect(triggerManager.on).toHaveBeenCalledWith("trigger_failed", expect.any(Function));
      expect(triggerManager.on).toHaveBeenCalledWith("trigger_updated", expect.any(Function));

      triggerManager.emit("trigger_triggered", {
        agentId: "a1",
        triggerId: "t1",
        triggeredAt: 12345,
      });

      expect(emit).toHaveBeenCalledWith("trigger_triggered", {
        agentId: "a1",
        triggerId: "t1",
        triggeredAt: 12345,
      });
    });

    it("forwards trigger_completed with status success", () => {
      attach("p1", "trigger");

      triggerManager.emit("trigger_completed", {
        agentId: "a1",
        triggerId: "t1",
        sessionId: "sess1",
        status: "success",
      });

      expect(emit).toHaveBeenCalledWith("trigger_completed", {
        agentId: "a1",
        triggerId: "t1",
        sessionId: "sess1",
        status: "success",
      });
    });

    it("forwards trigger_failed with error", () => {
      attach("p1", "trigger");

      triggerManager.emit("trigger_failed", {
        agentId: "a1",
        triggerId: "t1",
        error: "boom",
      });

      expect(emit).toHaveBeenCalledWith("trigger_failed", { agentId: "a1", triggerId: "t1", error: "boom" });
    });

    it("releases 4 listeners on detach", () => {
      const result = attach("p1", "trigger");
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(triggerManager.off).not.toHaveBeenCalled();

      result.detach();

      expect(triggerManager.off).toHaveBeenCalledTimes(4);

      triggerManager.emit("trigger_triggered", { agentId: "a1", triggerId: "t1", triggeredAt: 1 });
      expect(emit).not.toHaveBeenCalled();
    });

    it("rejects attach with unknown projectId without attaching listeners", () => {
      const result = attach("unknown", "trigger");

      expect(result).toEqual({ ok: false, error: "Unknown project: unknown" });
      expect(triggerManager.on).not.toHaveBeenCalled();
    });
  });

  describe("fs-watch channel", () => {
    it("acquires fs watch with correct projectRoot and forwards change events", () => {
      const result = attach("p1", "fs-watch");

      expect(result.ok).toBe(true);
      expect(acquireFsWatch).toHaveBeenCalledWith(expect.objectContaining({ capabilities: expect.anything() }), "p1", expect.any(Function));

      const listener = vi.mocked(acquireFsWatch).mock.calls[0][2];
      listener("p1", { eventType: "change", path: "src/foo.ts" });

      expect(emit).toHaveBeenCalledWith("change", { eventType: "change", path: "src/foo.ts" });
    });

    it("releases fs watch on detach", () => {
      const result = attach("p1", "fs-watch");
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      result.detach();

      expect(releaseFsWatch).toHaveBeenCalledWith("p1", expect.any(Function));
    });

    it("reports an acquire failure as a not-ok result", () => {
      vi.mocked(acquireFsWatch).mockReturnValueOnce({
        ok: false,
        error: new Error("watch failed"),
      });

      const result = attach("p1", "fs-watch");

      expect(result).toEqual({ ok: false, error: "watch failed" });
    });

    it("rejects attach with unknown projectId without acquiring fs watch", () => {
      const result = attach("unknown", "fs-watch");

      expect(result.ok).toBe(false);
      expect(acquireFsWatch).not.toHaveBeenCalled();
    });
  });

  describe("debug channel", () => {
    it("receives debug envelopes via createDebugBusStream", async () => {
      const result = attach("__global__", "debug");
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const stream = createDebugBusStream();
      await writeAsync(stream, Buffer.from("hello world"));

      expect(emit).toHaveBeenCalledWith("log", { line: "hello world" });
      result.detach();
    });

    it("stops receiving after detach", async () => {
      const result = attach("__global__", "debug");
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const stream = createDebugBusStream();
      await writeAsync(stream, Buffer.from("first"));
      expect(emit).toHaveBeenCalledTimes(1);

      result.detach();

      await writeAsync(stream, Buffer.from("second"));
      expect(emit).toHaveBeenCalledTimes(1);
    });

    it("skips empty lines", async () => {
      const result = attach("__global__", "debug");
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const stream = createDebugBusStream();
      await writeAsync(stream, Buffer.from("   "));

      expect(emit).not.toHaveBeenCalled();
      result.detach();
    });
  });

  describe("agent channel", () => {
    it("forwards agent_updated events", () => {
      attach("p1", "agent");

      agentEmitter.emit("agent_updated", { agentId: "a1", action: "created" });

      expect(emit).toHaveBeenCalledWith("agent_updated", { agentId: "a1", action: "created" });
    });

    it("stops forwarding after detach", () => {
      const result = attach("p1", "agent");
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      result.detach();

      agentEmitter.emit("agent_updated", { agentId: "a1", action: "updated" });

      expect(emit).not.toHaveBeenCalled();
    });

    it("rejects attach with unknown projectId", () => {
      const result = attach("unknown", "agent");

      expect(result.ok).toBe(false);
      agentEmitter.emit("agent_updated", { agentId: "a1", action: "created" });
      expect(emit).not.toHaveBeenCalled();
    });
  });

  describe("session channel", () => {
    it("forwards session_updated events", () => {
      attach("p1", "session");

      sessionEmitter.emit("session_updated", { agentId: "a1", sessionId: "s1", action: "created" });

      expect(emit).toHaveBeenCalledWith("session_updated", {
        agentId: "a1",
        sessionId: "s1",
        action: "created",
      });
    });

    it("stops forwarding after detach", () => {
      const result = attach("p1", "session");
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      result.detach();

      sessionEmitter.emit("session_updated", { agentId: "a1", sessionId: "s1", action: "deleted" });

      expect(emit).not.toHaveBeenCalled();
    });

    it("rejects attach with unknown projectId", () => {
      const result = attach("unknown", "session");

      expect(result.ok).toBe(false);
      sessionEmitter.emit("session_updated", { agentId: "a1", sessionId: "s1", action: "updated" });
      expect(emit).not.toHaveBeenCalled();
    });
  });

  describe("detach", () => {
    it("releases every channel subscription", async () => {
      const results = (["trigger", "agent", "session", "fs-watch", "debug"] as const).map((channel) =>
        attach(channel === "debug" ? "__global__" : "p1", channel),
      );
      for (const result of results) {
        expect(result.ok).toBe(true);
        if (result.ok) result.detach();
      }

      expect(triggerManager.off).toHaveBeenCalledTimes(4);
      expect(ctx.projectManager.offAgentChange).toHaveBeenCalledWith(expect.any(Function));
      expect(ctx.projectManager.offSessionChange).toHaveBeenCalledWith(expect.any(Function));
      expect(releaseFsWatch).toHaveBeenCalledWith("p1", expect.any(Function));

      agentEmitter.emit("agent_updated", { agentId: "a1", action: "created" });
      sessionEmitter.emit("session_updated", { agentId: "a1", sessionId: "s1", action: "created" });

      const stream = createDebugBusStream();
      await writeAsync(stream, Buffer.from("leaked?"));
      expect(emit).not.toHaveBeenCalled();
    });
  });

  describe("debug subscriber registry", () => {
    it("addDebugSubscriber/removeDebugSubscriber manage the set", () => {
      const fn = vi.fn();
      addDebugSubscriber(fn);
      addDebugSubscriber(fn);

      const stream = createDebugBusStream();
      return writeAsync(stream, Buffer.from("ping")).then(() => {
        expect(fn).toHaveBeenCalledTimes(1);

        removeDebugSubscriber(fn);
        return writeAsync(stream, Buffer.from("pong")).then(() => {
          expect(fn).toHaveBeenCalledTimes(1);
        });
      });
    });
  });
});
