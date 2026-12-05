import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentHost } from "@spherse/core";

const { openFsPort, opfsFiles } = vi.hoisted(() => ({ openFsPort: vi.fn(), opfsFiles: new Map<string, unknown>() }));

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
import type { BrowserProjectRegistry } from "../worker/registry.js";
import {
  ProjectFsPort,
  WARMUP_FAILED,
  createProbe,
  createRegistry,
  pendingGroup,
  readProjectId,
  registryEntry,
  setup,
  writeProject,
} from "./project-registry-test-support.js";

const REGISTRY_FILE = `${storageScope()}spherse-registry.json`;

describe("BrowserProjectRegistry open rollback", () => {
  let host: AgentHost;
  let root: string;
  let registry: BrowserProjectRegistry | undefined;

  beforeEach(async () => {
    ({ root, host } = await setup({ openFsPort, opfsFiles }));
  });

  afterEach(async () => {
    await registry?.removeAll();
    registry = undefined;
    await host.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("disposes the project and registers nothing when attaching the rpc groups fails", async () => {
    writeProject(root, "alpha", "p-alpha");
    opfsFiles.set(REGISTRY_FILE, { projects: [registryEntry("alpha", "p-alpha")] });
    const { state, group } = createProbe();
    const harness = createRegistry(host, { groups: [group, pendingGroup] });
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
    const betaConfig = writeProject(root, "beta", "dup");
    writeProject(root, "alpha", "dup");
    const alpha = registryEntry("alpha", "dup");
    const beta = registryEntry("beta", "stale-beta");
    opfsFiles.set(REGISTRY_FILE, { projects: [alpha, beta] });
    openFsPort.mockImplementation(async (dirName: string) => {
      const port = new ProjectFsPort(path.join(root, dirName));
      port.failConfigWrites = true;
      return port;
    });
    const { state, group } = createProbe();
    const harness = createRegistry(host, { groups: [group] });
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

describe("BrowserProjectRegistry duplicate ids", () => {
  let host: AgentHost;
  let root: string;
  let registry: BrowserProjectRegistry | undefined;

  beforeEach(async () => {
    ({ root, host } = await setup({ openFsPort, opfsFiles }));
  });

  afterEach(async () => {
    await registry?.removeAll();
    registry = undefined;
    await host.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("opens the second entry under a regenerated id when two entries share one", async () => {
    writeProject(root, "alpha", "dup");
    writeProject(root, "beta", "dup");
    opfsFiles.set(REGISTRY_FILE, { projects: [registryEntry("alpha", "dup"), registryEntry("beta", "dup")] });
    const { state, group } = createProbe();
    const harness = createRegistry(host, { groups: [group] });
    registry = harness.registry;

    await registry.load();

    const [alphaId, betaId] = registry.list();
    expect(alphaId).toBe("dup");
    expect(betaId).toMatch(/^[0-9a-f]{8}$/);
    expect(state.opened.map((item) => item.projectId)).toEqual(["dup", "dup"]);
    expect(registry.getInfo(betaId)).toMatchObject({ id: betaId, name: "beta", rootPath: expect.stringContaining("/projects/beta") });
    expect(await registry.create("beta")).toBe(betaId);
    expect(await registry.create("alpha")).toBe("dup");
    expect(readProjectId(root, "beta")).toBe(betaId);
    expect(opfsFiles.get(REGISTRY_FILE)).toEqual({
      projects: [expect.objectContaining({ dirName: "alpha", id: "dup" }), expect.objectContaining({ dirName: "beta", id: betaId })],
    });
    expect(harness.warn).toHaveBeenCalledTimes(1);
    expect(harness.warn).toHaveBeenCalledWith(
      expect.objectContaining({ originalId: "dup", newId: betaId }),
      "project id conflict, regenerated",
    );
  });

  it("opens each entry under its own id when only the registry file repeats an id", async () => {
    writeProject(root, "alpha", "shared");
    writeProject(root, "beta", "p-beta");
    opfsFiles.set(REGISTRY_FILE, { projects: [registryEntry("alpha", "shared"), registryEntry("beta", "shared")] });
    const { registry: opened, warn } = createRegistry(host, { groups: [createProbe().group] });
    registry = opened;

    await opened.load();

    expect(opened.list().sort()).toEqual(["p-beta", "shared"]);
    expect(await opened.create("beta")).toBe("p-beta");
    expect(await opened.create("alpha")).toBe("shared");
    expect(opened.getInfo("p-beta")?.name).toBe("beta");
    expect(warn).not.toHaveBeenCalled();
  });
});
