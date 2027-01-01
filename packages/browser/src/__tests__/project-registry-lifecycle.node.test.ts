import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentHost } from "@spherse/core";
import { NodeFsPort } from "@spherse/storage/node";

const { openFsPort, opfsFiles, opfsWriteError, rootPortRef } = vi.hoisted(() => ({
  openFsPort: vi.fn(),
  opfsFiles: new Map<string, unknown>(),
  opfsWriteError: { reason: undefined as unknown },
  rootPortRef: { current: undefined as NodeFsPort | undefined },
}));

vi.mock("@spherse/storage/opfs", () => ({
  OpfsFsPort: { open: openFsPort },
}));

vi.mock("../worker/opfs-json.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../worker/opfs-json.js")>();
  return {
    ...actual,
    getWorkerOpfsRootPort: async () => {
      if (!rootPortRef.current) throw new Error("rootPort not initialized");
      return rootPortRef.current;
    },
    readOpfsJson: async <T>(filename: string, fallback: T): Promise<T> =>
      opfsFiles.has(filename) ? (opfsFiles.get(filename) as T) : fallback,
    writeOpfsJson: async (filename: string, value: unknown): Promise<void> => {
      if (opfsWriteError.reason !== undefined) throw opfsWriteError.reason;
      opfsFiles.set(filename, JSON.parse(JSON.stringify(value)));
    },
  };
});

import { storageScope } from "../worker/opfs-json.js";
import type { BrowserProjectRegistry } from "../worker/registry.js";
import {
  createProbe,
  createRegistry,
  registryEntry,
  setup,
  writeProject,
  type ProbeState,
} from "./project-registry-test-support.js";

const REGISTRY_FILE = `${storageScope()}spherse-registry.json`;

function removeRoot(root: string): void {
  fs.rmSync(root, { recursive: true, force: true });
}

