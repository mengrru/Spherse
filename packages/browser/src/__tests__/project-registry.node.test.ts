import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROJECT_ZIP_ERROR_CODES, RpcErrorCode } from "@spherse/contracts";
import type { AgentHost } from "@spherse/core";

const { openFsPort, opfsFiles } = vi.hoisted(() => ({ openFsPort: vi.fn(), opfsFiles: new Map<string, unknown>() }));

vi.mock("@spherse/storage/opfs", () => ({
  OpfsFsPort: { open: openFsPort },
}));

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

  it("creates a quickstart project with guided side panel, floating assistant, shared session binding, and deduplicated names", async () => {
    const { registry: opened } = createRegistry(host, { groups: [createProbe().group] });
    registry = opened;

    const firstId = await opened.create("快速开始", { template: "quickstart", locale: "zh-CN" });
    const firstRecord = opened.get(firstId);
    expect(firstRecord).toBeDefined();
    expect(firstRecord!.entry.name).toBe("快速开始");
    expect(firstRecord!.entry.dirName).toBe("quick-start");

    expect(firstRecord!.handle.project.getSidePanelSettings()).toEqual({
      path: "quick-start/side-panel.html",
    });
    const { panels } = firstRecord!.handle.project.getFloatingPanelSettings();
    expect(panels).toHaveLength(1);
    expect(panels[0]).toMatchObject({
      path: "quick-start/floating-assistant.html",
      name: "小助手",
      defaultSize: { width: 280, height: 176 },
      defaultPosition: { anchor: "bottom-right", offsetX: 20, offsetY: 96 },
    });

    const projectDir = path.join(root, "projects", "quick-start");
    const sideHtml = fs.readFileSync(path.join(projectDir, "quick-start", "side-panel.html"), "utf-8");
    const floatingHtml = fs.readFileSync(
      path.join(projectDir, "quick-start", "floating-assistant.html"),
      "utf-8",
    );
    expect(sideHtml).toContain('lang="zh-CN" data-initial-locale="zh-CN"');
    expect(floatingHtml).toContain('lang="zh-CN" data-initial-locale="zh-CN"');

    const state = JSON.parse(
      fs.readFileSync(path.join(projectDir, "quick-start", "state.data.json"), "utf-8"),
    ) as { binding: { agentId: string; sessionId?: string } };
    expect(state.binding.agentId).toBeTruthy();
    expect(state.binding.sessionId).toBeUndefined();

    const agentStore = firstRecord!.handle.agents.get(state.binding.agentId);
    expect(agentStore).toBeDefined();
    const sessions = await agentStore!.sessions.listSessions();
    expect(sessions).toEqual([]);

    const secondId = await opened.create("快速开始", { template: "quickstart", locale: "en" });
    expect(secondId).not.toBe(firstId);
    const secondRecord = opened.get(secondId);
    expect(secondRecord?.entry.name).toBe("快速开始-2");
    expect(secondRecord?.entry.dirName).toBe("quick-start-2");
    expect(secondRecord?.handle.project.getFloatingPanelSettings().panels[0]?.name).toBe("Assistant");
    const secondSideHtml = fs.readFileSync(
      path.join(root, "projects", "quick-start-2", "quick-start", "side-panel.html"),
      "utf-8",
    );
    expect(secondSideHtml).toContain('lang="en" data-initial-locale="en"');
  });

  it("persists renamed project name to project.yaml and spherse-registry.json without changing dirName", async () => {
    const { registry: opened } = createRegistry(host, { groups: [createProbe().group] });
    registry = opened;

    const projectId = await opened.create("Initial Space");
    const record = opened.get(projectId)!;
    const originalDirName = record.entry.dirName;

    await record.handle.project.updateName("  Renamed Space  ");

    expect(opened.getInfo(projectId)?.name).toBe("Renamed Space");
    expect(opened.get(projectId)?.entry.name).toBe("Renamed Space");
    expect(opened.get(projectId)?.entry.dirName).toBe(originalDirName);

    const persisted = opfsFiles.get(REGISTRY_FILE) as {
      projects: Array<{ id: string; name: string; dirName: string }>;
    };
    expect(persisted.projects).toEqual([
      expect.objectContaining({ id: projectId, name: "Renamed Space", dirName: originalDirName }),
    ]);
    const yaml = fs.readFileSync(
      path.join(root, "projects", originalDirName, ".spherse", "project.yaml"),
      "utf-8",
    );
    expect(yaml).toContain("name: Renamed Space");
  });

  it("keeps deduplicated quickstart display names within 64 code points", async () => {
    const { registry: opened } = createRegistry(host, { groups: [createProbe().group] });
    registry = opened;

    const base = "星".repeat(64);
    const firstId = await opened.create(base, { template: "quickstart", locale: "zh-CN" });
    const secondId = await opened.create(base, { template: "quickstart", locale: "zh-CN" });

    const firstName = opened.getInfo(firstId)!.name;
    const secondName = opened.getInfo(secondId)!.name;
    expect(Array.from(firstName).length).toBe(64);
    expect(Array.from(secondName).length).toBe(64);
    expect(secondName.endsWith("-2")).toBe(true);
  });

  it("rolls back quickstart project creation and destroys OPFS directory when template write fails", async () => {
    let createdPort: ProjectFsPort | null = null;
    openFsPort.mockImplementation(async (dirName: string) => {
      const port = new ProjectFsPort(path.join(root, dirName));
      port.failWritePath = "quick-start/floating-assistant.html";
      createdPort = port;
      return port;
    });
    const { registry: opened } = createRegistry(host, { groups: [createProbe().group] });
    registry = opened;

    await expect(
      opened.create("Quick Start", { template: "quickstart", locale: "en" }),
    ).rejects.toThrow("simulated write failure");

    expect(opened.list()).toEqual([]);
    expect(createdPort).not.toBeNull();
    expect(createdPort!.destroyed).toBe(true);
    expect(fs.existsSync(path.join(root, "projects", "quick-start"))).toBe(false);
    expect(opfsFiles.get(REGISTRY_FILE)).toBeUndefined();
  });

  it("maps QuotaExceededError during quickstart creation and cleans up", async () => {
    const createdPorts: ProjectFsPort[] = [];
    openFsPort.mockImplementation(async (dirName: string) => {
      const port = new ProjectFsPort(path.join(root, dirName));
      port.failWritePath = "quick-start/side-panel.html";
      const quotaErr = new Error("quota exceeded");
      quotaErr.name = "QuotaExceededError";
      port.failWriteError = quotaErr;
      createdPorts.push(port);
      return port;
    });
    const { registry: opened } = createRegistry(host, { groups: [createProbe().group] });
    registry = opened;

    await expect(
      opened.create("Quick Start", { template: "quickstart", locale: "en" }),
    ).rejects.toMatchObject({
      code: RpcErrorCode.AppInvalidState,
      data: { code: PROJECT_ZIP_ERROR_CODES.QUOTA_EXCEEDED },
    });
    expect(opened.list()).toEqual([]);
    expect(createdPorts).toHaveLength(1);
    expect(createdPorts[0].destroyed).toBe(true);
  });

  it("waits for an in-flight quickstart creation during closeAll and rejects new creations after closing", async () => {
    let hitGate!: () => void;
    const gateHit = new Promise<void>((resolve) => {
      hitGate = resolve;
    });
    let releaseGate!: () => void;
    const gateHold = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    openFsPort.mockImplementation(async (dirName: string) => {
      const port = new ProjectFsPort(path.join(root, dirName));
      port.writeGatePath = "quick-start/side-panel.html";
      port.onWriteGateHit = hitGate;
      port.writeGatePromise = gateHold;
      return port;
    });
    const probe = createProbe();
    const { registry: opened } = createRegistry(host, { groups: [probe.group] });
    registry = opened;

    const createPromise = opened.create("Quick Start", { template: "quickstart", locale: "en" });
    await gateHit;

    expect(opened.list()).toEqual([]);
    let closeDone = false;
    const closePromise = opened.closeAll().then(() => {
      closeDone = true;
    });
    await Promise.resolve();
    expect(closeDone).toBe(false);

    releaseGate();
    await createPromise;
    await closePromise;

    expect(opened.list()).toEqual([]);
    expect(probe.state.opened).toHaveLength(1);
    expect(probe.state.opened[0].isClosed()).toBe(true);
    await expect(
      opened.create("Quick Start", { template: "quickstart", locale: "en" }),
    ).rejects.toThrow("Browser project registry is closing");
  });
});
