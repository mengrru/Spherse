import { describe, expect, it } from "vitest";
import { Context, FIBER_STATE_CODE, symbols } from "../../cordis.js";
import { createAgentHost, formatLogMessage, type AgentHost } from "../../host/create-agent-host.js";
import type { Logger } from "../../logger.js";
import type { ModelsService } from "../../services/models/models-service.js";

interface LogEntry {
  level: string;
  text: string;
}

function createRecordingLogger(entries: LogEntry[]): Logger {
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
  return logger;
}

const raw = (service: object): unknown => Reflect.get(service, symbols.original);
const registeredNames = (host: AgentHost): string[] =>
  [...host.ctx.registry.values()].map((runtime) => runtime.name ?? "");

class TenantWatch {
  constructor(ctx: Context) {
    ctx.logger.info("from a class component");
  }
}

async function readModels(host: AgentHost): Promise<ModelsService> {
  let models: ModelsService | undefined;
  await host.ctx.use({
    name: "models-reader",
    inject: ["models"],
    apply(ctx: Context) {
      models = ctx.models;
      ctx.logger.info("read models");
    },
  });
  return models as ModelsService;
}

describe("formatLogMessage", () => {
  it("expands printf specifiers the way cordis formats its own log lines", () => {
    expect(formatLogMessage(["%s %d %i %f", "a", 1.9, 2.9, 3.5])).toBe("a 1 2 3.5");
    expect(formatLogMessage(["%o %O %% %j", { a: 1 }, [1], "kept"])).toBe('{"a":1} [1] % %j kept');
    expect(formatLogMessage([100, true, null, undefined])).toBe("100 true null undefined");
    expect(formatLogMessage([{ a: 1 }, "x"])).toBe('{"a":1} x');
  });

  it("maps errors to their stack and never throws on unprintable values", () => {
    const failure = new Error("boom");
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    expect(formatLogMessage([failure])).toBe(failure.stack);
    expect(formatLogMessage(["failed", failure])).toMatch(/^failed .*Error: boom/);
    expect(formatLogMessage([circular])).toBe("[object Object]");
  });
});

describe("createAgentHost", () => {
  it("bridges cordis log levels to the host logger with the logger name and the formatted text", async () => {
    const entries: LogEntry[] = [];
    const host = await createAgentHost({ logger: createRecordingLogger(entries) });
    const failure = new Error("boom");

    try {
      host.ctx.logger.error("failed %s: %d", "x", 7);
      host.ctx.logger.warn(failure);
      host.ctx.logger.info({ projectId: "p1" }, "opened");
      host.ctx.logger.debug("raw %d%%", 100);
    } finally {
      await host.dispose();
    }

    expect(entries).toEqual([
      { level: "error", text: "[agent-host] failed x: 7" },
      { level: "warn", text: `[agent-host] ${failure.stack ?? ""}` },
      { level: "info", text: '[agent-host] {"projectId":"p1"} opened' },
      { level: "debug", text: "[agent-host] raw 100%" },
    ]);
  });

  it("prefixes every line with the cordis logger name of the component that emitted it", async () => {
    const entries: LogEntry[] = [];
    const host = await createAgentHost({ logger: createRecordingLogger(entries) });

    try {
      host.ctx.logger.info("from the app fiber");
      await host.ctx.use({
        name: "tenant",
        apply(ctx: Context) {
          ctx.logger.warn("from a named component");
        },
      });
      await host.ctx.use(TenantWatch);
      await readModels(host);
    } finally {
      await host.dispose();
    }

    expect(entries).toEqual([
      { level: "info", text: "[agent-host] from the app fiber" },
      { level: "warn", text: "[tenant] from a named component" },
      { level: "info", text: "[tenant-watch] from a class component" },
      { level: "info", text: "[models-reader] read models" },
    ]);
  });

  it("exposes models to callers and to components that inject it, with a silent logger by default", async () => {
    const host = await createAgentHost();

    try {
      expect(() => host.ctx.logger.info("ignored %s", "x")).not.toThrow();
      expect(Object.keys(host.models.getSupportedProviders())).toContain("openai");
      expect(Object.keys(host.models.getImageSupportedProviders())).toContain("zhipu");
      expect(raw(await readModels(host))).toBe(raw(host.models));
    } finally {
      await host.dispose();
    }
  });

  it("dispose tears down the app fiber with everything attached to it", async () => {
    const entries: LogEntry[] = [];
    const host = await createAgentHost({ logger: createRecordingLogger(entries) });
    const order: string[] = [];

    await host.ctx.use({
      name: "tenant",
      apply(ctx: Context) {
        const logger = ctx.logger;
        ctx.effect(() => () => {
          order.push("tenant cleaned");
          logger.info("tenant gone");
        });
      },
    });

    expect(host.ctx.fiber.state).toBe(FIBER_STATE_CODE.ACTIVE);
    expect(registeredNames(host)).toEqual(expect.arrayContaining(["ModelsService", "tenant"]));

    await host.dispose();

    expect(order).toEqual(["tenant cleaned"]);
    expect(host.ctx.fiber.state).toBe(FIBER_STATE_CODE.DISPOSED);
    expect(registeredNames(host)).toEqual([]);
    expect(() => host.ctx.use({ name: "late", apply() {} })).toThrow(/inactive context/);
    expect(entries.at(-1)).toEqual({ level: "info", text: "[tenant] tenant gone" });
    host.ctx.logger.info("after dispose");
    expect(entries.at(-1)).toEqual({ level: "info", text: "[tenant] tenant gone" });
    await expect(host.dispose()).resolves.toBeUndefined();
  });

  it("creates independent contexts and models per host", async () => {
    const a = await createAgentHost();
    const b = await createAgentHost();

    try {
      const [modelsA, modelsB] = await Promise.all([readModels(a), readModels(b)]);
      expect(a.ctx).not.toBe(b.ctx);
      expect(raw(modelsA)).not.toBe(raw(modelsB));
      expect(raw(a.models)).toBe(raw(modelsA));
      expect(raw(b.models)).toBe(raw(modelsB));

      a.models.configure({
        providerKeys: { deepseek: "sk-a" },
        customProviders: [
          { id: "custom-one", name: "One", baseUrl: "https://one.example.com/v1", models: ["m1"], keyless: false },
        ],
      });

      expect(modelsA.getProviderApiKey("deepseek")).toBe("sk-a");
      expect(modelsB.getProviderApiKey("deepseek")).toBeUndefined();
      expect(Object.keys(a.models.getSupportedProviders())).toContain("custom-one");
      expect(Object.keys(b.models.getSupportedProviders())).not.toContain("custom-one");
    } finally {
      await Promise.all([a.dispose(), b.dispose()]);
    }
  });
});