describe("BrowserProjectRegistry remove", () => {
  let host: AgentHost;
  let root: string;
  let registry: BrowserProjectRegistry | undefined;

  const boot = async (): Promise<{ state: ProbeState; error: ReturnType<typeof vi.fn> }> => {
    ({ root, host } = await setup({ openFsPort, opfsFiles }));
    rootPortRef.current = new NodeFsPort(root);
    writeProject(root, "alpha", "p-alpha");
    opfsFiles.set(REGISTRY_FILE, { projects: [registryEntry("alpha", "p-alpha")] });
    const { state, group } = createProbe();
    const harness = createRegistry(host, { groups: [group] });
    registry = harness.registry;
    await registry.load();
    return { state, error: harness.error };
  };

  afterEach(async () => {
    opfsWriteError.reason = undefined;
    rootPortRef.current = undefined;
    await registry?.removeAll();
    registry = undefined;
    await host.dispose();
    removeRoot(root);
  });

  it("closes the project and reports the failed registry write", async () => {
    const { state, error } = await boot();
    opfsWriteError.reason = new Error("disk full");

    await expect(registry!.remove("p-alpha")).rejects.toThrow("disk full");

    expect(state.opened[0].isClosed()).toBe(true);
    expect(state.disposals).toBe(1);
    expect(registry!.list()).toEqual([]);
    expect(opfsFiles.get(REGISTRY_FILE)).toEqual({ projects: [expect.objectContaining({ dirName: "alpha" })] });
    expect(error).not.toHaveBeenCalled();
  });

  it("reports a failed close after a successful registry write", async () => {
    await boot();
    vi.spyOn(registry!.get("p-alpha")!.handle.fiber, "dispose").mockRejectedValue(new Error("dispose boom"));

    await expect(registry!.remove("p-alpha")).rejects.toThrow("dispose boom");

    expect(opfsFiles.get(REGISTRY_FILE)).toEqual({ projects: [] });
  });

  it("reports the write error and logs a failed close when both fail", async () => {
    const { state, error } = await boot();
    opfsWriteError.reason = new Error("disk full");
    vi.spyOn(registry!.get("p-alpha")!.handle.fiber, "dispose").mockRejectedValue(new Error("dispose boom"));

    await expect(registry!.remove("p-alpha")).rejects.toThrow("disk full");

    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      { projectId: "p-alpha", err: expect.objectContaining({ message: "dispose boom" }) },
      "project close failed after a failed registry write",
    );
    expect(state.opened[0].isClosed()).toBe(false);
  });

  it("serializes concurrent create and remove without resurrecting the removed project", async () => {
    await boot();

    const [createdId] = await Promise.all([
      registry!.create("beta"),
      registry!.remove("p-alpha"),
    ]);

    expect(registry!.list()).toEqual([createdId]);
    expect(opfsFiles.get(REGISTRY_FILE)).toEqual({
      projects: [expect.objectContaining({ id: createdId, name: "beta" })],
    });
  });

  it("closeAll() closes open projects without mutating persisted registry and rejects subsequent opens", async () => {
    const { state } = await boot();
    const before = JSON.parse(JSON.stringify(opfsFiles.get(REGISTRY_FILE)));

    await Promise.all([registry!.closeAll(), registry!.closeAll()]);

    expect(state.opened[0].isClosed()).toBe(true);
    expect(state.disposals).toBe(1);
    expect(registry!.list()).toEqual([]);
    expect(opfsFiles.get(REGISTRY_FILE)).toEqual(before);
    await expect(registry!.create("after-close")).rejects.toThrow("closing");
  });

  it("delete() closes the runtime, destroys the project directory, and removes the registry entry", async () => {
    const { state } = await boot();
    const projectDir = path.join(root, "projects", "alpha");
    fs.writeFileSync(path.join(projectDir, "secret.md"), "bye");

    const result = await registry!.delete("p-alpha");

    expect(result).toEqual({});
    expect(state.opened[0].isClosed()).toBe(true);
    expect(state.disposals).toBe(1);
    expect(registry!.list()).toEqual([]);
    expect(fs.existsSync(projectDir)).toBe(false);
    expect(opfsFiles.get(REGISTRY_FILE)).toEqual({ projects: [] });
  });

  it("delete() records pendingDeletes and returns cleanupDeferred when OPFS destroy fails, then drains it on next load()", async () => {
    const { state } = await boot();
    const projectDir = path.join(root, "projects", "alpha");
    const record = registry!.get("p-alpha")!;
    vi.spyOn(record.fsPort, "destroy").mockRejectedValueOnce(
      new DOMException("File is locked", "NoModificationAllowedError"),
    );

    const result = await registry!.delete("p-alpha");

    expect(result).toEqual({ cleanupDeferred: true });
    expect(state.opened[0].isClosed()).toBe(true);
    expect(registry!.list()).toEqual([]);
    expect(fs.existsSync(projectDir)).toBe(true);
    expect(opfsFiles.get(REGISTRY_FILE)).toEqual({
      projects: [],
      pendingDeletes: ["alpha"],
    });

    await registry!.create("beta");
    expect(opfsFiles.get(REGISTRY_FILE)).toEqual({
      projects: [expect.objectContaining({ name: "beta" })],
      pendingDeletes: ["alpha"],
    });

    const { group } = createProbe();
    const nextHarness = createRegistry(host, { groups: [group] });
    await nextHarness.registry.load();

    expect(fs.existsSync(projectDir)).toBe(false);
    expect(opfsFiles.get(REGISTRY_FILE)).toEqual({
      projects: [expect.objectContaining({ name: "beta" })],
    });
    expect(nextHarness.registry.listInfo().map((p) => p.name)).toEqual(["beta"]);
    await nextHarness.registry.closeAll();
  });

  it("delete() throws when both OPFS destroy and registry persistence fail", async () => {
    await boot();
    const record = registry!.get("p-alpha")!;
    vi.spyOn(record.fsPort, "destroy").mockRejectedValueOnce(new Error("handle locked"));
    opfsWriteError.reason = new Error("quota exceeded");

    await expect(registry!.delete("p-alpha")).rejects.toThrow("handle locked");
    expect(opfsFiles.get(REGISTRY_FILE)).toEqual({
      projects: [expect.objectContaining({ dirName: "alpha" })],
    });
  });

  it("delete() removes a project that failed warmup and deletes its directory on disk", async () => {
    ({ root, host } = await setup({ openFsPort, opfsFiles }));
    rootPortRef.current = new NodeFsPort(root);
    const metaDir = writeProject(root, "broken", "p-broken");
    fs.writeFileSync(path.join(metaDir, "project.yaml"), "id: [unclosed");
    opfsFiles.set(REGISTRY_FILE, { projects: [registryEntry("broken", "p-broken")] });
    const { group } = createProbe();
    const harness = createRegistry(host, { groups: [group] });
    registry = harness.registry;
    await registry.load();
    expect(registry.list()).toEqual([]);

    const result = await registry.delete("p-broken");

    expect(result).toEqual({});
    expect(fs.existsSync(path.join(root, "projects", "broken"))).toBe(false);
    expect(opfsFiles.get(REGISTRY_FILE)).toEqual({ projects: [] });
  });

  it("delete() prevents concurrent create(sameName) from resurrecting the deleted project", async () => {
    await boot();
    const record = registry!.get("p-alpha")!;
    let releaseDestroy!: () => void;
    const destroyGate = new Promise<void>((resolve) => {
      releaseDestroy = resolve;
    });
    const origDestroy = record.fsPort.destroy.bind(record.fsPort);
    vi.spyOn(record.fsPort, "destroy").mockImplementation(async () => {
      await destroyGate;
      await origDestroy();
    });

    const deletePromise = registry!.delete("p-alpha");
    const createPromise = registry!.create("alpha");
    releaseDestroy();

    await deletePromise;
    const createdId = await createPromise;

    expect(createdId).not.toBe("p-alpha");
    expect(registry!.list()).toEqual([createdId]);
    expect(opfsFiles.get(REGISTRY_FILE)).toEqual({
      projects: [expect.objectContaining({ id: createdId, name: "alpha" })],
    });
  });

  it("delete() after an in-flight remove() still deletes the OPFS directory", async () => {
    await boot();
    const projectDir = path.join(root, "projects", "alpha");
    const record = registry!.get("p-alpha")!;
    let releaseDispose!: () => void;
    const disposeGate = new Promise<void>((resolve) => {
      releaseDispose = resolve;
    });
    const origDispose = record.handle.fiber.dispose.bind(record.handle.fiber);
    vi.spyOn(record.handle.fiber, "dispose").mockImplementation(async () => {
      await disposeGate;
      await origDispose();
    });

    const removePromise = registry!.remove("p-alpha");
    const deletePromise = registry!.delete("p-alpha");
    releaseDispose();

    await removePromise;
    await expect(deletePromise).resolves.toEqual({});
    expect(fs.existsSync(projectDir)).toBe(false);
    expect(opfsFiles.get(REGISTRY_FILE)).toEqual({ projects: [] });
  });

  it("delete() invoked after remove() persisted registry removal but before closeProject completes still deletes the OPFS directory", async () => {
    await boot();
    const projectDir = path.join(root, "projects", "alpha");
    const record = registry!.get("p-alpha")!;
    let markDisposeEntered!: () => void;
    const disposeEntered = new Promise<void>((resolve) => {
      markDisposeEntered = resolve;
    });
    let releaseDispose!: () => void;
    const disposeGate = new Promise<void>((resolve) => {
      releaseDispose = resolve;
    });
    const origDispose = record.handle.fiber.dispose.bind(record.handle.fiber);
    vi.spyOn(record.handle.fiber, "dispose").mockImplementation(async () => {
      markDisposeEntered();
      await disposeGate;
      await origDispose();
    });

    const removePromise = registry!.remove("p-alpha");
    await disposeEntered;
    expect(opfsFiles.get(REGISTRY_FILE)).toEqual({ projects: [] });

    const deletePromise = registry!.delete("p-alpha");
    releaseDispose();

    await removePromise;
    await expect(deletePromise).resolves.toEqual({});
    expect(fs.existsSync(projectDir)).toBe(false);
  });

  it("delete() does not destroy a newly created space that claimed the same dirName after remove()", async () => {
    await boot();
    const projectDir = path.join(root, "projects", "alpha");
    const record = registry!.get("p-alpha")!;
    let releaseDispose!: () => void;
    const disposeGate = new Promise<void>((resolve) => {
      releaseDispose = resolve;
    });
    const origDispose = record.handle.fiber.dispose.bind(record.handle.fiber);
    vi.spyOn(record.handle.fiber, "dispose").mockImplementation(async () => {
      await disposeGate;
      await origDispose();
    });

    const removePromise = registry!.remove("p-alpha");
    const createPromise = registry!.create("alpha");
    const deletePromise = registry!.delete("p-alpha");
    releaseDispose();

    await removePromise;
    const recreatedId = await createPromise;
    await expect(deletePromise).resolves.toEqual({});

    expect(registry!.get(recreatedId)).toBeDefined();
    expect(fs.existsSync(projectDir)).toBe(true);
  });

  it("load() ignores invalid dirNames and unsafe pendingDeletes entries without escaping projects/", async () => {
    ({ root, host } = await setup({ openFsPort, opfsFiles }));
    rootPortRef.current = new NodeFsPort(root);
    writeProject(root, "healthy", "p-healthy");
    fs.writeFileSync(path.join(root, "sentinel.txt"), "keep");
    opfsFiles.set(REGISTRY_FILE, {
      projects: [
        registryEntry("healthy", "p-healthy"),
        registryEntry("..", "p-evil-parent"),
        registryEntry(".", "p-evil-dot"),
      ],
      pendingDeletes: ["..", ".", "nested/path", "healthy"],
    });
    const { group } = createProbe();
    const harness = createRegistry(host, { groups: [group] });
    registry = harness.registry;

    await registry.load();

    expect(registry.list()).toEqual(["p-healthy"]);
    expect(fs.existsSync(path.join(root, "projects", "healthy"))).toBe(true);
    expect(fs.existsSync(path.join(root, "sentinel.txt"))).toBe(true);
  });

  it("delete() rejects when the registry is closing", async () => {
    await boot();
    await registry!.closeAll();

    await expect(registry!.delete("p-alpha")).rejects.toThrow("closing");
  });
});
