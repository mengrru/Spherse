import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Context, Logger, OpenProjectHandle } from "@spherse/core";
import { createRunConfigFanout, type RunConfigFanout } from "@spherse/rpc/model-settings";
import type { AnyRpcChannel, AnyRpcGroup, ProjectChatHub, RpcRegistry } from "@spherse/rpc/registry";

vi.mock("@spherse/core/node", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spherse/core/node")>();
  return {
    ...actual,
    createProject: vi.fn(),
  };
});

vi.mock("@spherse/rpc/registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spherse/rpc/registry")>();
  return {
    ...actual,
    attachProjectRpc: vi.fn(),
  };
});

import { createProject } from "@spherse/core/node";
import { attachProjectRpc } from "@spherse/rpc/registry";
import { ProjectRegistry, type ProjectRegistryOptions } from "../registry.js";

const createProjectMock = vi.mocked(createProject);
const attachProjectRpcMock = vi.mocked(attachProjectRpc);

type FakeHandle = OpenProjectHandle & {
  project: { regenerateProjectId: ReturnType<typeof vi.fn> };
  sessions: {
    setDefaultModel: ReturnType<typeof vi.fn>;
    setSampling: ReturnType<typeof vi.fn>;
    setThinkingLevel: ReturnType<typeof vi.fn>;
  };
  fiber: { dispose: ReturnType<typeof vi.fn> };
};

function createLogger() {
  const log = {
    level: "silent",
    child: vi.fn(() => log),
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
    fatal: vi.fn(),
  };
  return log as unknown as Logger & typeof log;
}

function createHandle(projectId = "p1", root = "/proj/p1", name = path.basename(root)): FakeHandle {
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>();
  return {
    ctx: {
      on: vi.fn((event: string, listener: (...args: unknown[]) => unknown) => {
        const list = listeners.get(event) ?? [];
        list.push(listener);
        listeners.set(event, list);
        return () => {
          const next = (listeners.get(event) ?? []).filter((fn) => fn !== listener);
          listeners.set(event, next);
        };
      }),
      emitTest: async (event: string, ...args: unknown[]) => {
        for (const fn of listeners.get(event) ?? []) {
          await fn(...args);
        }
      },
    },
    project: {
      projectId,
      rootPath: root,
      getName: vi.fn(() => name),
      regenerateProjectId: vi.fn(),
    },
    sessions: { setDefaultModel: vi.fn(), setSampling: vi.fn(), setThinkingLevel: vi.fn() },
    fiber: { dispose: vi.fn(async () => {}) },
  } as unknown as FakeHandle;
}

interface RegistryHarnessOptions {
  fanout?: RunConfigFanout;
  chatHub?: ProjectChatHub;
  groups?: ProjectRegistryOptions["groups"];
  channels?: ProjectRegistryOptions["channels"];
  config?: ProjectRegistryOptions["config"];
}

function createRegistry(options: RegistryHarnessOptions = {}) {
  const logger = createLogger();
  const chatHub: ProjectChatHub = options.chatHub ?? { startDetachedRun: vi.fn(), closeRuntime: vi.fn() };
  let registry: ProjectRegistry;
  const fanout =
    options.fanout ??
    createRunConfigFanout({
      listProjects: () => registry.records().map((record) => record.handle),
    });
  registry = new ProjectRegistry(logger, {
    host: {} as Context,
    chatHub,
    fanout,
    groups: options.groups ?? [],
    channels: options.channels,
    config: options.config,
  });
  return { registry, chatHub, fanout, logger };
}

beforeEach(() => {
  createProjectMock.mockReset();
  attachProjectRpcMock.mockReset();
  attachProjectRpcMock.mockResolvedValue({ methods: new Map(), channels: new Map() });
});

