import { describe, expect, it, vi } from "vitest";
import { FIBER_STATE_CODE, Service, type Context } from "../../cordis.js";

const failing = vi.hoisted(() => ({ ctx: undefined as Context | undefined }));

vi.mock("../../services/models/models-service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/models/models-service.js")>();
  return {
    ...actual,
    ModelsService: class FailingModelsService extends actual.ModelsService {
      async [Service.init](): Promise<void> {
        failing.ctx = this.ctx;
        throw new Error("models init failed");
      }
    },
  };
});

import { createAgentHost } from "../../host/create-agent-host.js";
import type { Logger } from "../../logger.js";

describe("createAgentHost when the app component fails to start", () => {
  it("rejects with the original error and releases the fiber and the log exporter", async () => {
    const entries: { level: string; text: string }[] = [];
    const record =
      (level: string) =>
      (message: unknown): void => {
        entries.push({ level, text: String(message) });
      };
    const logger: Logger = {
      level: "debug",
      info: record("info"),
      warn: record("warn"),
      error: record("error"),
      debug: record("debug"),
      trace: record("trace"),
      fatal: record("fatal"),
      child: () => logger,
    };

    await expect(createAgentHost({ logger })).rejects.toThrow("models init failed");

    const serviceCtx = failing.ctx as Context;
    const appFiber = serviceCtx.fiber.parent.fiber;
    expect(serviceCtx.fiber.state).toBe(FIBER_STATE_CODE.DISPOSED);
    expect(appFiber.state).toBe(FIBER_STATE_CODE.DISPOSED);
    expect([...serviceCtx.registry.values()]).toEqual([]);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((entry) => entry.level === "error" && entry.text.includes("models init failed"))).toBe(true);

    serviceCtx.logger.info("after failure");

    expect(entries.at(-1)?.level).toBe("error");
  });
});
