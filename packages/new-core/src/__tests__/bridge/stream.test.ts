import { describe, expect, it, vi } from "vitest";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { composeStreamFn } from "../../bridge/stream.js";
import { dispatchDelta } from "../../bridge/delta-pipeline.js";
import type { AgentEvent } from "@earendil-works/pi-agent-core";

describe("composeStreamFn", () => {
  const streamFn = (tag: string) => vi.fn(() => tag) as unknown as StreamFn;

  it("asks the models service for the base stream with the given sampling", () => {
    const getChatStreamFn = vi.fn(() => streamFn("base"));
    composeStreamFn({ getChatStreamFn }, { temperature: 0.3, topP: 0.8 });

    expect(getChatStreamFn).toHaveBeenCalledTimes(1);
    expect(getChatStreamFn).toHaveBeenCalledWith({ temperature: 0.3, topP: 0.8 });
  });

  it("defaults maxRetries to 1 and keeps an explicit value", async () => {
    const base = vi.fn(streamFn("base"));
    const fn = composeStreamFn({ getChatStreamFn: () => base });

    await fn({} as never, {} as never);
    await fn({} as never, {} as never, { maxRetries: 4 });

    expect(base.mock.calls[0][2]).toEqual({ maxRetries: 1 });
    expect(base.mock.calls[1][2]).toEqual({ maxRetries: 4 });
  });

  it("wraps decorators so the later one is the outer layer", async () => {
    const order: string[] = [];
    const base = vi.fn(() => {
      order.push("base");
      return "ok";
    });
    const tag = (name: string) => (next: StreamFn): StreamFn =>
      ((...args: Parameters<StreamFn>) => {
        order.push(name);
        return next(...args);
      }) as StreamFn;
    const fn = composeStreamFn({ getChatStreamFn: () => base as unknown as StreamFn }, undefined, [
      tag("inner"),
      tag("outer"),
    ]);

    const call = fn as unknown as (m: unknown, c: unknown, o?: unknown) => Promise<unknown>;
    await call(undefined, undefined, {});

    expect(order).toEqual(["outer", "inner", "base"]);
  });
});

describe("dispatchDelta", () => {
  const start: AgentEvent = { type: "message_start", message: { role: "user", content: "hi", timestamp: 1 } };

  it("runs log → sanitizer → persist → sink in a fixed order, passing the sanitized event onward", () => {
    const order: string[] = [];
    const sanitized: AgentEvent = { type: "message_start", message: { role: "user", content: [], timestamp: 1 } };

    dispatchDelta(
      start,
      {
        log: (event) => void order.push(`log:${event === start}`),
        sanitize: (event) => {
          order.push(`sanitize:${event === start}`);
          return sanitized;
        },
        persist: (event) => void order.push(`persist:${event === sanitized}`),
      },
      (event) => void order.push(`sink:${event === sanitized}`),
    );

    expect(order).toEqual(["log:true", "sanitize:true", "persist:true", "sink:true"]);
  });

  it("stops the chain when persist throws so the sink never sees an unpersisted event", () => {
    const sink = vi.fn();

    expect(() =>
      dispatchDelta(
        start,
        {
          log: () => void 0,
          sanitize: (event) => event,
          persist: () => {
            throw new Error("EIO: disk full");
          },
        },
        sink,
      ),
    ).toThrow("EIO: disk full");
    expect(sink).not.toHaveBeenCalled();
  });
});