describe("ProjectRegistry records", () => {
  it("stores a frozen record that carries the handle and the attached rpc tables", async () => {
    const handle = createHandle();
    createProjectMock.mockResolvedValue(handle);
    const rpc: RpcRegistry = { methods: new Map(), channels: new Map() };
    attachProjectRpcMock.mockResolvedValue(rpc);
    const groups: ReadonlyArray<AnyRpcGroup> = [];
    const channels: ReadonlyArray<AnyRpcChannel> = [];
    const { registry, chatHub } = createRegistry({ groups, channels });

    const record = await registry.register("/proj/p1");

    expect(record).toBe(registry.get("p1"));
    expect(Object.isFrozen(record)).toBe(true);
    expect(record).toEqual({ projectId: "p1", handle, rpc });
    expect(attachProjectRpcMock).toHaveBeenCalledWith(handle, { chatHub, groups, channels });
    expect(registry.list()).toEqual(["p1"]);
    expect(registry.records()).toEqual([record]);
  });

  it("forwards the project-level config next to the groups and channels", async () => {
    const handle = createHandle();
    createProjectMock.mockResolvedValue(handle);
    const config = { tag: "project-level" };
    const { registry, chatHub } = createRegistry({ config });

    await registry.register("/proj/p1");

    expect(attachProjectRpcMock).toHaveBeenCalledWith(handle, { chatHub, groups: [], channels: undefined, config });
  });

  it("disposes the project fiber and stays unregistered when attaching the rpc groups fails", async () => {
    const handle = createHandle();
    createProjectMock.mockResolvedValue(handle);
    attachProjectRpcMock.mockRejectedValueOnce(new Error("required group is PENDING"));

    const { registry } = createRegistry();

    await expect(registry.register("/proj/p1")).rejects.toThrow("required group is PENDING");
    expect(handle.fiber.dispose).toHaveBeenCalledTimes(1);
    expect(registry.get("p1")).toBeUndefined();
  });
});

describe("ProjectRegistry sampling", () => {
  it("passes the fanout sampling to createProject on register", async () => {
    createProjectMock.mockResolvedValue(createHandle());
    const { registry, fanout } = createRegistry();
    fanout.onRunConfigChange({ defaultModel: "m", sampling: { temperature: 0.6, topP: 0.9 } });

    await registry.register("/proj/p1");

    expect(createProjectMock).toHaveBeenCalledTimes(1);
    expect(createProjectMock).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        projectRoot: path.resolve("/proj/p1"),
        runConfig: expect.objectContaining({
          sampling: { temperature: 0.6, topP: 0.9 },
          defaultModel: "m",
        }),
      }),
    );
  });

  it("propagates a sampling change to the existing project's session runtime", async () => {
    const handle = createHandle();
    createProjectMock.mockResolvedValue(handle);
    const { registry, fanout } = createRegistry();

    await registry.register("/proj/p1");
    fanout.onRunConfigChange({ defaultModel: "", sampling: { temperature: 0.8 } });

    expect(handle.sessions.setSampling).toHaveBeenCalledWith({ temperature: 0.8 });
  });

  it("propagates undefined sampling (reset)", async () => {
    const handle = createHandle();
    createProjectMock.mockResolvedValue(handle);
    const { registry, fanout } = createRegistry();
    fanout.onRunConfigChange({ defaultModel: "", sampling: { temperature: 0.5 } });

    await registry.register("/proj/p1");
    fanout.onRunConfigChange({ defaultModel: "" });

    expect(handle.sessions.setSampling).toHaveBeenLastCalledWith(undefined);
  });

  it("applies sampling to projects registered after the change", async () => {
    createProjectMock.mockResolvedValue(createHandle());
    const { registry, fanout } = createRegistry();
    fanout.onRunConfigChange({ defaultModel: "", sampling: { temperature: 0.9, topP: 0.1 } });

    await registry.register("/proj/p1");

    expect(createProjectMock).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        projectRoot: expect.any(String),
        runConfig: expect.objectContaining({ sampling: { temperature: 0.9, topP: 0.1 } }),
      }),
    );
  });
});

