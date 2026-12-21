import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Context, FIBER_STATE_CODE, symbols, type Component, type Context as Ctx, type Fiber } from "../../cordis.js";
import { StoreClosedError } from "../../errors.js";
import { createAgentHost, type AgentHost } from "../../host/create-agent-host.js";
import { PROJECT_SERVICES, openProject, type OpenProjectHandle } from "../../host/open-project.js";
import { TOOL_PLUGINS } from "../../plugins/group-tools.js";
import { SERVICE_PLUGINS } from "../../plugins/group-services.js";
import { memoryPlugin } from "../../plugins/memory/index.js";
import { memoryService } from "../plugins/memory/memory-helpers.js";
import { createStoragePlugin, PLATFORM_SERVICES, resolveProjectStorage } from "../../host/platform-storage.js";
import { AccessService } from "../../services/access/access-service.js";
import { AgentsService } from "../../services/agents/agents-service.js";
import { ProjectService } from "../../services/project/project-service.js";
import { SessionsService } from "../../services/sessions/sessions-service.js";
import type { ProjectStorageOptions } from "../../store/storage-port.js";
import type { MemoryStorePort } from "../../store/memory-port.js";
import type { SessionStorePort } from "../../store/session-port.js";
import {
  cleanupDir,
  closeProject,
  createTempProject,
  makeStorage,
  openTempProject,
  pathExists,
  readFile,
  writeFile,
  type OpenedProject,
} from "../helpers.js";

const raw = (service: object): unknown => Reflect.get(service, symbols.original);
const registeredNames = (ctx: Context): string[] =>
  [...ctx.registry.values()].map((runtime) => runtime.name ?? "");
const APP_ONLY = ["agent-host", "ModelsService"];
const isClosed = (store: SessionStorePort | MemoryStorePort): Promise<boolean> => {
  const probe = "count" in store ? store.count() : store.listSessions();
  return probe.then(
    () => false,
    (err) => err instanceof StoreClosedError,
  );
};

interface TrackedStorage {
  storage: ProjectStorageOptions;
  opened: Array<SessionStorePort | MemoryStorePort>;
}

function createTrackingStorage(root: string): TrackedStorage {
  const base = resolveProjectStorage(makeStorage(root));
  const opened: Array<SessionStorePort | MemoryStorePort> = [];
  return {
    opened,
    storage: {
      ...base,
      sessionStoreFactory: (ctx) => {
        const store = base.sessionStoreFactory(ctx);
        opened.push(store);
        return store;
      },
      memoryStoreFactory: (ctx) => {
        const store = base.memoryStoreFactory(ctx);
        opened.push(store);
        return store;
      },
    },
  };
}

