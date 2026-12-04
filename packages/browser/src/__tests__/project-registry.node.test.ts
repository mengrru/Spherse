import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentHost, type AgentHost, type Logger } from "@spherse/core";
import { NodeFsPort } from "@spherse/core/node";
import { createRunConfigFanout } from "@spherse/rpc/model-settings";
import type { AnyRpcGroup, ProjectChatHub } from "@spherse/rpc/registry";

const { openFsPort, opfsFiles } = vi.hoisted(() => ({
  openFsPort: vi.fn(),
  opfsFiles: new Map<string, unknown>(),
}));

vi.mock("@spherse/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spherse/core")>();
  return { ...actual, OpfsFsPort: { open: openFsPort } };
});

vi.mock("../worker/opfs-json.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../worker/opfs-json.js")>();
  return {
    ...actual,
    readOpfsJson: async <T>(filename: string, fallback: T): Promise<T> =>
      opfsFiles.has(filename) ? (opfsFiles.get(filename) as T) : fallback,
    writeOpfsJson: async (filename: string, value: unknown): Promise<void> => {
      opfsFiles.set(filename, JSON.parse(JSON.stringify(value)));
    },
  };
});

import { storageScope } from "../worker/opfs-json.js";
import { BrowserProjectRegistry, type RegistryEntry } from "../worker/registry.js";

const REGISTRY_FILE = `${storageScope()}spherse-registry.json`;
const WARMUP_FAILED = "project warmup failed, skipping runtime";

class ProjectFsPort extends NodeFsPort {
  failConfigWrites = false;

  override async writeFile(relPath: string, content: string): Promise<void> {
    if (this.failConfigWrites && relPath.endsWith("project.yaml")) throw new Error("disk full");
    await super.writeFile(relPath, content);
  }
}

interface ProbeState {
  opened: Array<{ projectId: string; isClosed(): boolean }>;
  disposals: number;
}

function createProbe(): { state: ProbeState; group: AnyRpcGroup } {
  const state: ProbeState = { opened: [], disposals: 0 };
  const group: AnyRpcGroup = {
    name: "test-project-probe",
    inject: ["project"],
    optional: false,
    methodSchemas: new Map(),
    apply(ctx) {
      const { project } = ctx;
      state.opened.push({
        projectId: project.projectId,
        isClosed: () => {
          try {
            void project.config;
            return false;
          } catch {
            return true;
          }
        },
      });
      ctx.effect(() => () => {
        state.disposals += 1;
      });
    },
  };
  return { state, group };
}

const pendingGroup: AnyRpcGroup = {
  name: "test-pending-group",
  inject: ["serviceThatIsNeverProvided"],
  optional: false,
  methodSchemas: new Map(),
  apply() {},
};

function createRegistry(host: AgentHost, groups: ReadonlyArray<AnyRpcGroup>) {
  const warn = vi.fn();
  const logger: Logger = {
    level: "silent",
    info: () => {},
    warn,
    error: () => {},
    debug: () => {},
    trace: () => {},
    fatal: () => {},
    child: () => logger,
  };
  const chatHub: ProjectChatHub = { startDetachedRun: async () => {}, closeRuntime: () => {} };
  let registry: BrowserProjectRegistry;
  const fanout = createRunConfigFanout({
    listProjects: () => registry.listRecords().map((record) => record.handle),
  });
  registry = new BrowserProjectRegistry(logger, host, { chatHub, fanout, groups });
  return { registry, warn };
}

function registryEntry(dirName: string, id: string): RegistryEntry {
  return { id, name: dirName, dirName, createdAt: 1, lastOpened: "2026-01-01T00:00:00.000Z" };
}

describe("BrowserProjectRegistry open rollback", () => {
  let host: AgentHost;
  let root: string;
  let registry: BrowserProjectRegistry | undefined;

  const writeProject = (dirName: string, id: string): string => {
    const metaDir = path.join(root, "projects", dirName, ".spherse");
    fs.mkdirSync(metaDir, { recursive: true });
    fs.writeFileSync(path.join(metaDir, "project.yaml"), `id: ${id}\nname: ${dirName}\ncreated: 1\n`);
    return metaDir;
  };

  beforeEach(async () => {
    opfsFiles.clear();
    openFsPort.mockReset();
    root = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-browser-registry-"));
    openFsPort.mockImplementation(async (dirName: string) => new ProjectFsPort(path.join(root, dirName)));
    host = await createAgentHost();
  });

  afterEach(async () => {
    await registry?.removeAll();
    registry = undefined;
    await host.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("disposes the project and registers nothing when attaching the rpc groups fails", async () => {
    writeProject("alpha", "p-alpha");
    opfsFiles.set(REGISTRY_FILE, { projects: [registryEntry("alpha", "p-alpha")] });
    const { state, group } = createProbe();
    const harness = createRegistry(host, [group, pendingGroup]);
    registry = harness.registry;

    await expect(registry.load()).resolves.toBeUndefined();

    expect(registry.list()).toEqual([]);
    expect(registry.listInfo()).toEqual([]);
    expect(state.opened.map((item) => item.projectId)).toEqual(["p-alpha"]);
    expect(state.opened.map((item) => item.isClosed())).toEqual([true]);
    expect(state.disposals).toBe(1);
    expect(harness.warn).toHaveBeenCalledTimes(1);
    expect(harness.warn.mock.calls[0]).toEqual([expect.objectContaining({ dirName: "alpha" }), WARMUP_FAILED]);
  });

  it("disposes the project and registers nothing when a conflicting project id cannot be regenerated", async () => {
    const betaConfig = writeProject("beta", "dup");
    writeProject("alpha", "dup");
    const alpha = registryEntry("alpha", "dup");
    const beta = registryEntry("beta", "stale-beta");
    opfsFiles.set(REGISTRY_FILE, { projects: [alpha, beta] });
    openFsPort.mockImplementation(async (dirName: string) => {
      const port = new ProjectFsPort(path.join(root, dirName));
      port.failConfigWrites = true;
      return port;
    });
    const { state, group } = createProbe();
    const harness = createRegistry(host, [group]);
    registry = harness.registry;

    await expect(registry.load()).resolves.toBeUndefined();

    expect(registry.list()).toEqual(["dup"]);
    expect(registry.get("dup")!.entry.dirName).toBe("alpha");
    expect(state.opened.map((item) => item.projectId)).toEqual(["dup", "dup"]);
    expect(state.opened.map((item) => item.isClosed())).toEqual([false, true]);
    expect(state.disposals).toBe(1);
    expect(fs.readFileSync(path.join(betaConfig, "project.yaml"), "utf-8")).toContain("id: dup");
    expect(opfsFiles.get(REGISTRY_FILE)).toEqual({ projects: [{ ...alpha, lastOpened: expect.any(String) }, beta] });
    expect(harness.warn).toHaveBeenCalledTimes(1);
    expect(harness.warn.mock.calls[0]).toEqual([expect.objectContaining({ dirName: "beta" }), WARMUP_FAILED]);
  });
});
