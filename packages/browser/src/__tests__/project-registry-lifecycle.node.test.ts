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
    close(): void {}
  },
  LazyMemoryStore: class {
    readonly ready = Promise.resolve();
    close(): void {}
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

const stillLoadingDirs = (warn: ReturnType<typeof vi.fn>): string[] =>
  warn.mock.calls
    .filter(([, message]) => message === STILL_LOADING)
    .map(([obj]) => (obj as { dirName: string }).dirName)
    .sort();

const never = new Promise<void>(() => {});

describe("BrowserProjectRegistry store barrier", () => {
  let host: AgentHost;
  let root: string;
  let registry: BrowserProjectRegistry | undefined;

  const boot = async (options: { projects?: string[]; storeLoadTimeoutMs?: number; warmupBudgetMs?: number } = {}) => {
    ({ root, host } = await setup({ openFsPort, opfsFiles }));
    const names = options.projects ?? ["alpha", "beta"];
    const file = { projects: names.map((name) => registryEntry(name, `p-${name}`)) };
    for (const name of names) writeProject(root, name, `p-${name}`);
    opfsFiles.set(REGISTRY_FILE, file);
    const seeded = createRegistry(host, { groups: [createProbe().group] });
    await seeded.registry.load();
    for (const projectId of seeded.registry.list()) {
      await seeded.registry.get(projectId)!.handle.agents.create("barrier-agent", AGENT_PROFILE);
    }
    await seeded.registry.removeAll();
    opfsFiles.set(REGISTRY_FILE, file);
    const { state, group } = createProbe();
    const harness = createRegistry(host, {
      groups: [group],
      storeLoadTimeoutMs: options.storeLoadTimeoutMs ?? 50,
      warmupBudgetMs: options.warmupBudgetMs,
    });
    registry = harness.registry;
    return { state, warn: harness.warn };
  };

  const waitForTimeout = (projectId: string): Promise<number> => {
    const started = performance.now();
    return expect(registry!.storesReady(projectId)).rejects.toThrow(/still loading/).then(() => performance.now() - started);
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
    expect(stillLoadingDirs(warn)).toEqual(["alpha"]);
    await expect(registry!.storesReady("unknown")).resolves.toBeUndefined();
    await expect(registry!.storesReady("p-beta")).resolves.toBeUndefined();
    await expect(registry!.storesReady("p-alpha")).rejects.toThrow(/still loading/);

    release();

    await expect(registry!.storesReady("p-alpha")).resolves.toBeUndefined();
  });

  it("fails later calls at once once a wait has timed out, until the stores finish", async () => {
    let release!: () => void;
    const hanging = new Promise<void>((resolve) => {
      release = resolve;
    });
    sessionStoreReady.next = (storeKey) => (storeKey.includes("/alpha/") ? hanging : Promise.resolve());
    await boot({ storeLoadTimeoutMs: 400, warmupBudgetMs: 0 });
    await registry!.load();

    const firstWait = await waitForTimeout("p-alpha");
    const laterWait = await waitForTimeout("p-alpha");

    expect(firstWait).toBeGreaterThanOrEqual(350);
    expect(laterWait).toBeLessThan(200);

    release();

    await expect(registry!.storesReady("p-alpha")).resolves.toBeUndefined();
  });

  it("spends at most the warmup budget on stuck stores, however many projects have them", async () => {
    const { warn } = await boot({ projects: ["alpha", "beta", "gamma"], storeLoadTimeoutMs: 10_000, warmupBudgetMs: 100 });
    sessionStoreReady.next = () => never;

    const started = performance.now();
    await registry!.load();
    const elapsed = performance.now() - started;

    expect(registry!.list().sort()).toEqual(["p-alpha", "p-beta", "p-gamma"]);
    expect(stillLoadingDirs(warn)).toEqual(["alpha", "beta", "gamma"]);
    expect(elapsed).toBeLessThan(1000);
  });

  it("does not hand a recreated project the stuck loads of the project it replaces", async () => {
    sessionStoreReady.next = (storeKey) => (storeKey.includes("/alpha/") ? never : Promise.resolve());
    const { warn } = await boot({ projects: ["alpha"] });
    await registry!.load();
    expect(stillLoadingDirs(warn)).toEqual(["alpha"]);

    await registry!.remove("p-alpha");
    sessionStoreReady.next = () => Promise.resolve();
    const recreated = await registry!.create("alpha");

    expect(recreated).toBe("p-alpha");
    expect(stillLoadingDirs(warn)).toEqual(["alpha"]);
    await expect(registry!.storesReady(recreated)).resolves.toBeUndefined();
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
