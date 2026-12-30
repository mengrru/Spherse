import { isAbsolute, normalize, win32 } from "../../utils/paths.js";
import { normalizePolicyPath } from "../../utils/path-safety.js";
import { categorizePath } from "./path-category.js";

export function normalizeProjectRelativePath(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }
  if (isAbsolute(trimmed) || win32.isAbsolute(trimmed)) {
    return null;
  }

  const normalized = normalize(trimmed.replace(/\\/g, "/")).replace(/\/+$/, "");
  if (!normalized || normalized === "." || normalized === ".." || normalized.startsWith("../")) {
    return null;
  }

  return normalized;
}

export function isReservedDenyPath(relativePath: string): boolean {
  return categorizePath(relativePath) !== "userFiles";
}

export function normalizeDeniedPath(input: string): string | null {
  const normalized = normalizeProjectRelativePath(input);
  if (!normalized || isReservedDenyPath(normalized)) {
    return null;
  }
  return normalized;
}

export function normalizeDeniedPaths(inputs: readonly string[]): string[] {
  const seen = new Set<string>();
  const deniedPaths: string[] = [];

  for (const input of inputs) {
    const normalized = normalizeDeniedPath(input);
    if (!normalized) {
      continue;
    }
    const dedupeKey = normalizePolicyPath(normalized).toLowerCase();
    if (seen.has(dedupeKey)) {
      continue;
    }

    seen.add(dedupeKey);
    deniedPaths.push(normalized);
  }

  return deniedPaths;
}
