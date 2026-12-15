import { describe, expect, it, vi } from "vitest";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { AgentProfile } from "../../../types.js";
import type { ModelsService } from "../../../services/models/models-service.js";
import { SessionControlBus } from "../../../services/session/control-bus.js";
import type { Contributions } from "../../../services/session/contributions.js";
import type { StreamDecorator } from "../../../services/session/events.js";
import { composeSessionStream, createSessionScope } from "../../../services/session/assembly.js";

const profile = (yolo?: boolean): AgentProfile => ({
  id: "a1",
  name: "A",
  slug: "a",
  systemPrompt: "be helpful",
  filePath: ".spherse/agents/a/profile.md",
  yolo,
});

const seed = (controlBus: SessionControlBus, yolo?: boolean) => ({
  agentId: "a1",
  sessionId: "s1",
  profile: profile(yolo),
  controlBus,
});

describe("createSessionScope", () => {
  it("routes approval and ask through the control bus for a non-yolo agent", async () => {
    const bus = new SessionControlBus();
    const events: unknown[] = [];
    bus.setEventSink((event) => {
      events.push(event);
    });
    const { scope } = createSessionScope(seed(bus, false));

    const approval = scope.approval.request({ requestId: "r1", toolCallId: "tc", toolName: "t", args: { p: 1 } });
    expect(events).toEqual([
      { type: "control_request", requestId: "r1", kind: "approval", toolCallId: "tc", toolName: "t", args: { p: 1 } },
    ]);
    bus.resolve("r1", { approved: false, reason: "no" });
    await expect(approval).resolves.toEqual({ approved: false, reason: "no" });

    const answer = scope.ask.ask({ requestId: "r2", toolCallId: "tc", toolName: "t", args: { p: 1 } }, 1_000);
    expect(events.at(-1)).toMatchObject({ type: "control_request", requestId: "r2", kind: "question" });
    bus.resolve("r2", { answer: "yes", timedOut: false });
    await expect(answer).resolves.toEqual({ answer: "yes", timedOut: false });
    expect(bus.pendingCount).toBe(0);
  });

  it("auto-approves a yolo agent without touching the control bus", async () => {
    const bus = new SessionControlBus();
    const sink = vi.fn();
    bus.setEventSink(sink);
    const { scope } = createSessionScope(seed(bus, true));

    await expect(
      scope.approval.request({ requestId: "r1", toolCallId: "tc", toolName: "t", args: {} }),
    ).resolves.toEqual({ approved: true });
    expect(scope.profile.yolo).toBe(true);
    expect(sink).not.toHaveBeenCalled();
    expect(bus.pendingCount).toBe(0);
  });

  it("is a frozen object carrying the ids and the profile", () => {
    const { scope } = createSessionScope(seed(new SessionControlBus()));

    expect(Object.isFrozen(scope)).toBe(true);
    expect(scope.agentId).toBe("a1");
    expect(scope.sessionId).toBe("s1");
    expect(scope.profile).toBe(scope.profile);
    expect(scope.profile.id).toBe("a1");
    expect(typeof scope.ask.ask).toBe("function");
    expect(typeof scope.toolNames).toBe("function");
  });

  it("toolNames() is empty until resolved, then a frozen sorted snapshot that later mutations cannot touch", () => {
    const { scope, resolveToolNames } = createSessionScope(seed(new SessionControlBus()));

    expect(scope.toolNames()).toEqual([]);

    const source = ["z", "a", "m"];
    resolveToolNames(source);
    source.push("late");

    expect(scope.toolNames()).toEqual(["a", "m", "z"]);
    expect(Object.isFrozen(scope.toolNames())).toBe(true);

    resolveToolNames(["b"]);
    expect(scope.toolNames()).toEqual(["b"]);
  });
});

describe("composeSessionStream", () => {
  const tag =
    (name: string, order: string[]): StreamDecorator =>
    (base) =>
      ((...args: Parameters<StreamFn>) => {
        order.push(name);
        return base(...args);
      }) as StreamFn;

  it("asks the models service once and wraps the ordered decorators so the later one is the outer layer", async () => {
    const order: string[] = [];
    const base = vi.fn((..._args: unknown[]) => {
      order.push("base");
      return "ok";
    });
    const getChatStreamFn = vi.fn(() => base as unknown as StreamFn);
    const contributions: Contributions = {
      tools: [],
      attachmentProcessors: [],
      streamDecorators: [tag("inner", order), tag("outer", order)],
      contextProjectors: [],
      previewTransforms: [],
    };

    const stream = composeSessionStream({ getChatStreamFn } as unknown as ModelsService, { temperature: 0.2 }, contributions);

    expect(getChatStreamFn).toHaveBeenCalledTimes(1);
    expect(getChatStreamFn).toHaveBeenCalledWith({ temperature: 0.2 });

    const call = (fn: StreamFn) => (fn as unknown as (m: unknown, c: unknown, o?: unknown) => unknown)({}, {}, {});
    expect(call(stream.decorated)).toBe("ok");
    expect(order).toEqual(["outer", "inner", "base"]);
    expect(base.mock.calls[0][2]).toEqual({ maxRetries: 1 });

    order.length = 0;
    await call(stream.base);
    expect(order).toEqual(["base"]);
  });
});

