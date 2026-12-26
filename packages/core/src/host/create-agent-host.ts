import { Context, type Component } from "../cordis.js";
import { setHostLocale } from "../locale.js";
import { createSilentLogger, type Logger } from "../logger.js";
import { ModelsService, type ModelsHandle } from "../services/models/models-service.js";
import { assertActive } from "../utils/assert-active.js";

export interface AgentHost {
  ctx: Context;
  models: ModelsHandle;
  dispose(): Promise<void>;
}

export interface CreateAgentHostOptions {
  logger?: Logger;
  getLocale?: () => string;
}

type LogExporter = Parameters<Context["logger"]["exporter"]>[0];
type LogMessage = Parameters<LogExporter["export"]>[0];

const LOG_LEVEL_DEBUG = 3;

function stringify(value: unknown): string {
  if (value instanceof Error) return value.stack || value.message;
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    return Object.prototype.toString.call(value);
  }
}

const PRINTF_FORMATTERS: Record<string, (value: unknown) => string> = {
  s: String,
  d: (value) => String(Math.trunc(Number(value))),
  i: (value) => String(Math.trunc(Number(value))),
  f: (value) => String(Number(value)),
  o: stringify,
  O: stringify,
  c: () => "",
  C: String,
};

export function formatLogMessage(args: readonly unknown[]): string {
  const [first, ...rest] = args;
  if (first instanceof Error) return formatLogMessage([first.stack || first.message, ...rest]);
  if (typeof first !== "string") return formatLogMessage(["%o", ...args]);
  const values = [...rest];
  const text = first.replace(/%([a-zA-Z%])/g, (match, specifier: string) => {
    if (match === "%%") return "%";
    const format = PRINTF_FORMATTERS[specifier];
    return format ? format(values.shift()) : match;
  });
  const trailing = values.map((value) =>
    typeof value === "object" && value !== null ? stringify(value) : String(value),
  );
  return [text, ...trailing].join(" ");
}

function createLogExporter(logger: Logger): LogExporter {
  return {
    levels: { default: LOG_LEVEL_DEBUG },
    export(message: LogMessage) {
      const text = formatLogMessage(message.args);
      logger[message.type](message.name ? `[${message.name}] ${text}` : text);
    },
  };
}

export async function createAgentHost(options: CreateAgentHostOptions = {}): Promise<AgentHost> {
  const logger = options.logger ?? createSilentLogger();
  const root = new Context();
  setHostLocale(root, options.getLocale);
  const removeExporter = root.logger.exporter(createLogExporter(logger));
  let registered: ModelsService | undefined;
  const fiber = root.use({
    name: "agent-host",
    async apply(ctx: Context) {
      const service = ctx.use(ModelsService);
      await service;
      assertActive(service);
      registered = service.ctx.models;
    },
  } satisfies Component);
  try {
    await fiber;
    assertActive(fiber);
  } catch (err) {
    await fiber.dispose();
    await removeExporter();
    throw err;
  }
  if (!registered) throw new Error("agent host did not register models");
  return {
    ctx: fiber.ctx,
    models: registered,
    async dispose() {
      await fiber.dispose();
      await removeExporter();
    },
  };
}
