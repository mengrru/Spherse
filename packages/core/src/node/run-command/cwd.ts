import path from "node:path";
import os from "node:os";
import { AccessDeniedError } from "../../errors.js";

export const DEFAULT_TIMEOUT_MS = 60_000;
const MIN_TIMEOUT_MS = 1000;
export const MAX_TIMEOUT_MS = 1_800_000;

export function clampTimeout(ms: number | undefined): number {
  const v = ms ?? DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.trunc(v), MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);
}

export function expandHome(input: string, home = os.homedir()): string {
  if (input === "~") return home;
  if (input.startsWith("~/") || input.startsWith("~\\")) return path.join(home, input.slice(2));
  return input;
}

function isOsPathInside(parent: string, target: string): boolean {
  const relativePath = path.relative(path.resolve(parent), path.resolve(target));
  return relativePath === "" || (!relativePath.startsWith("..") && !path.isAbsolute(relativePath));
}

export function resolveCommandCwd(projectRoot: string, input: string, home = os.homedir()): string {
  const expanded = expandHome(input, home);
  const resolved = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(projectRoot, expanded);
  if (!isOsPathInside(home, resolved) && !isOsPathInside(projectRoot, resolved)) {
    throw new AccessDeniedError(`cwd outside allowed roots (project root or user home): ${input}`);
  }
  return resolved;
}
