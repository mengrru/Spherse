import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore, type ProjectState } from "./app-store";
import type { HostBridge } from "../lib/host-bridge";

function createMockHostBridge(overrides: Partial<HostBridge> = {}): HostBridge {
  return {
    surface: "desktop",
    getServerBaseUrl: vi.fn().mockResolvedValue("http://localhost:5173"),
    getSettings: vi.fn().mockResolvedValue(null),
    saveSettings: vi.fn().mockResolvedValue({ success: true }),
    openExternal: vi.fn(),
    project: {
      selectDirectory: vi.fn(),
      selectSkillZip: vi.fn(),
      openProject: vi.fn(),
      restoreProjects: vi.fn(),
      addOpenProject: vi.fn(),
      closeProject: vi.fn(),
      openProjectFolder: vi.fn(),
      openFileExternal: vi.fn(),
      setLastActiveProject: vi.fn(),
      getLastActiveProject: vi.fn(),
    },
    ...overrides,
  } as HostBridge;
}

const LAST_ROUTE_KEY = "spherse:last-route:project-a";

function projectState(overrides: Partial<ProjectState> = {}): ProjectState {
  return {
    id: "project-a",
    path: "/tmp/project-a",
    name: "project-a",
    lastOpened: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const storage = new Map<string, string>();

function setupStoreTest(initializing = false): void {
  vi.resetAllMocks();
  useAppStore.setState({
    connection: { baseUrl: "http://localhost:5173", accessToken: null },
    projects: new Map(),
    activeProjectId: null,
    initializing,
  });
}

describe("useAppStore lastRoute", () => {
  beforeEach(() => {
    setupStoreTest(true);
    storage.clear();
    vi.stubGlobal("localStorage", {
      clear: () => storage.clear(),
      getItem: (key: string) => storage.get(key) ?? null,
      removeItem: (key: string) => storage.delete(key),
      setItem: (key: string, value: string) => storage.set(key, value),
    });
  });

  it("caches each restored project's last route", async () => {
    const bridge = createMockHostBridge({
      project: {
        restoreProjects: vi.fn().mockResolvedValue([
          {
            id: "project-a",
            path: "/tmp/project-a",
            name: "project-a",
            lastOpened: "2026-01-01T00:00:00.000Z",
          },
        ]),
        setLastActiveProject: vi.fn(),
        getLastActiveProject: vi.fn().mockResolvedValue("project-a"),
      },
    });
    localStorage.setItem(LAST_ROUTE_KEY, "/chat/session-1");

    const activeProjectId = await useAppStore.getState().restoreProjects(bridge);

    expect(activeProjectId).toBe("project-a");
    expect(useAppStore.getState().projects.get("project-a")?.lastRoute).toBe(
      "/chat/session-1",
    );
  });

  it("persists and updates a project's last route", async () => {
    useAppStore.setState({
      projects: new Map([["project-a", projectState()]]),
      activeProjectId: "project-a",
      initializing: false,
    });

    await useAppStore
      .getState()
      .setProjectLastRoute("project-a", "/content?path=foo.md");

    expect(localStorage.getItem(LAST_ROUTE_KEY)).toBe("/content?path=foo.md");
    expect(useAppStore.getState().projects.get("project-a")?.lastRoute).toBe(
      "/content?path=foo.md",
    );
  });

  it("suppresses duplicate same-route updates", async () => {
    useAppStore.setState({
      projects: new Map([["project-a", projectState()]]),
      activeProjectId: "project-a",
      initializing: false,
    });
    const setItemSpy = vi.spyOn(localStorage, "setItem");

    await useAppStore
      .getState()
      .setProjectLastRoute("project-a", "/content?path=foo.md");
    await useAppStore
      .getState()
      .setProjectLastRoute("project-a", "/content?path=foo.md");

    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().projects.get("project-a")?.lastRoute).toBe(
      "/content?path=foo.md",
    );
  });
});

describe("useAppStore refreshConnection", () => {
  beforeEach(() => {
    setupStoreTest(false);
  });

  it("updates app-wide connection when bridge returns a new token", async () => {
    const bridge = createMockHostBridge({
      getServerAccessToken: vi.fn().mockResolvedValue("new-token-xyz"),
    });
    useAppStore.setState({
      projects: new Map([["project-a", projectState()]]),
      activeProjectId: "project-a",
      initializing: false,
    });

    await useAppStore.getState().refreshConnection(bridge);

    expect(bridge.getServerAccessToken).toHaveBeenCalled();
    expect(useAppStore.getState().connection).toEqual({
      baseUrl: "http://localhost:5173",
      accessToken: "new-token-xyz",
    });
  });

  it("preserves projects map (no per-project rebuild)", async () => {
    const bridge = createMockHostBridge({
      getServerAccessToken: vi.fn().mockResolvedValue("tok"),
    });
    const before = new Map([["project-a", projectState()]]);
    useAppStore.setState({
      projects: before,
      activeProjectId: "project-a",
      initializing: false,
    });

    await useAppStore.getState().refreshConnection(bridge);

    expect(useAppStore.getState().projects).toBe(before);
  });

  it("keeps the same connection object reference when baseUrl and accessToken are unchanged", async () => {
    const bridge = createMockHostBridge({
      getServerAccessToken: vi.fn().mockResolvedValue("same-tok"),
    });
    const initialConn = { baseUrl: "http://localhost:5173", accessToken: "same-tok" };
    useAppStore.setState({ connection: initialConn });

    await useAppStore.getState().refreshConnection(bridge);

    expect(useAppStore.getState().connection).toBe(initialConn);
  });
});

describe("useAppStore openProjectAtPath", () => {
  beforeEach(() => {
    setupStoreTest(false);
  });

  it("registers the project and returns its id", async () => {
    const addOpenProject = vi.fn();
    const setLastActiveProject = vi.fn();
    const bridge = createMockHostBridge({
      project: {
        restoreProjects: vi.fn(),
        setLastActiveProject,
        getLastActiveProject: vi.fn(),
      },
      desktopProject: {
        selectDirectory: vi.fn(),
        selectSkillZip: vi.fn(),
        openProject: vi.fn().mockResolvedValue({ projectId: "market-1" }),
        addOpenProject,
        closeProject: vi.fn(),
        openProjectFolder: vi.fn(),
        openFileExternal: vi.fn(),
        downloadFile: vi.fn(),
      },
    });
    const projectId = await useAppStore.getState().openProjectAtPath(bridge, "/tmp/market-world");

    expect(projectId).toBe("market-1");
    expect(bridge.desktopProject?.openProject).toHaveBeenCalledWith("/tmp/market-world");
    expect(useAppStore.getState().projects.get("market-1")).toMatchObject({
      id: "market-1",
      path: "/tmp/market-world",
      name: "market-world",
    });
    expect(useAppStore.getState().activeProjectId).toBe("market-1");
    expect(addOpenProject).toHaveBeenCalledWith("market-1", "/tmp/market-world", "market-world");
    expect(setLastActiveProject).toHaveBeenCalledWith("market-1");
  });

  it("switches to the existing project when the path is already open (defensive branch)", async () => {
    useAppStore.setState({
      projects: new Map([["project-a", projectState()]]),
      activeProjectId: null,
      initializing: false,
    });
    const openProject = vi.fn();
    const setLastActiveProject = vi.fn();
    const bridge = createMockHostBridge({
      project: {
        restoreProjects: vi.fn(),
        setLastActiveProject,
        getLastActiveProject: vi.fn(),
      },
      desktopProject: {
        selectDirectory: vi.fn(),
        selectSkillZip: vi.fn(),
        openProject,
        addOpenProject: vi.fn(),
        closeProject: vi.fn(),
        openProjectFolder: vi.fn(),
        openFileExternal: vi.fn(),
        downloadFile: vi.fn(),
      },
    });

    const projectId = await useAppStore.getState().openProjectAtPath(bridge, "/tmp/project-a");

    expect(projectId).toBe("project-a");
    expect(openProject).not.toHaveBeenCalled();
    expect(useAppStore.getState().activeProjectId).toBe("project-a");
    expect(setLastActiveProject).toHaveBeenCalledWith("project-a");
  });

  it("returns null and writes nothing when the host declines opening", async () => {
    const addOpenProject = vi.fn();
    const bridge = createMockHostBridge({
      project: {
        restoreProjects: vi.fn(),
        setLastActiveProject: vi.fn(),
        getLastActiveProject: vi.fn(),
      },
      desktopProject: {
        selectDirectory: vi.fn(),
        selectSkillZip: vi.fn(),
        openProject: vi.fn().mockResolvedValue(null),
        addOpenProject,
        closeProject: vi.fn(),
        openProjectFolder: vi.fn(),
        openFileExternal: vi.fn(),
        downloadFile: vi.fn(),
      },
    });

    const projectId = await useAppStore.getState().openProjectAtPath(bridge, "/tmp/declined");

    expect(projectId).toBeNull();
    expect(useAppStore.getState().projects.size).toBe(0);
    expect(addOpenProject).not.toHaveBeenCalled();
  });
});

describe("useAppStore closeProject", () => {
  beforeEach(() => {
    setupStoreTest(false);
  });

  it("still removes the project when persisting the next active id fails", async () => {
    useAppStore.setState({
      projects: new Map<string, ProjectState>([
        ["project-a", projectState()],
        ["project-b", projectState({ id: "project-b", path: "/tmp/project-b", name: "project-b" })],
      ]),
      activeProjectId: "project-a",
    });
    const bridge = createMockHostBridge();
    (bridge.project?.setLastActiveProject as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("persist failed"),
    );

    const nextActiveId = await useAppStore.getState().closeProject(bridge, "project-a");

    expect(nextActiveId).toBe("project-b");
    expect(useAppStore.getState().projects.has("project-a")).toBe(false);
    expect(useAppStore.getState().activeProjectId).toBe("project-b");
  });
});

describe("useAppStore refreshProjects", () => {
  beforeEach(() => {
    setupStoreTest(false);
    storage.clear();
    vi.stubGlobal("localStorage", {
      clear: () => storage.clear(),
      getItem: (key: string) => storage.get(key) ?? null,
      removeItem: (key: string) => storage.delete(key),
      setItem: (key: string, value: string) => storage.set(key, value),
    });
  });

  function bridgeWithProjects(restored: Array<{ id: string; path: string; name: string; lastOpened?: string }>) {
    return createMockHostBridge({
      project: {
        restoreProjects: vi.fn().mockResolvedValue(restored),
        setLastActiveProject: vi.fn(),
        getLastActiveProject: vi.fn(),
      },
    });
  }

  it("merges new/updated/removed projects without flipping initializing", async () => {
    useAppStore.setState({
      projects: new Map([
        ["project-a", projectState({ lastRoute: "/chat/s1" })],
        ["project-gone", projectState({ id: "project-gone", name: "gone" })],
      ]),
      activeProjectId: "project-a",
      initializing: false,
    });

    const bridge = bridgeWithProjects([
      { id: "project-a", path: "/tmp/project-a", name: "project-a", lastOpened: "2026-02-02T00:00:00.000Z" },
      { id: "project-b", path: "/tmp/project-b", name: "project-b", lastOpened: "2026-02-02T00:00:00.000Z" },
    ]);

    await useAppStore.getState().refreshProjects(bridge);

    const state = useAppStore.getState();
    expect(state.initializing).toBe(false);
    expect([...state.projects.keys()].sort()).toEqual(["project-a", "project-b"]);
    expect(state.projects.get("project-a")?.lastRoute).toBe("/chat/s1");
    expect(state.projects.get("project-a")?.lastOpened).toBe("2026-02-02T00:00:00.000Z");
    expect(state.projects.get("project-b")?.name).toBe("project-b");
    expect(state.activeProjectId).toBe("project-a");
  });

  it("falls back to another project when the active project disappeared", async () => {
    useAppStore.setState({
      projects: new Map([["project-gone", projectState({ id: "project-gone", name: "gone" })]]),
      activeProjectId: "project-gone",
    });

    const bridge = bridgeWithProjects([
      { id: "project-b", path: "/tmp/project-b", name: "project-b" },
    ]);

    await useAppStore.getState().refreshProjects(bridge);

    expect(useAppStore.getState().activeProjectId).toBe("project-b");
  });

  it("persists the fallback project when the active project disappeared", async () => {
    useAppStore.setState({
      projects: new Map([["project-gone", projectState({ id: "project-gone", name: "gone" })]]),
      activeProjectId: "project-gone",
    });

    const setLastActiveProject = vi.fn();
    const bridge = createMockHostBridge({
      project: {
        restoreProjects: vi.fn().mockResolvedValue([
          { id: "project-b", path: "/tmp/project-b", name: "project-b" },
        ]),
        setLastActiveProject,
        getLastActiveProject: vi.fn(),
      },
    });

    await useAppStore.getState().refreshProjects(bridge);

    expect(setLastActiveProject).toHaveBeenCalledWith("project-b");
  });

  it("keeps a project registered locally while the fetch was in flight", async () => {
    useAppStore.setState({
      projects: new Map([["project-a", projectState()]]),
      activeProjectId: "project-a",
    });

    let resolveRestore: (value: Array<{ id: string; path: string; name: string }>) => void;
    const restoreProjects = vi.fn().mockImplementation(
      () => new Promise<Array<{ id: string; path: string; name: string }>>((resolve) => {
        resolveRestore = resolve;
      }),
    );
    const bridge = createMockHostBridge({
      project: {
        restoreProjects,
        setLastActiveProject: vi.fn(),
        getLastActiveProject: vi.fn(),
      },
    });

    const pending = useAppStore.getState().refreshProjects(bridge);
    // Wait until the in-flight fetch actually started (after connection
    // resolution), then simulate a concurrent local open.
    await vi.waitFor(() => {
      if (!resolveRestore) throw new Error("restoreProjects not called yet");
    });
    // User opens a new project while the snapshot request is in flight.
    useAppStore.setState((state) => ({
      projects: new Map(state.projects).set("project-new", projectState({
        id: "project-new",
        name: "project-new",
        lastOpened: new Date().toISOString(),
      })),
      activeProjectId: "project-new",
    }));
    resolveRestore!([{ id: "project-a", path: "/tmp/project-a", name: "project-a" }]);
    await pending;

    const state = useAppStore.getState();
    expect(state.projects.get("project-new")).toBeDefined();
    expect(state.activeProjectId).toBe("project-new");
  });

  it("keeps state untouched and rethrows when the fetch fails", async () => {
    useAppStore.setState({
      projects: new Map([["project-a", projectState()]]),
      activeProjectId: "project-a",
    });

    const bridge = createMockHostBridge({
      project: {
        restoreProjects: vi.fn().mockRejectedValue(new Error("network down")),
        setLastActiveProject: vi.fn(),
        getLastActiveProject: vi.fn(),
      },
    });

    await expect(useAppStore.getState().refreshProjects(bridge)).rejects.toThrow("network down");
    expect(useAppStore.getState().projects.get("project-a")).toBeDefined();
    expect(useAppStore.getState().activeProjectId).toBe("project-a");
  });

  it("no-ops (keeping state) when there is no connection baseUrl", async () => {
    const bridge = createMockHostBridge({
      getServerBaseUrl: vi.fn().mockResolvedValue(""),
      project: {
        restoreProjects: vi.fn(),
        setLastActiveProject: vi.fn(),
        getLastActiveProject: vi.fn(),
      },
    });
    await useAppStore.getState().refreshProjects(bridge);
    expect(bridge.project?.restoreProjects).not.toHaveBeenCalled();
  });
});

describe("useAppStore restoreProjects initialGate", () => {
  function createRestoringBridge(
    restoreImpl?: () => Promise<Array<{ id: string; path: string; name: string; lastOpened: string }>>,
  ): HostBridge {
    return createMockHostBridge({
      project: {
        restoreProjects: vi.fn().mockImplementation(
          restoreImpl ??
            (async () => [
              {
                id: "project-a",
                path: "/tmp/project-a",
                name: "project-a",
                lastOpened: "2026-01-01T00:00:00.000Z",
              },
            ]),
        ),
        setLastActiveProject: vi.fn(),
        getLastActiveProject: vi.fn().mockResolvedValue("project-a"),
      },
    });
  }

  function deferred(): { promise: Promise<void>; resolve: () => void } {
    let resolve!: () => void;
    const promise = new Promise<void>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

  beforeEach(() => {
    setupStoreTest(false);
  });

  it("holds initializing true during a default restore and clears it after", async () => {
    const gate = deferred();
    const bridge = createRestoringBridge(async () => {
      await gate.promise;
      return [{ id: "project-a", path: "/tmp/project-a", name: "project-a", lastOpened: "2026-01-01T00:00:00.000Z" }];
    });
    const pending = useAppStore.getState().restoreProjects(bridge);
    expect(useAppStore.getState().initializing).toBe(true);
    gate.resolve();
    await pending;
    expect(useAppStore.getState().initializing).toBe(false);
  });

  it("resets initializing to false even when restore throws (default gate)", async () => {
    const bridge = createRestoringBridge(async () => {
      throw new Error("network down");
    });
    await expect(useAppStore.getState().restoreProjects(bridge)).rejects.toThrow("network down");
    expect(useAppStore.getState().initializing).toBe(false);
  });

  it("never touches initializing when initialGate is false", async () => {
    const gate = deferred();
    const bridge = createRestoringBridge(async () => {
      await gate.promise;
      return [{ id: "project-a", path: "/tmp/project-a", name: "project-a", lastOpened: "2026-01-01T00:00:00.000Z" }];
    });
    const pending = useAppStore.getState().restoreProjects(bridge, { initialGate: false });
    expect(useAppStore.getState().initializing).toBe(false);
    gate.resolve();
    const nextActiveId = await pending;
    expect(nextActiveId).toBe("project-a");
    expect(useAppStore.getState().initializing).toBe(false);
    expect(useAppStore.getState().projects.get("project-a")).toBeDefined();
    expect(useAppStore.getState().activeProjectId).toBe("project-a");
  });

  it("awaits onBeforeReady with resolved connection and restore result before clearing initializing", async () => {
    const gate = deferred();
    const events: string[] = [];
    const bridge = createRestoringBridge();
    const pending = useAppStore.getState().restoreProjects(bridge, {
      onBeforeReady: async (conn, result) => {
        events.push(
          `before-ready:${conn.baseUrl}:${result.activeProjectId}:${result.projects.size}:${useAppStore.getState().initializing}`,
        );
        await gate.promise;
        events.push("before-ready-done");
      },
    });
    await vi.waitFor(() => {
      expect(events).toEqual(["before-ready:http://localhost:5173:project-a:1:true"]);
    });
    expect(useAppStore.getState().initializing).toBe(true);
    gate.resolve();
    await pending;
    expect(useAppStore.getState().initializing).toBe(false);
    expect(events).toEqual([
      "before-ready:http://localhost:5173:project-a:1:true",
      "before-ready-done",
    ]);
  });

  it("awaits onBeforeReady when baseUrl is empty before clearing initializing", async () => {
    const gate = deferred();
    const events: string[] = [];
    const bridge = createMockHostBridge({
      getServerBaseUrl: vi.fn().mockResolvedValue(""),
    });
    const pending = useAppStore.getState().restoreProjects(bridge, {
      onBeforeReady: async (conn, result) => {
        events.push(`empty:${conn.baseUrl}:${result.activeProjectId}:${result.projects.size}:${useAppStore.getState().initializing}`);
        await gate.promise;
        events.push("empty-done");
      },
    });
    await vi.waitFor(() => {
      expect(events).toEqual(["empty::null:0:true"]);
    });
    expect(useAppStore.getState().initializing).toBe(true);
    gate.resolve();
    const active = await pending;
    expect(active).toBeNull();
    expect(useAppStore.getState().initializing).toBe(false);
    expect(events).toEqual(["empty::null:0:true", "empty-done"]);
  });

  it("awaits onBeforeError before clearing initializing on non-recovery initialGate failure", async () => {
    const gate = deferred();
    const events: string[] = [];
    const bridge = createRestoringBridge(async () => {
      throw new Error("unreachable");
    });
    const pending = useAppStore.getState().restoreProjects(bridge, {
      initialGate: true,
      recordRestoreError: false,
      onBeforeError: async (err) => {
        events.push(`before-error:${(err as Error).message}:${useAppStore.getState().initializing}`);
        await gate.promise;
        events.push("before-error-done");
      },
    });
    await vi.waitFor(() => {
      expect(events).toEqual(["before-error:unreachable:true"]);
    });
    expect(useAppStore.getState().initializing).toBe(true);
    gate.resolve();
    await expect(pending).rejects.toThrow("unreachable");
    expect(useAppStore.getState().initializing).toBe(false);
    expect(events).toEqual(["before-error:unreachable:true", "before-error-done"]);
  });

  it("prevents a superseded restoreProjects call from clearing initializing while a newer call is in flight", async () => {
    const firstGate = deferred();
    const secondGate = deferred();
    const firstBeforeReady = vi.fn(async () => {});
    const secondBeforeReady = vi.fn(async () => {});
    const firstBridge = createRestoringBridge(async () => {
      await firstGate.promise;
      return [{ id: "project-old", path: "/tmp/old", name: "old", lastOpened: "2026-01-01T00:00:00.000Z" }];
    });
    const secondBridge = createRestoringBridge(async () => {
      await secondGate.promise;
      return [{ id: "project-new", path: "/tmp/new", name: "new", lastOpened: "2026-01-02T00:00:00.000Z" }];
    });

    const first = useAppStore.getState().restoreProjects(firstBridge, {
      onBeforeReady: firstBeforeReady,
    });
    const second = useAppStore.getState().restoreProjects(secondBridge, {
      onBeforeReady: secondBeforeReady,
    });

    firstGate.resolve();
    expect(await first).toBeNull();
    expect(useAppStore.getState().initializing).toBe(true);
    expect(firstBeforeReady).not.toHaveBeenCalled();

    secondGate.resolve();
    expect(await second).toBe("project-new");
    expect(useAppStore.getState().initializing).toBe(false);
    expect(useAppStore.getState().activeProjectId).toBe("project-new");
    expect(secondBeforeReady).toHaveBeenCalledTimes(1);
  });

  it("releases initializing when an initialGate: true restore is superseded by an initialGate: false restore", async () => {
    const firstGate = deferred();
    const secondGate = deferred();
    const firstBridge = createRestoringBridge(async () => {
      await firstGate.promise;
      return [{ id: "project-old", path: "/tmp/old", name: "old", lastOpened: "2026-01-01T00:00:00.000Z" }];
    });
    const secondBridge = createRestoringBridge(async () => {
      await secondGate.promise;
      return [{ id: "project-new", path: "/tmp/new", name: "new", lastOpened: "2026-01-02T00:00:00.000Z" }];
    });

    const first = useAppStore.getState().restoreProjects(firstBridge, { initialGate: true });
    expect(useAppStore.getState().initializing).toBe(true);
    const second = useAppStore.getState().restoreProjects(secondBridge, { initialGate: false });

    firstGate.resolve();
    await first;
    expect(useAppStore.getState().initializing).toBe(true);

    secondGate.resolve();
    expect(await second).toBe("project-new");
    expect(useAppStore.getState().initializing).toBe(false);
    expect(useAppStore.getState().activeProjectId).toBe("project-new");
  });

  it("records restoreError and preserves connection only when recordRestoreError is true, and clears it on recovery", async () => {
    useAppStore.setState({
      connection: { baseUrl: "", accessToken: null },
      restoreError: null,
      initializing: true,
    });
    const timeoutBridge = createRestoringBridge(async () => {
      throw new Error("spherse runtime worker boot timeout");
    });

    await expect(
      useAppStore.getState().restoreProjects(timeoutBridge, { recordRestoreError: false }),
    ).rejects.toThrow("boot timeout");
    expect(useAppStore.getState().restoreError).toBeNull();
    expect(useAppStore.getState().connection.baseUrl).toBe("");

    await expect(
      useAppStore.getState().restoreProjects(timeoutBridge, { recordRestoreError: true }),
    ).rejects.toThrow("boot timeout");
    expect(useAppStore.getState().restoreError).toEqual({
      kind: "timeout",
      message: "spherse runtime worker boot timeout",
    });
    expect(useAppStore.getState().connection.baseUrl).toBe("http://localhost:5173");

    const okBridge = createRestoringBridge(async () => []);
    await expect(
      useAppStore.getState().restoreProjects(okBridge, {
        initialGate: false,
        recordRestoreError: true,
        onBeforeRestore: async () => {
          throw new Error("reconnect failed");
        },
      }),
    ).rejects.toThrow("reconnect failed");
    expect(useAppStore.getState().restoreError).toEqual({
      kind: "failed",
      message: "reconnect failed",
    });

    await useAppStore.getState().restoreProjects(okBridge, {
      initialGate: false,
      recordRestoreError: true,
    });
    expect(useAppStore.getState().restoreError).toBeNull();
  });
});

describe("useAppStore project rename and openProjectAtPath name sync", () => {
  beforeEach(() => {
    setupStoreTest(false);
  });

  it("uses the project name returned by desktopProject.openProject and updates it via setProjectName", async () => {
    const addOpenProject = vi.fn(async () => {});
    const bridge = createMockHostBridge({
      desktopProject: {
        selectDirectory: vi.fn(async () => null),
        selectSkillZip: vi.fn(async () => null),
        openProject: vi.fn(async () => ({ projectId: "p-custom", name: "My Custom World" })),
        addOpenProject,
        closeProject: vi.fn(async () => {}),
        openProjectFolder: vi.fn(async () => {}),
        openFileExternal: vi.fn(async () => {}),
        downloadFile: vi.fn(async () => {}),
      },
    });

    const projectId = await useAppStore.getState().openProjectAtPath(bridge, "/spaces/folder-raw");
    expect(projectId).toBe("p-custom");
    expect(useAppStore.getState().projects.get("p-custom")?.name).toBe("My Custom World");
    expect(addOpenProject).toHaveBeenCalledWith("p-custom", "/spaces/folder-raw", "My Custom World");

    const mapBefore = useAppStore.getState().projects;
    useAppStore.getState().setProjectName("p-custom", "My Custom World");
    expect(useAppStore.getState().projects).toBe(mapBefore);

    useAppStore.getState().setProjectName("p-custom", "Renamed World");
    expect(useAppStore.getState().projects.get("p-custom")?.name).toBe("Renamed World");
  });
});

describe("useAppStore commitDeletedProject and refreshProjects clearLastActiveProject", () => {
  beforeEach(() => {
    setupStoreTest(false);
  });

  it("keeps activeProjectId untouched when deleting a non-active project and handles persistence errors gracefully", async () => {
    const setLastActiveProject = vi.fn(async () => {
      throw new Error("storage blocked");
    });
    const clearLastActiveProject = vi.fn(async () => {
      throw new Error("storage blocked");
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bridge = createMockHostBridge({
      project: {
        restoreProjects: vi.fn(async () => []),
        setLastActiveProject,
        getLastActiveProject: vi.fn(async () => "p1"),
        clearLastActiveProject,
      },
    });
    useAppStore.setState({
      projects: new Map([
        ["p1", { id: "p1", path: "/p1", name: "One", lastOpened: "2026-01-01T00:00:00.000Z" }],
        ["p2", { id: "p2", path: "/p2", name: "Two", lastOpened: "2026-01-02T00:00:00.000Z" }],
      ]),
      activeProjectId: "p1",
    });

    const afterNonActive = await useAppStore.getState().commitDeletedProject(bridge, "p2");
    expect(afterNonActive).toBe("p1");
    expect(setLastActiveProject).not.toHaveBeenCalled();
    expect(clearLastActiveProject).not.toHaveBeenCalled();

    const afterLast = await useAppStore.getState().commitDeletedProject(bridge, "p1");
    expect(afterLast).toBeNull();
    expect(clearLastActiveProject).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("clears lastActiveProject during refreshProjects when the final space disappears remotely", async () => {
    const clearLastActiveProject = vi.fn(async () => {});
    const bridge = createMockHostBridge({
      project: {
        restoreProjects: vi.fn(async () => []),
        setLastActiveProject: vi.fn(async () => {}),
        getLastActiveProject: vi.fn(async () => "p1"),
        clearLastActiveProject,
      },
    });
    useAppStore.setState({
      projects: new Map([
        ["p1", { id: "p1", path: "/p1", name: "One", lastOpened: "2026-01-01T00:00:00.000Z" }],
      ]),
      activeProjectId: "p1",
    });

    await useAppStore.getState().refreshProjects(bridge);

    expect(useAppStore.getState().activeProjectId).toBeNull();
    expect(clearLastActiveProject).toHaveBeenCalledTimes(1);
  });
});
