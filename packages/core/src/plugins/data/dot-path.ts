import { ForbiddenKeyError } from "./types.js";

export interface DotPathResult {
  value: unknown;
  missing: boolean;
}

const ROOT_PATH = ".";
const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

export function isPrototypeKey(key: string): boolean {
  return FORBIDDEN_PROTO_KEYS.has(key);
}

export function isReservedSegment(segment: string): boolean {
  return segment.startsWith("$") || isPrototypeKey(segment);
}

export function findForbiddenPrototypeKey(value: unknown, seen = new WeakSet<object>()): string | null {
  if (typeof value !== "object" || value === null) return null;
  if (seen.has(value)) return null;
  seen.add(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      const bad = findForbiddenPrototypeKey(item, seen);
      if (bad !== null) return bad;
    }
    return null;
  }

  for (const key of Object.keys(value)) {
    if (isPrototypeKey(key)) return key;
    const bad = findForbiddenPrototypeKey((value as Record<string, unknown>)[key], seen);
    if (bad !== null) return bad;
  }
  return null;
}

export function assertNoPrototypeKeys(value: unknown): void {
  const bad = findForbiddenPrototypeKey(value);
  if (bad !== null) {
    throw new ForbiddenKeyError(bad);
  }
}

export function splitDotPath(path: string): string[] | null {
  const segments = path.split(".").map((s) => s.trim()).filter((s) => s.length > 0);
  if (segments.length === 0) return null;
  if (segments.some((s) => isReservedSegment(s))) return null;
  return segments;
}

export function stripReservedKeys(doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (isReservedSegment(k)) continue;
    out[k] = v;
  }
  return out;
}

export function getByDotPath(root: unknown, path: string): DotPathResult {
  if (path === ROOT_PATH) {
    if (typeof root === "object" && root !== null && !Array.isArray(root)) {
      return { value: stripReservedKeys(root as Record<string, unknown>), missing: false };
    }
    return { value: undefined, missing: true };
  }
  const segments = splitDotPath(path);
  if (!segments) return { value: undefined, missing: true };

  let current: unknown = root;
  for (const segment of segments) {
    if (typeof current !== "object" || current === null || Array.isArray(current)) {
      return { value: undefined, missing: true };
    }
    const record = current as Record<string, unknown>;
    if (!Object.hasOwn(record, segment)) return { value: undefined, missing: true };
    current = record[segment];
  }
  return { value: current, missing: false };
}

export function getRawByDotPath(root: unknown, path: string): DotPathResult {
  if (path === ROOT_PATH) {
    return typeof root === "object" && root !== null && !Array.isArray(root)
      ? { value: root, missing: false }
      : { value: undefined, missing: true };
  }
  const segments = splitDotPath(path);
  if (!segments) return { value: undefined, missing: true };
  let current: unknown = root;
  for (const segment of segments) {
    if (typeof current !== "object" || current === null || Array.isArray(current)) {
      return { value: undefined, missing: true };
    }
    const record = current as Record<string, unknown>;
    if (!Object.hasOwn(record, segment)) return { value: undefined, missing: true };
    current = record[segment];
  }
  return { value: current, missing: false };
}