describe("ProjectRegistry thinkingLevel", () => {
  it("passes the fanout thinkingLevel to createProject on register", async () => {
    createProjectMock.mockResolvedValue(createHandle());
    const { registry, fanout } = createRegistry();
    fanout.onRunConfigChange({ defaultModel: "m", thinkingLevel: "high" });

    await registry.register("/proj/p1");

    expect(createProjectMock).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        projectRoot: expect.any(String),
        runConfig: expect.objectContaining({
          thinkingLevel: "high",
          defaultModel: "m",
        }),
      }),
    );
  });

  it("propagates a thinkingLevel change to the existing project's session runtime", async () => {
    const handle = createHandle();
    createProjectMock.mockResolvedValue(handle);
    const { registry, fanout } = createRegistry();

    await registry.register("/proj/p1");
    fanout.onRunConfigChange({ defaultModel: "", thinkingLevel: "low" });

    expect(handle.sessions.setThinkingLevel).toHaveBeenCalledWith("low");
  });

  it("propagates undefined thinkingLevel (reset)", async () => {
    const handle = createHandle();
    createProjectMock.mockResolvedValue(handle);
    const { registry, fanout } = createRegistry();
    fanout.onRunConfigChange({ defaultModel: "", thinkingLevel: "high" });

    await registry.register("/proj/p1");
    fanout.onRunConfigChange({ defaultModel: "" });

    expect(handle.sessions.setThinkingLevel).toHaveBeenLastCalledWith(undefined);
  });

  it("applies thinkingLevel to projects registered after the change", async () => {
    createProjectMock.mockResolvedValue(createHandle());
    const { registry, fanout } = createRegistry();
    fanout.onRunConfigChange({ defaultModel: "", thinkingLevel: "off" });

    await registry.register("/proj/p1");

    expect(createProjectMock).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        projectRoot: expect.any(String),
        runConfig: expect.objectContaining({ thinkingLevel: "off" }),
      }),
    );
  });
});

describe("ProjectRegistry defaultModel (fanout)", () => {
  it("takes the default model from the fanout", async () => {
    createProjectMock.mockResolvedValue(createHandle());
    const { registry, fanout } = createRegistry();
    fanout.onRunConfigChange({ defaultModel: "gemini-x" });

    await registry.register("/proj/p1");

    expect(createProjectMock).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        projectRoot: expect.any(String),
        runConfig: expect.objectContaining({ defaultModel: "gemini-x" }),
      }),
    );
  });

  it("omits the run config entirely before any settings were applied", async () => {
    createProjectMock.mockResolvedValue(createHandle());

    await createRegistry().registry.register("/proj/p1");

    expect(createProjectMock).toHaveBeenCalledWith(expect.any(Object), { projectRoot: path.resolve("/proj/p1"), runConfig: {} });
  });
});

