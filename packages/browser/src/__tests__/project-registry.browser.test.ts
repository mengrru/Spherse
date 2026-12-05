import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../worker/polyfills.js";
import { OpfsFsPort } from "@spherse/core";
import type { RpcLogger } from "@spherse/rpc/host";
import { BrowserRpcApp } from "../worker/rpc-app.js";
import { LazySessionStore } from "../worker/lazy-stores.js";
import { readOpfsJson, storageScope, writeOpfsJson } from "../worker/opfs-json.js";
import type { RegistryEntry } from "../worker/registry.js";
import { installIdbConnectionCounter } from "./idb-connection-counter.js";

const openConnections = installIdbConnectionCounter();

const REGISTRY_FILE = `${storageScope()}spherse-registry.json`;
const PROJECT_PREFIX = `${storageScope()}projects/`;
const WARMUP_FAILED = "project warmup failed, skipping runtime";
const conn = { chatAttachment: () => undefined };
const silentLogger: RpcLogger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

interface ListedProject {
  id: string;
  name: string;
  lastOpened?: string;
}

interface SeededProject {
  entry: RegistryEntry;
  sessionDatabases: string[];
}

function recordingLogger() {
  const entries: Array<{ obj: unknown; msg?: string }> = [];
  const record = (obj: unknown, msg?: string): void => {
    entries.push({ obj, msg });
  };
  const logger: RpcLogger = { debug: () => {}, info: record, warn: record, error: record };
  return { logger, entries };
}

async function wipeOpfs(): Promise<void> {
  const root = await navigator.storage.getDirectory();
  for (const name of ["spherse-registry.json", "spherse-model-settings.json", "projects"]) {
    try {
      await root.removeEntry(name, { recursive: true });
    } catch (err) {
      void err;
    }
  }
}

async function listProjects(app: BrowserRpcApp): Promise<ListedProject[]> {
  return app.appRpc.methods.get("connection.projects")!.handler({}, conn) as ListedProject[];
}

async function seedPersistedProjects(names: string[]): Promise<SeededProject[]> {
  const app = await BrowserRpcApp.create({ logger: silentLogger });
  const seeded: SeededProject[] = [];
  const entries: RegistryEntry[] = [];
  for (const name of names) {
    const record = app.registry.get(await app.registry.create(name))!;
    const { entry, handle } = record;
    const sessionDatabases = handle.agents.list().map(
      (profile) =>
        `spherse-sessions:${PROJECT_PREFIX}${entry.dirName}/${handle.agents.get(profile.id)!.getRelAgentDir()}`,
    );
    entries.push(entry);
    seeded.push({ entry, sessionDatabases });
  }
  for (const entry of entries) await app.registry.remove(entry.id);
  await writeOpfsJson(REGISTRY_FILE, { projects: entries });
  return seeded;
}

function blockSessionDatabasesOf(dirName: string): void {
  const prefix = `spherse-sessions:${PROJECT_PREFIX}${dirName}/`;
  const open = IDBFactory.prototype.open;
  vi.spyOn(IDBFactory.prototype, "open").mockImplementation(function (this: IDBFactory, name: string, version?: number) {
    if (name.startsWith(prefix)) throw new DOMException("The session database cannot be opened", "UnknownError");
    return open.call(this, name, version);
  });
}

function failWritesTo(fileName: string): void {
  const createWritable = FileSystemFileHandle.prototype.createWritable;
  vi.spyOn(FileSystemFileHandle.prototype, "createWritable").mockImplementation(function (this: FileSystemFileHandle) {
    if (this.name === fileName) return Promise.reject(new DOMException("The write exceeded the storage quota", "QuotaExceededError"));
    return createWritable.call(this);
  });
}

async function databaseIsReleased(name: string): Promise<boolean> {
  if (openConnections(name) > 0) return false;
  return new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve(true);
    request.onerror = () => resolve(false);
    request.onblocked = () => resolve(false);
  });
}

