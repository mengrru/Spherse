import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../worker/polyfills.js";
import { OpfsFsPort } from "@spherse/storage/opfs";
import type { RpcLogger } from "@spherse/rpc/host";
import { BrowserRpcApp } from "../worker/rpc-app.js";
import { readOpfsJson, storageScope, writeOpfsJson } from "../worker/opfs-json.js";
import type { RegistryEntry } from "../worker/registry.js";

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
    const { entry } = record;
    entries.push(entry);
    seeded.push({ entry });
  }
  for (const entry of entries) await app.registry.remove(entry.id);
  await writeOpfsJson(REGISTRY_FILE, { projects: entries });
  return seeded;
}

function failWritesTo(fileName: string): void {
  const createWritable = FileSystemFileHandle.prototype.createWritable;
  vi.spyOn(FileSystemFileHandle.prototype, "createWritable").mockImplementation(function (this: FileSystemFileHandle) {
    if (this.name === fileName) {
      return Promise.reject(new DOMException("The write exceeded the storage quota", "QuotaExceededError"));
    }
    return createWritable.call(this);
  });
}

describe("browser project registry warm-up", () => {
  beforeEach(() => wipeOpfs());

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("lists only the projects whose warm-up succeeded and lets a skipped project open once repaired", async () => {
    const [healthy, broken] = await seedPersistedProjects(["healthy", "broken"]);
    const brokenFs = await OpfsFsPort.open(`${PROJECT_PREFIX}broken`);
    const originalYaml = await brokenFs.readFile(".spherse/project.yaml");
    await brokenFs.writeFile(".spherse/project.yaml", "id: [unclosed");

    const logs = recordingLogger();
    const app = await BrowserRpcApp.create({ logger: logs.logger });

    expect((await listProjects(app)).map((project) => project.name)).toEqual(["healthy"]);
    expect(app.registry.list()).toEqual([healthy.entry.id]);
    expect(logs.entries).toContainEqual(
      expect.objectContaining({ obj: expect.objectContaining({ dirName: "broken" }), msg: WARMUP_FAILED }),
    );

    await brokenFs.writeFile(".spherse/project.yaml", originalYaml);

    await expect(app.registry.create("broken")).resolves.toBe(broken.entry.id);
    expect((await listProjects(app)).map((project) => project.name).sort()).toEqual(["broken", "healthy"]);
  });

  it("skips a project whose registry entry cannot be written back, closes the runtime it opened and leaves the registry file untouched", async () => {
    const [seeded] = await seedPersistedProjects(["quota"]);
    failWritesTo("spherse-registry.json");
    const logs = recordingLogger();
    const app = await BrowserRpcApp.create({ logger: logs.logger });

    expect(app.registry.list()).toEqual([]);
    await expect(listProjects(app)).resolves.toEqual([]);
    expect(await readOpfsJson(REGISTRY_FILE, null)).toEqual({ projects: [seeded.entry] });
    expect(logs.entries).toContainEqual(
      expect.objectContaining({ obj: expect.objectContaining({ dirName: "quota" }), msg: WARMUP_FAILED }),
    );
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
      projects: [
        { ...alpha.entry, lastOpened: expect.any(String) },
        { ...beta.entry, id: betaId, lastOpened: expect.any(String) },
      ],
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