describe("ProjectRegistry lastOpened", () => {
  it("stores lastOpened provided at registration time", async () => {
    createProjectMock.mockResolvedValue(createHandle("p1", "/proj/p1"));
    const { registry } = createRegistry();

    await registry.register("/proj/p1", { lastOpened: "2026-01-01T00:00:00.000Z" });

    expect(registry.getInfo("p1")?.lastOpened).toBe("2026-01-01T00:00:00.000Z");
  });

  it("listInfo sorts by lastOpened descending", async () => {
    createProjectMock.mockResolvedValueOnce(createHandle("old", "/proj/old"));
    createProjectMock.mockResolvedValueOnce(createHandle("new", "/proj/new"));
    createProjectMock.mockResolvedValueOnce(createHandle("mid", "/proj/mid"));
    const { registry } = createRegistry();

    await registry.register("/proj/old", { lastOpened: "2026-01-01T00:00:00.000Z" });
    await registry.register("/proj/new", { lastOpened: "2026-03-01T00:00:00.000Z" });
    await registry.register("/proj/mid", { lastOpened: "2026-02-01T00:00:00.000Z" });

    const ids = registry.listInfo().map((i) => i.id);
    expect(ids).toEqual(["new", "mid", "old"]);
  });

  it("projects without lastOpened sort last", async () => {
    createProjectMock.mockResolvedValueOnce(createHandle("with-ts", "/proj/with-ts"));
    createProjectMock.mockResolvedValueOnce(createHandle("no-ts", "/proj/no-ts"));
    const { registry } = createRegistry();

    await registry.register("/proj/with-ts", { lastOpened: "2026-01-01T00:00:00.000Z" });
    await registry.register("/proj/no-ts");

    const ids = registry.listInfo().map((i) => i.id);
    expect(ids).toEqual(["with-ts", "no-ts"]);
  });

  it("setLastOpened updates the timestamp and re-sorts", async () => {
    createProjectMock.mockResolvedValueOnce(createHandle("a", "/proj/a"));
    createProjectMock.mockResolvedValueOnce(createHandle("b", "/proj/b"));
    const { registry } = createRegistry();

    await registry.register("/proj/a", { lastOpened: "2026-03-01T00:00:00.000Z" });
    await registry.register("/proj/b", { lastOpened: "2026-01-01T00:00:00.000Z" });

    expect(registry.listInfo().map((i) => i.id)).toEqual(["a", "b"]);

    registry.setLastOpened("b", "2026-04-01T00:00:00.000Z");

    expect(registry.getInfo("b")?.lastOpened).toBe("2026-04-01T00:00:00.000Z");
    expect(registry.listInfo().map((i) => i.id)).toEqual(["b", "a"]);
  });

  it("setLastOpened is a no-op for unknown projectId", async () => {
    const { registry } = createRegistry();
    registry.setLastOpened("nonexistent", "2026-01-01T00:00:00.000Z");
    expect(registry.listInfo()).toEqual([]);
  });

  it("register updates lastOpened for an already-registered project", async () => {
    createProjectMock.mockResolvedValue(createHandle("p1", "/proj/p1"));
    const { registry } = createRegistry();

    await registry.register("/proj/p1", { lastOpened: "2026-01-01T00:00:00.000Z" });
    await registry.register("/proj/p1", { lastOpened: "2026-06-01T00:00:00.000Z" });

    expect(registry.getInfo("p1")?.lastOpened).toBe("2026-06-01T00:00:00.000Z");
    expect(createProjectMock).toHaveBeenCalledTimes(1);
  });

  it("remove cleans up lastOpened data", async () => {
    createProjectMock.mockResolvedValue(createHandle("p1", "/proj/p1"));
    const { registry } = createRegistry();

    await registry.register("/proj/p1", { lastOpened: "2026-01-01T00:00:00.000Z" });
    await registry.remove("p1");

    expect(registry.getInfo("p1")).toBeUndefined();
    expect(registry.listInfo()).toEqual([]);
  });

  it("regenerates the project id when another project already holds it", async () => {
    createProjectMock.mockResolvedValueOnce(createHandle("dup", "/proj/first"));
    createProjectMock.mockResolvedValueOnce(createHandle("dup", "/proj/second"));
    const { registry, logger } = createRegistry();

    await registry.register("/proj/first");
    const second = await registry.register("/proj/second");

    expect(second.handle.project.regenerateProjectId).toHaveBeenCalledWith(expect.stringMatching(/^[A-Za-z0-9_-]{8}$/));
    expect(registry.list().length).toBe(2);
    expect(registry.get(second.projectId)).toBe(second);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

describe("ProjectRegistry removal lifecycle", () => {
  it("closes the hub runtime before disposing the project fiber", async () => {
    const order: string[] = [];
    const handle = createHandle("p1", "/proj/p1");
    handle.fiber.dispose.mockImplementation(async () => {
      order.push("dispose");
    });
    createProjectMock.mockResolvedValue(handle);
    const chatHub = {
      startDetachedRun: vi.fn(),
      closeRuntime: vi.fn(() => {
        order.push("closeRuntime");
      }),
    };
    const { registry } = createRegistry({ chatHub });

    await registry.register("/proj/p1");
    await registry.remove("p1");

    expect(order).toEqual(["closeRuntime", "dispose"]);
    expect(chatHub.closeRuntime).toHaveBeenCalledWith(handle.sessions);
    expect(registry.get("p1")).toBeUndefined();
  });

  it("closes the hub runtime after the project is gone from the registry", async () => {
    const handle = createHandle("p1", "/proj/p1");
    createProjectMock.mockResolvedValue(handle);
    let visibleDuringClose: boolean | undefined;
    const { registry } = createRegistry({
      chatHub: {
        startDetachedRun: vi.fn(),
        closeRuntime: vi.fn(() => {
          visibleDuringClose = registry.has("p1");
        }),
      },
    });

    await registry.register("/proj/p1");
    await registry.remove("p1");

    expect(visibleDuringClose).toBe(false);
  });

  it("keeps removal going when the hub close throws", async () => {
    const handle = createHandle("p1", "/proj/p1");
    createProjectMock.mockResolvedValue(handle);
    const failure = new Error("hub boom");
    const { registry, logger } = createRegistry({
      chatHub: {
        startDetachedRun: vi.fn(),
        closeRuntime: vi.fn(() => {
          throw failure;
        }),
      },
    });

    await registry.register("/proj/p1");
    await expect(registry.remove("p1")).resolves.toBeUndefined();

    expect(handle.fiber.dispose).toHaveBeenCalledTimes(1);
    expect(registry.get("p1")).toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith({ err: failure }, "chat hub closeRuntime failed");
  });

  it("waits for an in-flight removal before registering the same root again", async () => {
    let resolveDispose: (() => void) | undefined;
    const first = createHandle("p1", "/proj/p1");
    first.fiber.dispose.mockImplementation(
      () => new Promise<void>((resolve) => { resolveDispose = resolve; }),
    );
    const second = createHandle("p2", "/proj/p1");
    createProjectMock.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const { registry } = createRegistry();

    await registry.register("/proj/p1");
    const removal = registry.remove("p1");
    const registering = registry.register("/proj/p1");
    await Promise.resolve();

    expect(createProjectMock).toHaveBeenCalledTimes(1);

    resolveDispose!();
    await removal;
    const record = await registering;

    expect(record.projectId).toBe("p2");
    expect(createProjectMock).toHaveBeenCalledTimes(2);
  });

  it("leaves the project unregistered when the fiber disposal fails and clears the barrier", async () => {
    const handle = createHandle("p1", "/proj/p1");
    handle.fiber.dispose.mockRejectedValue(new Error("shutdown boom"));
    createProjectMock.mockResolvedValue(handle);
    const { registry } = createRegistry();

    await registry.register("/proj/p1");
    await expect(registry.remove("p1")).rejects.toThrow("shutdown boom");
    expect(registry.get("p1")).toBeUndefined();

    const fresh = createHandle("p3", "/proj/p1");
    createProjectMock.mockResolvedValue(fresh);
    const record = await registry.register("/proj/p1");
    expect(record.projectId).toBe("p3");
  });

  it("a concurrent register proceeds after a failed removal", async () => {
    const handle = createHandle("p1", "/proj/p1");
    handle.fiber.dispose.mockRejectedValue(new Error("shutdown boom"));
    createProjectMock.mockResolvedValue(handle);
    const { registry } = createRegistry();
    await registry.register("/proj/p1");

    const removal = registry.remove("p1");
    const fresh = createHandle("p3", "/proj/p1");
    createProjectMock.mockResolvedValue(fresh);
    const registering = registry.register("/proj/p1");

    await expect(removal).rejects.toThrow("shutdown boom");
    const record = await registering;
    expect(record.projectId).toBe("p3");
  });

  it("listInfo and getInfo return project.getName() and trigger onProjectUpdated when project/updated fires", async () => {
    let currentName = "Custom Space";
    const handle = createHandle("p1", "/proj/folder-name", currentName);
    (handle.project as unknown as { getName: ReturnType<typeof vi.fn> }).getName.mockImplementation(
      () => currentName,
    );
    createProjectMock.mockResolvedValue(handle);

    const onProjectUpdated = vi.fn();
    const logger = createLogger();
    const chatHub: ProjectChatHub = { startDetachedRun: vi.fn(), closeRuntime: vi.fn() };
    let registry: ProjectRegistry;
    const fanout = createRunConfigFanout({
      listProjects: () => registry.records().map((record) => record.handle),
    });
    registry = new ProjectRegistry(logger, {
      host: {} as Context,
      chatHub,
      fanout,
      groups: [],
      onProjectUpdated,
    });

    await registry.register("/proj/folder-name");
    expect(registry.getInfo("p1")?.name).toBe("Custom Space");
    expect(registry.listInfo()[0]?.name).toBe("Custom Space");

    currentName = "Renamed Space";
    await (handle.ctx as unknown as { emitTest: (e: string, p: unknown) => Promise<void> }).emitTest(
      "project/updated",
      { projectId: "p1", name: "Renamed Space" },
    );
    expect(onProjectUpdated).toHaveBeenCalledWith(
      expect.objectContaining({ id: "p1", name: "Renamed Space", rootPath: path.resolve("/proj/folder-name") }),
    );

    await registry.remove("p1");
    onProjectUpdated.mockClear();
    await (handle.ctx as unknown as { emitTest: (e: string, p: unknown) => Promise<void> }).emitTest(
      "project/updated",
      { projectId: "p1", name: "After Remove" },
    );
    expect(onProjectUpdated).not.toHaveBeenCalled();
  });
});
