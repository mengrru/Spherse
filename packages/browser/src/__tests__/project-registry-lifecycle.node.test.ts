import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentHost } from "@spherse/core";

const { openFsPort, opfsFiles, opfsWriteError } = vi.hoisted(() => ({
  openFsPort: vi.fn(),
  opfsFiles: new Map<string, unknown>(),
  opfsWriteError: { reason: undefined as unknown },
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
    await expect(registry!.ensureOpen("p-alpha")).rejects.toThrow("closing");
  });
});