describe("openProject — assembly", () => {
  let opened: OpenedProject | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (opened) await closeProject(opened);
    opened = undefined;
  });

  const reopen = async (source: OpenedProject): Promise<OpenProjectHandle> =>
    openProject(source.host.ctx, { projectRoot: source.root, storage: makeStorage(source.root) });

  it("lists the services a project scope isolates", () => {
    expect([...PROJECT_SERVICES]).toEqual([
      ...PLATFORM_SERVICES,
      "project",
      "access",
      "agents",
      "sessions",
      "mcp",
      "triggers",
      "data",
      "memory",
    ]);
  });

  it("opens an existing project and hands back its service handles", async () => {
    opened = await openTempProject({ existing: true, projectName: "Ignored" });
    const { handle, host } = opened;

    expect([
      typeof handle.access,
      typeof handle.agents,
      typeof handle.project,
      typeof handle.sessions,
      typeof handle.deleteAgent,
      typeof handle.ctx.fiber,
    ]).toEqual(["object", "object", "object", "object", "function", "object"]);
    expect(handle.fiber.name).toBe("project");
    expect(handle.fiber.state).toBe(FIBER_STATE_CODE.ACTIVE);
    expect(Object.getPrototypeOf(handle.fiber)).toBe(handle.ctx.fiber);
    expect(handle.project).toBeInstanceOf(ProjectService);
    expect(handle.access).toBeInstanceOf(AccessService);
    expect(handle.agents).toBeInstanceOf(AgentsService);
    expect(handle.sessions).toBeInstanceOf(SessionsService);
    expect(handle.project.isNewProject).toBe(false);
    expect(handle.project.projectId).toBe("existing-1");
    expect(handle.project.config.get().name).toBe("Existing");

    const seen: Record<string, unknown> = {};
    const reader = handle.ctx.use({
      name: "service-reader",
      inject: ["project", "access", "agents", "sessions"],
      apply(ctx: Ctx) {
        seen.project = ctx.project;
        seen.access = ctx.access;
        seen.agents = ctx.agents;
        seen.sessions = ctx.sessions;
      },
    });
    await reader;
    expect(raw(seen.project as object)).toBe(raw(handle.project));
    expect(raw(seen.access as object)).toBe(raw(handle.access));
    expect(raw(seen.agents as object)).toBe(raw(handle.agents));
    expect(raw(seen.sessions as object)).toBe(raw(handle.sessions));
    await reader.dispose();

    expect(() => handle.ctx.project).toThrow(/without inject/);
    expect(() => handle.ctx.sessions).toThrow(/without inject/);
    expect(() => handle.ctx.session).toThrow(/without inject/);
    expect(() => host.ctx.project).toThrow(/without inject/);
  });

  it("creates a new project with presets initialized and agents present", async () => {
    opened = await openTempProject({ projectName: "Fresh" });
    const { handle, root } = opened;

    expect(handle.project.isNewProject).toBe(true);
    expect(pathExists(root, ".spherse/project.yaml")).toBe(true);
    expect(pathExists(root, ".spherse/agents")).toBe(true);
    expect(pathExists(root, "AGENTS.md")).toBe(true);
    expect(pathExists(root, "CHANGELOG.md")).toBe(false);
    expect(pathExists(root, ".spherse/skills")).toBe(true);
    expect(handle.project.config.get().name).toBe("Fresh");
    expect(handle.agents.list().length).toBeGreaterThan(0);

    const before = handle.agents.list().map((agent) => agent.id);
    await handle.fiber.dispose();
    const reopened = await reopen(opened);
    try {
      expect(reopened.project.isNewProject).toBe(false);
      expect(reopened.agents.list().map((agent) => agent.id)).toEqual(before);
    } finally {
      await reopened.fiber.dispose();
    }
  });

  it("activates the platform, the core services and then the plugins in array order", async () => {
    const root = await createTempProject();
    const host = await createAgentHost();
    const order: string[] = [];
    const activations: string[] = [];
    host.ctx.on("internal/status", (fiber, previous) => {
      if (previous !== FIBER_STATE_CODE.ACTIVE && fiber.state === FIBER_STATE_CODE.ACTIVE) {
        activations.push(fiber.name);
      }
    });
    const handle = await openProject(host.ctx, {
      projectRoot: root,
      storage: makeStorage(root),
      plugins: [
        { name: "plugin-a", inject: ["project", "access", "agents"], apply: () => void order.push("plugin-a") },
        { name: "plugin-b", inject: ["project", "access", "agents"], apply: () => void order.push("plugin-b") },
      ],
    });
    opened = { root, host, handle };

    expect(order).toEqual(["plugin-a", "plugin-b"]);
    expect(activations).toEqual([
      "platform-storage",
      "ProjectService",
      "AccessService",
      "AgentsService",
      "SessionsService",
      "plugin-a",
      "plugin-b",
      "project",
    ]);
    expect(handle.fiber.getEffects().length).toBeGreaterThan(0);
  });

  it("passes the builtin plugin list to a plugin function and starts what it returns", async () => {
    const builtins: unknown[][] = [];
    opened = await openTempProject({
      existing: true,
      plugins: (builtin) => {
        builtins.push([...builtin]);
        return [{ name: "extra", apply: () => void 0 }];
      },
    });

    expect(builtins).toEqual([[...TOOL_PLUGINS, ...SERVICE_PLUGINS]]);
    expect(registeredNames(opened.host.ctx)).toContain("extra");
  });

  it("accepts a runConfig without affecting the assembly", async () => {
    opened = await openTempProject({
      existing: true,
      runConfig: { defaultModel: "openai/gpt-5", sampling: { temperature: 0.2 }, thinkingLevel: "high" },
    });

    expect(opened.handle.fiber.state).toBe(FIBER_STATE_CODE.ACTIVE);
  });

  it("isolates services per project inside one app", async () => {
    opened = await openTempProject({ existing: true });
    const otherRoot = await createTempProject();
    const other = await openProject(opened.host.ctx, { projectRoot: otherRoot, storage: makeStorage(otherRoot) });
    try {
      expect(raw(other.project)).not.toBe(raw(opened.handle.project));
      expect(raw(other.agents)).not.toBe(raw(opened.handle.agents));
      expect(other.project.rootPath).toBe(otherRoot);
      expect(opened.handle.project.rootPath).toBe(opened.root);

      await other.fiber.dispose();

      expect(opened.handle.fiber.state).toBe(FIBER_STATE_CODE.ACTIVE);
      expect(opened.handle.project.projectId).toBe("existing-1");
    } finally {
      await other.fiber.dispose();
      await cleanupDir(otherRoot);
    }
  });

  it("disposes the project with everything attached to it and frees the isolate scope", async () => {
    opened = await openTempProject({ existing: true });
    const { handle, host } = opened;
    const cleaned: string[] = [];
    const tenant: Fiber = handle.ctx.use({
      name: "tenant",
      inject: ["project"],
      apply(ctx: Ctx) {
        ctx.effect(() => () => cleaned.push("tenant cleaned"));
      },
    });
    await tenant;

    await handle.fiber.dispose();

    expect(cleaned).toEqual(["tenant cleaned"]);
    expect(handle.fiber.state).toBe(FIBER_STATE_CODE.DISPOSED);
    expect(registeredNames(host.ctx)).toEqual(APP_ONLY);
    expect(() => handle.ctx.use({ name: "late", apply() {} })).toThrow(/inactive context/);

    const again = await reopen(opened);
    try {
      expect(again.project.projectId).toBe("existing-1");
    } finally {
      await again.fiber.dispose();
    }
  });

  it("closes the agents' stores before the project service and the platform storage are released", async () => {
    opened = await openTempProject();
    const { handle } = opened;
    const agent = handle.agents.list()[0];
    const sessionStore = handle.agents.get(agent.id)!.sessions;
    const memoryStore = await memoryService(handle).store(agent.id);
    expect(await isClosed(sessionStore)).toBe(false);
    expect(await isClosed(memoryStore)).toBe(false);
    const order: string[] = [];
    vi.spyOn(sessionStore, "close").mockImplementation(async () => {
      order.push("session store closed");
    });
    vi.spyOn(memoryStore, "close").mockImplementation(async () => {
      order.push("memory store closed");
    });
    opened.host.ctx.on("internal/status", (fiber) => {
      if (fiber.state === FIBER_STATE_CODE.DISPOSED) order.push(`${fiber.name} disposed`);
    });

    await handle.fiber.dispose();

    expect(order).toEqual(
      expect.arrayContaining([
        "session store closed",
        "memory store closed",
        "MemoryService disposed",
        "SessionsService disposed",
        "AgentsService disposed",
        "ProjectService disposed",
        "platform-storage disposed",
      ]),
    );
    expect(order.indexOf("SessionsService disposed")).toBeLessThan(order.indexOf("AgentsService disposed"));
    expect(order.indexOf("session store closed")).toBeLessThan(order.indexOf("AgentsService disposed"));
    expect(order.indexOf("memory store closed")).toBeLessThan(order.indexOf("MemoryService disposed"));
    expect(order.indexOf("MemoryService disposed")).toBeLessThan(order.indexOf("AgentsService disposed"));
    expect(order.indexOf("AgentsService disposed")).toBeLessThan(order.indexOf("ProjectService disposed"));
    expect(order.indexOf("ProjectService disposed")).toBeLessThan(order.indexOf("platform-storage disposed"));
    expect(() => handle.project.config).toThrow("Project is not open");
    expect(handle.agents.list()).toEqual([]);
  });
});

