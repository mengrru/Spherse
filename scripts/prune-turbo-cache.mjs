import { existsSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function collectReferencedHashes(runsDir) {
  const hashes = new Set();
  if (!existsSync(runsDir)) return hashes;

  for (const entry of readdirSync(runsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    try {
      const summary = JSON.parse(readFileSync(join(runsDir, entry.name), "utf8"));
      if (Array.isArray(summary?.tasks)) {
        for (const task of summary.tasks) {
          if (typeof task?.hash === "string" && task.hash.length > 0) {
            hashes.add(task.hash);
          }
        }
      }
    } catch {
      continue;
    }
  }

  return hashes;
}

export function extractCacheHash(fileName) {
  const match = /^([0-9a-f]+)(?:-(?:meta|manifest)\.json|\.tar(?:\.zst|\.gz)?)$/i.exec(fileName);
  return match ? match[1] : null;
}

export function pruneTurboCache(rootDir) {
  const turboDir = join(resolve(rootDir), ".turbo");
  const runsDir = join(turboDir, "runs");
  const cacheDir = join(turboDir, "cache");

  if (!existsSync(cacheDir)) {
    return { kept: 0, removed: 0, skipped: true };
  }

  const referencedHashes = collectReferencedHashes(runsDir);
  if (referencedHashes.size === 0) {
    return { kept: 0, removed: 0, skipped: true };
  }

  let kept = 0;
  let removed = 0;

  for (const entry of readdirSync(cacheDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const hash = extractCacheHash(entry.name);
    if (!hash) {
      kept += 1;
      continue;
    }
    if (referencedHashes.has(hash)) {
      kept += 1;
    } else {
      rmSync(join(cacheDir, entry.name), { force: true });
      removed += 1;
    }
  }

  return { kept, removed, skipped: false };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
  } catch {
    return pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
  }
}

if (isMainModule()) {
  const targetRoot = process.argv[2] ? resolve(process.argv[2]) : resolve(process.cwd());
  const result = pruneTurboCache(targetRoot);
  if (result.skipped) {
    console.log("[prune-turbo-cache] skipped (no cache or run summaries found)");
  } else {
    console.log(`[prune-turbo-cache] kept ${result.kept}, removed ${result.removed} stale cache file(s)`);
  }
}
