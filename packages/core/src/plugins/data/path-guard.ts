import { isProjectMetaPath, toProjectRelativePath } from "../../utils/path-safety.js";
import { isReservedSegment } from "./dot-path.js";

const DATA_EXTENSION = ".data.json";
const CARD_DATA_PREFIX = ".spherse/data/cards/";

function insideGuardedMeta(relativePath: string): boolean {
  return isProjectMetaPath(relativePath) && !relativePath.startsWith(CARD_DATA_PREFIX);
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
  const rel = toProjectRelativePath(projectRoot, file);
  if (insideGuardedMeta(rel)) {
    throw new Error("data file must not live inside .spherse/");
  }
  return rel;
}

export function isReservedKey(key: string): boolean {
  return isReservedSegment(key);
}