describe("openProject — failure safety", () => {
  let projectRoot: string;
  let host: AgentHost;

  beforeEach(async () => {
    projectRoot = await createTempProject();
    host = await createAgentHost();
  });

  afterEach(async () => {
    await host.dispose();
    await cleanupDir(projectRoot);
  });

  it("initializes a brand-new project", async () => {
    const handle = await openProject(host.ctx, { projectRoot, projectName: "FactoryTest", storage: makeStorage(projectRoot) });
    await handle.fiber.dispose();
    expect(pathExists(projectRoot, ".spherse/project.yaml")).toBe(true);
    expect(pathExists(projectRoot, ".spherse/agents")).toBe(true);
    expect(pathExists(projectRoot, "AGENTS.md")).toBe(true);
    expect(pathExists(projectRoot, "CHANGELOG.md")).toBe(false);
  });

  it("rejects on corrupt project.yaml and leaves existing files untouched", async () => {
    await writeFile(projectRoot, ".spherse/project.yaml", "id: [unclosed");
    await writeFile(projectRoot, "AGENTS.md", "# user index");
    await writeFile(projectRoot, "CHANGELOG.md", "- history");

    await expect(
      openProject(host.ctx, { projectRoot, projectName: "FactoryTest", storage: makeStorage(projectRoot) }),
    ).rejects.toThrow(/not valid YAML/);

    expect(await readFile(projectRoot, ".spherse/project.yaml")).toBe("id: [unclosed");
    expect(await readFile(projectRoot, "AGENTS.md")).toBe("# user index");
    expect(await readFile(projectRoot, "CHANGELOG.md")).toBe("- history");
    expect(registeredNames(host.ctx)).toEqual(APP_ONLY);
  });

  it("rejects on empty project.yaml and does not rewrite it", async () => {
    await writeFile(projectRoot, ".spherse/project.yaml", "");

    await expect(
      openProject(host.ctx, { projectRoot, projectName: "FactoryTest", storage: makeStorage(projectRoot) }),
    ).rejects.toThrow(/empty or invalid/);

    expect(await readFile(projectRoot, ".spherse/project.yaml")).toBe("");
    expect(pathExists(projectRoot, "AGENTS.md")).toBe(false);
  });

  it("preserves existing AGENTS.md and CHANGELOG.md when initializing a new project", async () => {
    await writeFile(projectRoot, "AGENTS.md", "# existing repo guide");
    await writeFile(projectRoot, "CHANGELOG.md", "# my changelog\n");

    const handle = await openProject(host.ctx, { projectRoot, projectName: "FactoryTest", storage: makeStorage(projectRoot) });
    await handle.fiber.dispose();

    expect(await readFile(projectRoot, "AGENTS.md")).toBe("# existing repo guide");
    expect(await readFile(projectRoot, "CHANGELOG.md")).toBe("# my changelog\n");
  });

  it("rejects with the original error when a plugin fails and closes what was already opened", async () => {
    const tracked = createTrackingStorage(projectRoot);
    const cleaned: string[] = [];
    const plugins: Component[] = [
      memoryPlugin,
      {
        name: "store-opener",
        inject: ["agents", "memory"],
        async apply(ctx: Ctx) {
          for (const agent of ctx.agents.list()) {
            void ctx.agents.get(agent.id)!.sessions;
            await ctx.memory.store(agent.id);
          }
          ctx.effect(() => () => cleaned.push("opener cleaned"));
        },
      },
      {
        name: "failing-plugin",
        apply() {
          throw new Error("plugin boom");
        },
      },
    ];

    await expect(openProject(host.ctx, { projectRoot, storage: tracked.storage, plugins })).rejects.toThrow("plugin boom");

    expect(tracked.opened.length).toBeGreaterThan(0);
    expect((await Promise.all(tracked.opened.map((store) => isClosed(store)))).every(Boolean)).toBe(true);
    expect(cleaned).toEqual(["opener cleaned"]);
    expect(registeredNames(host.ctx)).toEqual(APP_ONLY);

    const again = await openProject(host.ctx, { projectRoot, storage: makeStorage(projectRoot) });
    try {
      expect(again.project.config.get().name).toBe(path.basename(projectRoot));
    } finally {
      await again.fiber.dispose();
    }
  });

  it("rejects with an error naming the component and the service a PENDING child waits for", async () => {
    const tracked = createTrackingStorage(projectRoot);
    const plugins: Component[] = [
      {
        name: "store-opener",
        inject: ["agents"],
        apply(ctx: Ctx) {
          for (const agent of ctx.agents.list()) void ctx.agents.get(agent.id)!.sessions;
        },
      },
      { name: "needs-missing", inject: ["nope"], apply() {} },
      { name: "never-started", apply() {} },
    ];

    await expect(openProject(host.ctx, { projectRoot, storage: tracked.storage, plugins })).rejects.toThrow(
      /component "needs-missing" is not ACTIVE after await \(state=PENDING\); it is waiting for injected services: nope/,
    );

    expect(tracked.opened.length).toBeGreaterThan(0);
    expect((await Promise.all(tracked.opened.map((store) => isClosed(store)))).every(Boolean)).toBe(true);
    expect(registeredNames(host.ctx)).toEqual(APP_ONLY);
    expect(pathExists(projectRoot, ".spherse/project.yaml")).toBe(true);
  });

  it("reports a core service that waits for an app-level dependency", async () => {
    const app = new Context();

    await expect(openProject(app, { projectRoot, storage: makeStorage(projectRoot) })).rejects.toThrow(
      /component "ProjectService" is not ACTIVE after await \(state=PENDING\); it is waiting for injected services: models$/,
    );

    expect(registeredNames(app)).toEqual([]);
  });

  it("names only the injected services that are actually unavailable, not the ones already resolved", async () => {
    const plugins: Component[] = [
      { name: "needs-missing", inject: ["project", "access", "agents", "nope", "also-missing"], apply() {} },
      { name: "never-started", apply() {} },
    ];

    await expect(openProject(host.ctx, { projectRoot, storage: makeStorage(projectRoot), plugins })).rejects.toThrow(
      /component "needs-missing" is not ACTIVE after await \(state=PENDING\); it is waiting for injected services: nope, also-missing$/,
    );

    expect(registeredNames(host.ctx)).toEqual(APP_ONLY);
  });

  it("mounts storage via createStoragePlugin passed to openProject", async () => {
    const plugin = createStoragePlugin(makeStorage(projectRoot));
    const handle = await openProject(host.ctx, {
      projectRoot,
      storage: plugin,
    });
    try {
      expect(handle.ctx.get("fs")).toBe(plugin.storage.fsPort);
      expect(handle.project.fsPort).toBe(plugin.storage.fsPort);
      await handle.project.writeFile("plugin-check.md", "via-plugin");
      expect(await handle.project.fsPort.readFile("plugin-check.md")).toBe("via-plugin");
    } finally {
      await handle.fiber.dispose();
    }
    expect(registeredNames(host.ctx)).toEqual(APP_ONLY);
  });
});
