import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SKIP_DIRS_ANY_DEPTH = new Set([
  "node_modules",
  "dist",
  "release",
  "coverage",
  "test-results",
  ".vitest-attachments",
  ".turbo",
  ".git",
  "__tests__",
  "e2e",
]);

const SKIP_ROOT_DIRS = new Set(["public", "resources", "build"]);

const SKIP_REL_PREFIXES = ["src/__tests__", "src/test", "src/generated"];

const SKIP_FILES = new Set(["README.md", ".gitignore", ".DS_Store"]);

const SKIP_FILE_PATTERNS = [
  /\.(?:test|spec)\.[cm]?[jt]sx?$/,
  /^vitest\.setup\.[cm]?[jt]s$/,
  /^(?:vitest|playwright)\.config\.[cm]?[jt]s$/,
];

const PRESETS_GENERATED_FILES = [
  "src/generated/agent-template.ts",
  "src/generated/agent-theme-template.ts",
  "src/generated/agents-index-template.ts",
  "src/generated/presets.ts",
  "src/generated/preset-skills.ts",
];

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function toPosix(p) {
  return p.split("\\").join("/");
}

export function findRepoRoot(startDir) {
  let current = resolve(startDir);
  while (true) {
    const pkgPath = join(current, "package.json");
    if (existsSync(pkgPath)) {
      const pkg = readJson(pkgPath);
      if (Array.isArray(pkg.workspaces)) {
        return current;
      }
    }
    const parent = dirname(current);
    if (parent === current) {
      throw new Error(`Unable to locate workspace root from ${startDir}`);
    }
    current = parent;
  }
}

