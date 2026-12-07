import { _electron as electron, expect, test } from "@playwright/test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { closeApp } from "./helpers/electron";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, "..");
const releaseDir = path.join(appRoot, "release");

const executableEnv = process.env.SPHERSE_SMOKE_EXECUTABLE;
const smokeEnabled = !!executableEnv || process.env.SPHERSE_SMOKE === "1";
const expectedVersion = process.env.SPHERSE_SMOKE_VERSION;

test.skip(!smokeEnabled, "packaged smoke test requires SPHERSE_SMOKE=1 or SPHERSE_SMOKE_EXECUTABLE");

test.setTimeout(90_000);

async function discoverExecutable(): Promise<string> {
  if (executableEnv) {
    if (!existsSync(executableEnv)) {
      throw new Error(`SPHERSE_SMOKE_EXECUTABLE does not exist: ${executableEnv}`);
    }
    return executableEnv;
  }
  if (!existsSync(releaseDir)) {
    throw new Error(`no packaged app under ${releaseDir}; run npm run pack or npm run dist first`);
  }
  if (process.platform === "darwin") {
    const entries = await readdir(releaseDir);
    const candidates = ["mac-arm64", "mac-universal", "mac"].filter((dir) => entries.includes(dir));
    if (candidates.length === 0) {
      throw new Error(`no macOS app directory (mac*/Spherse.app) under ${releaseDir}`);
    }
    const binary = path.join(releaseDir, candidates[0], "Spherse.app", "Contents", "MacOS", "Spherse");
    if (!existsSync(binary)) {
      throw new Error(`packaged binary not found: ${binary}`);
    }
    return binary;
  }
  if (process.platform === "win32") {
    const dirs = ["win-unpacked", "win-arm64-unpacked"].filter((dir) => existsSync(path.join(releaseDir, dir)));
    if (dirs.length === 0) {
      throw new Error(`no Windows unpacked directory (win*-unpacked) under ${releaseDir}`);
    }
    const binary = path.join(releaseDir, dirs[0], "Spherse.exe");
    if (!existsSync(binary)) {
      throw new Error(`packaged binary not found: ${binary}`);
    }
    return binary;
  }
  if (process.platform === "linux") {
    const binary = path.join(releaseDir, "linux-unpacked", "Spherse");
    if (!existsSync(binary)) {
      throw new Error(`packaged binary not found: ${binary}`);
    }
    return binary;
  }
  throw new Error(`packaged smoke test does not support platform ${process.platform}`);
}

test("packaged app launches, mounts renderer and serves /health", async () => {
  const executable = await discoverExecutable();
  const userDataDir = await mkdtemp(path.join(tmpdir(), "spherse-smoke-user-"));
  let legacyRoot: string | undefined;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;

  try {
    app = await electron.launch({
      executablePath: executable,
      args: [
        `--user-data-dir=${userDataDir}`,
        ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      ],
      timeout: 60_000,
      env: {
        ...process.env,
        ELECTRON_ENABLE_LOGGING: "1",
      },
    });

    const page = await app.firstWindow({ timeout: 60_000 });
    expect(page).not.toBeNull();
    await page.waitForLoadState("domcontentloaded");

    await page.waitForFunction(() => {
      const root = document.getElementById("root");
      return root !== null && root.childElementCount > 0;
    });

    const port = await page.evaluate(() => window.electronAPI.getServerPort());
    expect(port).toBeGreaterThan(0);

    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });

    if (expectedVersion) {
      const version = await app.evaluate(({ app: electronApp }) => electronApp.getVersion());
      expect(version).toBe(expectedVersion);
    }

    legacyRoot = await mkdtemp(path.join(tmpdir(), "spherse-smoke-legacy-"));
    const agentDir = path.join(legacyRoot, ".spherse", "agents", "assistant");
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
      path.join(legacyRoot, ".spherse", "project.yaml"),
      "id: smoke-legacy\nname: Smoke Legacy\ncreated: 1700000000000\n",
      "utf-8",
    );
    writeFileSync(
      path.join(agentDir, "profile.md"),
      "---\nid: smoke-agent-1\nname: Smoke Assistant\n---\nPrompt.\n",
      "utf-8",
    );
    const db = new DatabaseSync(path.join(agentDir, "sessions.db"));
    db.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, title TEXT, created_at INTEGER, updated_at INTEGER, status TEXT, source TEXT);
      CREATE TABLE events (session_id TEXT NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, time INTEGER NOT NULL, schema_version INTEGER DEFAULT 1);
    `);
    db.prepare("INSERT INTO sessions VALUES ('smoke-s1', 'smoke-agent-1', 'Migrated Smoke', 100, 200, 'active', 'manual')").run();
    db.prepare("INSERT INTO events VALUES ('smoke-s1', 0, 'user/message', ?, 150, 1)").run(
      JSON.stringify({ message: { role: "user", content: "hello sqlite", timestamp: 150 } }),
    );
    db.close();

    await page.evaluate((rootPath) => window.electronAPI.openProject(rootPath), legacyRoot);
    expect(existsSync(path.join(agentDir, "sessions", "smoke-s1", "meta.json"))).toBe(true);
    expect(existsSync(path.join(agentDir, "sessions", "smoke-s1", "00000000.jsonl"))).toBe(true);
    expect(existsSync(path.join(agentDir, "sessions.db"))).toBe(true);
  } finally {
    await closeApp(app);
    if (legacyRoot) {
      await rm(legacyRoot, { recursive: true, force: true }).catch(() => undefined);
    }
    await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
  }
});
