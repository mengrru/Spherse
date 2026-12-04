import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentHost } from "@spherse/core";

const { openFsPort, opfsFiles, opfsWriteError, sessionStoreReady } = vi.hoisted(() => ({
  openFsPort: vi.fn(),
  opfsFiles: new Map<string, unknown>(),
  opfsWriteError: { reason: undefined as unknown },
  sessionStoreReady: { next: (_storeKey: string): Promise<void> => Promise.resolve() },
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

vi.mock("../worker/lazy-stores.js", () => ({
  LazySessionStore: class {
    readonly ready: Promise<void>;
    constructor(storeKey: string) {
      this.ready = sessionStoreReady.next(storeKey);
    }
  },
  LazyMemoryStore: class {
    readonly ready = Promise.resolve();
  },
}));

import { storageScope } from "../worker/opfs-json.js";
import type { BrowserProjectRegistry } from "../worker/registry.js";
import {
  AGENT_PROFILE,
  STILL_LOADING,
  WARMUP_FAILED,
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
});

describe("BrowserProjectRegistry store barrier", () => {
  let host: AgentHost;
  let root: string;
  let registry: BrowserProjectRegistry | undefined;

  const boot = async (): Promise<{ state: ProbeState; warn: ReturnType<typeof vi.fn> }> => {
    ({ root, host } = await setup({ openFsPort, opfsFiles }));
    writeProject(root, "alpha", "p-alpha");
    writeProject(root, "beta", "p-beta");
    const file = { projects: [registryEntry("alpha", "p-alpha"), registryEntry("beta", "p-beta")] };
    opfsFiles.set(REGISTRY_FILE, file);
    const seeded = createRegistry(host, { groups: [createProbe().group] });
    await seeded.registry.load();
    for (const projectId of seeded.registry.list()) {
      await seeded.registry.get(projectId)!.handle.agents.create("barrier-agent", AGENT_PROFILE);
    }
    await seeded.registry.removeAll();
    opfsFiles.set(REGISTRY_FILE, file);
    const { state, group } = createProbe();
    const harness = createRegistry(host, { groups: [group], storeLoadTimeoutMs: 50 });
    registry = harness.registry;
    return { state, warn: harness.warn };
  };

  afterEach(async () => {
    sessionStoreReady.next = () => Promise.resolve();
    await registry?.removeAll();
    registry = undefined;
    await host.dispose();
    removeRoot(root);
  });

  it("keeps the project open when its stores do not finish loading, and only that project's calls time out", async () => {
    let release!: () => void;
    const hanging = new Promise<void>((resolve) => {
      release = resolve;
    });
    sessionStoreReady.next = (storeKey) => (storeKey.includes("/alpha/") ? hanging : Promise.resolve());
    const { state, warn } = await boot();

    await registry!.load();

    expect(registry!.list()).toEqual(["p-alpha", "p-beta"]);
    expect(state.opened.map((item) => item.isClosed())).toEqual([false, false]);
    expect(warn.mock.calls.filter(([, message]) => message === STILL_LOADING).map(([obj]) => obj.dirName)).toEqual(["alpha"]);
    await expect(registry!.storesReady("unknown")).resolves.toBeUndefined();
    await expect(registry!.storesReady("p-beta")).resolves.toBeUndefined();
    await expect(registry!.storesReady("p-alpha")).rejects.toThrow("project stores are still loading after 50ms");

    release();

    await expect(registry!.storesReady("p-alpha")).resolves.toBeUndefined();
  });

  it("still fails the open when a store load rejects", async () => {
    sessionStoreReady.next = (storeKey) =>
      storeKey.includes("/alpha/") ? Promise.reject(new Error("idb boom")) : Promise.resolve();
    const { state, warn } = await boot();

    await registry!.load();

    expect(registry!.list()).toEqual(["p-beta"]);
    expect(state.opened.map((item) => [item.projectId, item.isClosed()])).toEqual([
      ["p-alpha", true],
      ["p-beta", false],
    ]);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ dirName: "alpha", err: expect.objectContaining({ message: "idb boom" }) }),
      WARMUP_FAILED,
    );
  });
});
