import fs from "node:fs";
import path from "node:path";
import type { Logger, ModelSettings } from "@spherse/core";
import { createModelSettingsStore, normalizeSettings, type ModelSettingsStore } from "@spherse/rpc/model-settings";

export interface NodeModelSettingsStoreOptions {
  filePath?: string;
  logger?: Pick<Logger, "warn">;
}

function writeAtomically(filePath: string, settings: ModelSettings): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2), "utf-8");
  fs.renameSync(tmp, filePath);
}

export function createNodeModelSettingsStore(options: NodeModelSettingsStoreOptions = {}): ModelSettingsStore {
  const { filePath, logger } = options;
  let initial: unknown;
  if (filePath) {
    try {
      initial = normalizeSettings(JSON.parse(fs.readFileSync(filePath, "utf-8")));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        logger?.warn({ err, filePath }, "model settings file is unreadable, falling back to defaults");
      }
    }
  }
  return createModelSettingsStore({
    initial,
    ...(filePath ? { save: (next: ModelSettings) => writeAtomically(filePath, next) } : {}),
  });
}