describe("browser project registry warm-up", () => {
  beforeEach(() => wipeOpfs());

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lists only the projects whose warm-up succeeded and lets a skipped project open once its session stores recover", async () => {
    const [healthy, blocked] = await seedPersistedProjects(["healthy", "blocked"]);
    blockSessionDatabasesOf("blocked");
    const closeSessionStore = vi.spyOn(LazySessionStore.prototype, "close");
    const logs = recordingLogger();
    const app = await BrowserRpcApp.create({ logger: logs.logger });

    expect((await listProjects(app)).map((project) => project.name)).toEqual(["healthy"]);
    expect(app.registry.list()).toEqual([healthy.entry.id]);
    expect(closeSessionStore).toHaveBeenCalledTimes(blocked.sessionDatabases.length);
    expect(logs.entries).toContainEqual(
      expect.objectContaining({ obj: expect.objectContaining({ dirName: "blocked" }), msg: WARMUP_FAILED }),
    );

    vi.restoreAllMocks();

    await expect(app.registry.create("blocked")).resolves.toBe(blocked.entry.id);
    expect((await listProjects(app)).map((project) => project.name).sort()).toEqual(["blocked", "healthy"]);
  });

  it("skips a project whose registry entry cannot be written back, closes the runtime it opened and leaves the registry file untouched", async () => {
    const [seeded] = await seedPersistedProjects(["quota"]);
    failWritesTo("spherse-registry.json");
    const logs = recordingLogger();
    const app = await BrowserRpcApp.create({ logger: logs.logger });

    expect(app.registry.list()).toEqual([]);
    await expect(listProjects(app)).resolves.toEqual([]);
    expect(await readOpfsJson(REGISTRY_FILE, null)).toEqual({ projects: [seeded.entry] });
    for (const name of seeded.sessionDatabases) {
      expect(await databaseIsReleased(name)).toBe(true);
    }
    expect(logs.entries).toContainEqual(
      expect.objectContaining({ obj: expect.objectContaining({ dirName: "quota" }), msg: WARMUP_FAILED }),
    );
  });

  it("rejects create and leaves no project behind when the new project's session stores cannot open", async () => {
    blockSessionDatabasesOf("blocked");
    const logs = recordingLogger();
    const app = await BrowserRpcApp.create({ logger: logs.logger });
    const closeSessionStore = vi.spyOn(LazySessionStore.prototype, "close");

    await expect(app.registry.create("blocked")).rejects.toMatchObject({ name: "UnknownError" });

    expect(app.registry.list()).toEqual([]);
    await expect(listProjects(app)).resolves.toEqual([]);
    expect(closeSessionStore).toHaveBeenCalled();
    expect(await readOpfsJson(REGISTRY_FILE, { projects: [] })).toEqual({ projects: [] });
  });
});

describe("browser project registry id conflicts", () => {
  beforeEach(() => wipeOpfs());

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("syncs the persisted registry entry to the regenerated project id so the next start keeps it", async () => {
    const [alpha, beta] = await seedPersistedProjects(["alpha", "beta"]);
    const betaFs = await OpfsFsPort.open(`${PROJECT_PREFIX}beta`);
    const config = await betaFs.readFile(".spherse/project.yaml");
    await betaFs.writeFile(".spherse/project.yaml", config.replace(/^id: .*$/m, `id: ${alpha.entry.id}`));
    const logs = recordingLogger();
    const app = await BrowserRpcApp.create({ logger: logs.logger });

    const betaId = app.registry.list().find((id) => id !== alpha.entry.id)!;

    expect(betaId).toMatch(/^[0-9a-f]{8}$/);
    expect(app.registry.get(betaId)!.entry).toEqual({ ...beta.entry, id: betaId, lastOpened: expect.any(String) });
    expect(app.registry.get(betaId)!.handle.project.projectId).toBe(betaId);
    expect((await listProjects(app)).map((project) => project.id).sort()).toEqual([alpha.entry.id, betaId].sort());
    expect(await readOpfsJson(REGISTRY_FILE, null)).toEqual({
      projects: [{ ...alpha.entry, lastOpened: expect.any(String) }, { ...beta.entry, id: betaId, lastOpened: expect.any(String) }],
    });
    expect(logs.entries).toContainEqual(
      expect.objectContaining({ obj: { originalId: alpha.entry.id, newId: betaId }, msg: "project id conflict, regenerated" }),
    );

    const nextLogs = recordingLogger();
    const restarted = await BrowserRpcApp.create({ logger: nextLogs.logger });

    expect(restarted.registry.list().sort()).toEqual([alpha.entry.id, betaId].sort());
    expect(restarted.registry.get(betaId)!.entry.dirName).toBe("beta");
    expect(nextLogs.entries.filter((entry) => entry.msg === "project id conflict, regenerated")).toEqual([]);
  });
});
