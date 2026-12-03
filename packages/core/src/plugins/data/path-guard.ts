import { relative, resolve } from "../../utils/paths.js";
import { resolveProjectPath } from "../../utils/path-safety.js";

const DATA_EXTENSION = ".data.json";
const CARD_DATA_PREFIX = ".spherse/data/cards/";

function insideGuardedMeta(relativePath: string): boolean {
  return relativePath.startsWith(".spherse/") && !relativePath.startsWith(CARD_DATA_PREFIX);
}

export function resolveDataFile(projectRoot: string, file: string): string {
  if (typeof file !== "string" || !file) throw new Error("file must be a non-empty string");
  const normalized = file.replace(/\\/g, "/");
  if (!normalized.endsWith(DATA_EXTENSION)) {
    throw new Error(`data file must end with ${DATA_EXTENSION}: ${file}`);
  }
  if (insideGuardedMeta(normalized)) {
    throw new Error("data file must not live inside .spherse/");
  }
  const resolved = resolveProjectPath(projectRoot, normalized);
  const rel = relative(resolve(projectRoot), resolved);
  if (insideGuardedMeta(rel)) {
    throw new Error("data file must not live inside .spherse/");
  }
  return rel;
}

export function isReservedKey(key: string): boolean {
  return key.startsWith("$");
}
