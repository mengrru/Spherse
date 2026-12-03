import type { Logger } from "../../../logger.js";

export interface CapturedLog {
  level: string;
  msg: string;
  data: Record<string, unknown>;
}

export function makeCapturingLogger(): { logger: Logger; entries: CapturedLog[] } {
  const entries: CapturedLog[] = [];
  const record =
    (level: string) =>
    (obj: unknown, msg?: string): void => {
      if (typeof obj === "string") {
        entries.push({ level, msg: obj, data: {} });
        return;
      }
      entries.push({ level, msg: msg ?? "", data: (obj ?? {}) as Record<string, unknown> });
    };
  const logger = {
    level: "debug",
    info: record("info"),
    warn: record("warn"),
    error: record("error"),
    debug: record("debug"),
    trace: record("trace"),
    fatal: record("fatal"),
    child: () => logger,
  } as unknown as Logger;
  return { logger, entries };
}
