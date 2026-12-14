import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function checkRepoHygiene(rootDir) {
  const absRoot = resolve(rootDir);
  if (!existsSync(join(absRoot, ".git"))) {
    return { ok: true, skipped: true, trackedIgnored: [] };
  }

  const res = spawnSync(
    "git",
    ["ls-files", "-i", "-c", "--exclude-per-directory=.gitignore", "-z"],
    {
      cwd: absRoot,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    },
  );

  if (res.error) {
    return {
      ok: false,
      skipped: false,
      trackedIgnored: [],
      error: `failed to run git ls-files: ${res.error.message}`,
    };
  }

  if (res.status !== 0) {
    return {
      ok: false,
      skipped: false,
      trackedIgnored: [],
      error: `git ls-files exited with status ${res.status}: ${(res.stderr || "").trim()}`,
    };
  }

  const trackedIgnored = (res.stdout || "")
    .split("\0")
    .filter((entry) => entry.length > 0)
    .sort();

  return {
    ok: trackedIgnored.length === 0,
    skipped: false,
    trackedIgnored,
  };
}

function runCli() {
  const rootDir = resolve(process.argv[2] ?? process.cwd());
  const result = checkRepoHygiene(rootDir);

  if (result.skipped) {
    console.log("check-repo-hygiene: skipped (no .git found)");
    return;
  }

  if (result.error) {
    console.error(`check-repo-hygiene: ${result.error}`);
    process.exit(1);
  }

  if (result.ok) {
    console.log("check-repo-hygiene: OK (0 tracked files matching .gitignore)");
    return;
  }

  console.error(
    `check-repo-hygiene: found ${result.trackedIgnored.length} tracked file(s) matching .gitignore:`,
  );
  for (const file of result.trackedIgnored) {
    console.error(`  - ${file}`);
  }
  console.error("Remove them from git index with `git rm --cached <file>` (or `git rm <file>`).");
  process.exit(1);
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
  runCli();
}