export function collectExpectedDistFiles(pkgJson) {
  const results = new Set();

  function record(value) {
    if (typeof value !== "string") return;
    const normalized = value.replace(/^\.\//, "");
    if (normalized.startsWith("dist/") && !normalized.includes("*")) {
      results.add(normalized);
    }
  }

  function walkExports(node) {
    if (!node) return;
    if (typeof node === "string") {
      record(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walkExports(item);
      return;
    }
    if (typeof node === "object") {
      for (const val of Object.values(node)) walkExports(val);
    }
  }

  record(pkgJson.main);
  record(pkgJson.types);
  walkExports(pkgJson.exports);

  return [...results];
}

function loadWorkspaceGraph(rootDir) {
  const rootPkg = readJson(join(rootDir, "package.json"));
  const workspaces = rootPkg.workspaces ?? [];
  const byName = new Map();
  const orderIndex = new Map();

  workspaces.forEach((relDir, index) => {
    const dir = resolve(rootDir, relDir);
    const pkg = readJson(join(dir, "package.json"));
    byName.set(pkg.name, { name: pkg.name, dir, relDir: toPosix(relDir), pkg, index });
    orderIndex.set(pkg.name, index);
  });

  for (const ws of byName.values()) {
    const direct = new Set();
    for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
      for (const depName of Object.keys(ws.pkg[field] ?? {})) {
        if (depName !== ws.name && byName.has(depName)) {
          direct.add(depName);
        }
      }
    }
    ws.directInternalDeps = [...direct].sort(
      (a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0),
    );
  }

  return { byName, orderIndex };
}

export function resolveTransitiveUpstreams(rootDir, targetPkgName) {
  const { byName } = loadWorkspaceGraph(rootDir);
  const target = byName.get(targetPkgName);
  if (!target) {
    throw new Error(`Unknown workspace package: ${targetPkgName}`);
  }

  const state = new Map();
  const ordered = [];

  function dfs(name, stack) {
    const s = state.get(name);
    if (s === 2) return;
    if (s === 1) {
      const cycleStart = stack.indexOf(name);
      const cycle = [...stack.slice(cycleStart), name].join(" -> ");
      throw new Error(`Circular internal workspace dependency detected: ${cycle}`);
    }
    state.set(name, 1);
    const node = byName.get(name);
    for (const dep of node.directInternalDeps) {
      dfs(dep, [...stack, name]);
    }
    state.set(name, 2);
    if (name !== targetPkgName) {
      ordered.push(node);
    }
  }

  dfs(targetPkgName, []);
  return ordered;
}

export function getLatestInputMtime(pkgDir, rootDir) {
  let maxMtime = 0;

  function considerFile(filePath) {
    try {
      const mtime = statSync(filePath).mtimeMs;
      if (mtime > maxMtime) maxMtime = mtime;
    } catch {
      return;
    }
  }

  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = toPosix(relative(pkgDir, full));
      if (entry.isDirectory()) {
        if (SKIP_DIRS_ANY_DEPTH.has(entry.name)) continue;
        if (dir === pkgDir && SKIP_ROOT_DIRS.has(entry.name)) continue;
        if (SKIP_REL_PREFIXES.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`))) {
          continue;
        }
        walk(full);
      } else if (entry.isFile()) {
        if (SKIP_FILES.has(entry.name)) continue;
        if (SKIP_FILE_PATTERNS.some((rx) => rx.test(entry.name))) continue;
        considerFile(full);
      }
    }
  }

  walk(pkgDir);

  for (const entry of readdirSync(pkgDir, { withFileTypes: true })) {
    if (!entry.isFile() || !/^tsconfig.*\.json$/.test(entry.name)) continue;
    try {
      const raw = readFileSync(join(pkgDir, entry.name), "utf8");
      if (raw.includes("tsconfig.base.json")) {
        considerFile(join(rootDir, "tsconfig.base.json"));
      }
    } catch {
      continue;
    }
  }

  return maxMtime;
}

export function getOutputStats(pkgDir, pkgJson) {
  const distDir = join(pkgDir, "dist");
  if (!existsSync(distDir)) {
    return { complete: false, minMtimeMs: 0, maxMtimeMs: 0 };
  }

  let fileCount = 0;
  let minMtimeMs = Infinity;
  let maxMtimeMs = 0;

  function walkDist(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walkDist(full);
      } else if (entry.isFile()) {
        fileCount += 1;
        const mtime = statSync(full).mtimeMs;
        if (mtime < minMtimeMs) minMtimeMs = mtime;
        if (mtime > maxMtimeMs) maxMtimeMs = mtime;
      }
    }
  }

  walkDist(distDir);
  if (fileCount === 0) {
    return { complete: false, minMtimeMs: 0, maxMtimeMs: 0 };
  }

  for (const relPath of collectExpectedDistFiles(pkgJson)) {
    if (!existsSync(join(pkgDir, relPath))) {
      return { complete: false, minMtimeMs: 0, maxMtimeMs: 0 };
    }
  }

  if (pkgJson.name === "@spherse/presets") {
    for (const genFile of PRESETS_GENERATED_FILES) {
      if (!existsSync(join(pkgDir, genFile))) {
        return { complete: false, minMtimeMs: 0, maxMtimeMs: 0 };
      }
    }
  }

  return { complete: true, minMtimeMs, maxMtimeMs };
}

export function planUpstreamBuilds(rootDir, targetPkgName) {
  const ordered = resolveTransitiveUpstreams(rootDir, targetPkgName);
  const effectiveOutputMtime = new Map();
  const willRebuild = new Set();
  const toBuild = [];

  for (const ws of ordered) {
    const ownInputMtime = getLatestInputMtime(ws.dir, rootDir);
    let effectiveInputMtime = ownInputMtime;
    let upstreamRebuilt = null;

    for (const depName of ws.directInternalDeps) {
      const depMtime = effectiveOutputMtime.get(depName) ?? 0;
      if (depMtime > effectiveInputMtime) effectiveInputMtime = depMtime;
      if (willRebuild.has(depName) && !upstreamRebuilt) {
        upstreamRebuilt = depName;
      }
    }

    const isBuildable = Boolean(ws.pkg.scripts?.build);
    if (!isBuildable) {
      effectiveOutputMtime.set(ws.name, effectiveInputMtime);
      if (upstreamRebuilt) willRebuild.add(ws.name);
      continue;
    }

    const output = getOutputStats(ws.dir, ws.pkg);
    let reason = null;
    if (!output.complete) {
      reason = "missing dist outputs";
    } else if (upstreamRebuilt) {
      reason = `upstream ${upstreamRebuilt} rebuilt`;
    } else if (effectiveInputMtime > output.minMtimeMs) {
      reason = "inputs newer than dist";
    }

    if (reason) {
      willRebuild.add(ws.name);
      toBuild.push({ name: ws.name, dir: ws.dir, reason });
      effectiveOutputMtime.set(ws.name, Math.max(effectiveInputMtime, output.maxMtimeMs));
    } else {
      effectiveOutputMtime.set(ws.name, output.maxMtimeMs);
    }
  }

  return { upstreams: ordered.filter((ws) => Boolean(ws.pkg.scripts?.build)), toBuild };
}

export function runWorkspaceBuild(rootDir, pkgName) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    const lower = key.toLowerCase();
    if (lower === "npm_config_workspace" || lower === "npm_config_workspaces") {
      delete env[key];
    }
  }

  const npmExecPath = env.npm_execpath;
  let result;
  if (npmExecPath && /\.(?:[cm]?js)$/i.test(npmExecPath)) {
    result = spawnSync(process.execPath, [npmExecPath, "run", "build", "-w", pkgName], {
      cwd: rootDir,
      env,
      stdio: "inherit",
    });
  } else {
    result = spawnSync("npm", ["run", "build", "-w", pkgName], {
      cwd: rootDir,
      env,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
  }

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`Failed to build upstream workspace ${pkgName} (exit ${result.status ?? "unknown"})`);
  }
}

export function resolveTargetPackage(targetArg, cwd = process.cwd()) {
  if (!targetArg) {
    const pkgDir = resolve(cwd);
    const rootDir = findRepoRoot(pkgDir);
    const pkg = readJson(join(pkgDir, "package.json"));
    return { rootDir, targetPkgName: pkg.name };
  }

  const candidateDir = resolve(cwd, targetArg);
  if (existsSync(join(candidateDir, "package.json"))) {
    const rootDir = findRepoRoot(candidateDir);
    const pkg = readJson(join(candidateDir, "package.json"));
    return { rootDir, targetPkgName: pkg.name };
  }

  const rootDir = findRepoRoot(cwd);
  return { rootDir, targetPkgName: targetArg };
}

export function ensureWorkspaceDeps(targetArg, options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const buildFn = options.runBuild ?? runWorkspaceBuild;
  const env = options.env ?? process.env;
  const { rootDir, targetPkgName } = resolveTargetPackage(targetArg, cwd);

  if (env.TURBO_HASH) {
    const upstreams = resolveTransitiveUpstreams(rootDir, targetPkgName).filter((ws) =>
      Boolean(ws.pkg.scripts?.build),
    );
    const missing = upstreams
      .filter((ws) => !getOutputStats(ws.dir, ws.pkg).complete)
      .map((ws) => ws.name);
    if (missing.length > 0) {
      throw new Error(
        `Missing upstream build outputs under TURBO_HASH for ${targetPkgName}: ${missing.join(", ")} (remove --only or run turbo build first)`,
      );
    }
    return { upstreams, toBuild: [], skippedByTurbo: true };
  }

  const plan = planUpstreamBuilds(rootDir, targetPkgName);

  for (const item of plan.toBuild) {
    if (!options.silent) {
      console.log(`[pretest] building ${item.name} (${item.reason})`);
    }
    buildFn(rootDir, item.name);
  }

  return plan;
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
  try {
    ensureWorkspaceDeps(process.argv[2]);
  } catch (err) {
    console.error(`[ensure-workspace-deps] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
