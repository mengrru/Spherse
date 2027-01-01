import { beforeEach, describe, expect, it, vi } from "vitest";
import { closeProjectCascade, deleteProjectCascade } from "./project-lifecycle";
import { useAppStore, type ProjectState } from "../stores/app-store";
import {
  clearAllPendingInitialMessages,
  hasPendingInitialMessage,
  setPendingInitialMessage,
} from "../lib/pending-initial-messages";
import { useCustomSidePanelStore } from "../stores/custom-side-panel-store";
import { usePreviewTicketStore } from "../stores/preview-ticket-store";
import { useAgentThemeStore } from "../stores/agent-theme-store";
import { useChatSessionStore } from "../features/chat/runtime/session-store";
import { createSessionState } from "../features/chat/runtime/session-state";
import { useAgentSessionListUiStore } from "../features/agent-session-list/store";
import { useFloatingPanelsStore } from "../features/floating-panels/store";
import { queryClient } from "../queries/client";
import { projectQueryKeys } from "../queries/keys";
import { getLastRoute, setLastRoute } from "../lib/localstorage/last-route";
import {
  getSessionDraftEpoch,
  isSessionDraftPurgedSince,
  resetPurgedSessionDraftsForTest,
  sessionDraftStorageKey,
} from "../lib/localstorage/chat-drafts";
import { clearProjectNavHistory } from "../lib/use-project-navigation";
import type { HostBridge } from "../lib/host-bridge";

vi.mock("../lib/use-project-navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/use-project-navigation")>();
  return { ...actual, clearProjectNavHistory: vi.fn() };
});

function project(id: string, lastOpened = new Date().toISOString()): ProjectState {
  return { id, path: `/tmp/${id}`, name: id, lastOpened };
}

function createBridge(
  closeProjectImpl?: ReturnType<typeof vi.fn>,
  deleteProjectImpl?: ReturnType<typeof vi.fn>,
): HostBridge {
  return {
    project: {
      restoreProjects: vi.fn().mockResolvedValue([]),
      setLastActiveProject: vi.fn().mockResolvedValue(undefined),
      getLastActiveProject: vi.fn().mockResolvedValue(null),
      clearLastActiveProject: vi.fn().mockResolvedValue(undefined),
    },
    desktopProject: {
      closeProject: closeProjectImpl ?? vi.fn().mockResolvedValue(undefined),
    },
    browserProject: {
      createProject: vi.fn(),
      createQuickStartProject: vi.fn(),
      importProjectZip: vi.fn(),
      exportProjectZip: vi.fn(),
      deleteProject: deleteProjectImpl ?? vi.fn().mockResolvedValue({}),
    },
  } as unknown as HostBridge;
}

function seedStreamingSession(sessionId: string, projectId: string): void {
  useChatSessionStore.setState((state) => ({
    sessions: {
      ...state.sessions,
      [sessionId]: {
        ...createSessionState(sessionId, projectId, "a1", 1),
        history: { status: "ready", hasMore: false, oldestSeq: null, loadingMore: false, error: false },
        connection: { state: "open", attempt: 0, delayMs: 0 },
      },
    },
  }));
}

function seedClosedProject(): void {
  const projects = new Map<string, ProjectState>([
    ["p1", project("p1")],
    ["p2", project("p2")],
  ]);
  useAppStore.setState({ projects, activeProjectId: "p1", initializing: false });
  seedStreamingSession("s1", "p1");
  seedStreamingSession("s2", "p2");
  queryClient.setQueryData(projectQueryKeys.sessions("p1"), { sessions: [], paging: {} });
  useAgentSessionListUiStore.getState().setCollapsedAgentIds("p1", ["a1"]);
  setPendingInitialMessage("p1", "s1", "hello");
  setLastRoute("p1", "/chat");
}

describe("closeProjectCascade", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryClient.clear();
    localStorage.clear();
    resetPurgedSessionDraftsForTest();
    useAppStore.setState({
      connection: { baseUrl: "http://localhost", accessToken: null },
      projects: new Map(),
      activeProjectId: null,
      initializing: false,
    });
    useChatSessionStore.setState({ sessions: {} });
    clearAllPendingInitialMessages();
    useAgentSessionListUiStore.setState({ collapsedAgentIdsByProject: {} });
    useAgentThemeStore.setState({ byProject: {} });
    useFloatingPanelsStore.setState({ layoutsByProject: {}, zOrderByProject: {} });
  });

  it("clears every per-project surface and returns the next project id", async () => {
    seedClosedProject();
    const bridge = createBridge();
    useCustomSidePanelStore.getState().setActive("p1", false);
    useFloatingPanelsStore.getState().setPosition("p1", "fp1", { x: 40, y: 50 }, { width: 320, height: 240 });
    useAgentThemeStore.getState().bumpAgent("p1", "writer");
    usePreviewTicketStore.getState().setTicket("p1", {
      baseUrl: "http://localhost",
      ticket: "t1",
      expiresAt: Date.now() + 60_000,
    });

    const nextProjectId = await closeProjectCascade(bridge, "p1");

    expect(nextProjectId).toBe("p2");
    expect(useAppStore.getState().projects.has("p1")).toBe(false);
    expect(useAppStore.getState().activeProjectId).toBe("p2");
    expect(bridge.project?.setLastActiveProject).toHaveBeenCalledWith("p2");
    expect(useChatSessionStore.getState().sessions.s1).toBeUndefined();
    expect(useChatSessionStore.getState().sessions.s2).toBeDefined();
    expect(queryClient.getQueryData(projectQueryKeys.sessions("p1"))).toBeUndefined();
    expect(useAgentSessionListUiStore.getState().collapsedAgentIdsByProject.p1).toBeUndefined();
    expect(hasPendingInitialMessage("p1", "s1")).toBe(false);
    expect(getLastRoute("p1")).toBeNull();
    expect(clearProjectNavHistory).toHaveBeenCalledWith("p1");
    expect(useCustomSidePanelStore.getState().activeByProject.p1).toBeUndefined();
    expect(useFloatingPanelsStore.getState().layoutsByProject.p1).toBeUndefined();
    expect(useFloatingPanelsStore.getState().zOrderByProject.p1).toBeUndefined();
    expect(usePreviewTicketStore.getState().byProject.p1).toBeUndefined();
    expect(useAgentThemeStore.getState().byProject.p1).toBeUndefined();
  });

  it("leaves local state untouched when the host close fails", async () => {
    seedClosedProject();
    useAgentThemeStore.getState().bumpAgent("p1", "writer");
    const bridge = createBridge(vi.fn().mockRejectedValue(new Error("host close failed")));

    await expect(closeProjectCascade(bridge, "p1")).rejects.toThrow("host close failed");

    expect(useAppStore.getState().projects.has("p1")).toBe(true);
    expect(useAppStore.getState().activeProjectId).toBe("p1");
    expect(useChatSessionStore.getState().sessions.s1).toBeDefined();
    expect(queryClient.getQueryData(projectQueryKeys.sessions("p1"))).toBeDefined();
    expect(useAgentSessionListUiStore.getState().collapsedAgentIdsByProject.p1).toBeDefined();
    expect(hasPendingInitialMessage("p1", "s1")).toBe(true);
    expect(useAgentThemeStore.getState().byProject.p1).toBeDefined();
    expect(getLastRoute("p1")).toBe("/chat");
    expect(clearProjectNavHistory).not.toHaveBeenCalled();
  });
});

describe("deleteProjectCascade", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryClient.clear();
    localStorage.clear();
    resetPurgedSessionDraftsForTest();
    useAppStore.setState({
      connection: { baseUrl: "http://localhost", accessToken: null },
      projects: new Map(),
      activeProjectId: null,
      initializing: false,
    });
    useChatSessionStore.setState({ sessions: {} });
    clearAllPendingInitialMessages();
    useAgentSessionListUiStore.setState({ collapsedAgentIdsByProject: {} });
    useAgentThemeStore.setState({ byProject: {} });
    useFloatingPanelsStore.setState({ layoutsByProject: {}, zOrderByProject: {} });
  });

  it("deletes via browser host, purges session drafts and per-project storage, and selects the most recently opened remaining space", async () => {
    const projects = new Map<string, ProjectState>([
      ["p1", project("p1", "2026-01-03T00:00:00.000Z")],
      ["p2", project("p2", "2026-01-01T00:00:00.000Z")],
      ["p3", project("p3", "2026-01-02T00:00:00.000Z")],
    ]);
    useAppStore.setState({ projects, activeProjectId: "p1", initializing: false });
    seedStreamingSession("s1", "p1");
    seedStreamingSession("s2", "p2");
    queryClient.setQueryData(projectQueryKeys.sessions("p1"), {
      sessions: [{ id: "s-cached", agentId: "a1", createdAt: 1, updatedAt: 1, status: "active" }],
      paging: {},
    });
    queryClient.setQueryData(projectQueryKeys.session("p1", "s-single"), {
      id: "s-single",
      agentId: "a1",
      createdAt: 1,
      updatedAt: 1,
      status: "active",
    });
    localStorage.setItem(sessionDraftStorageKey("s1"), "draft-1");
    localStorage.setItem(sessionDraftStorageKey("s-cached"), "draft-cached");
    localStorage.setItem(sessionDraftStorageKey("s-single"), "draft-single");
    localStorage.setItem(sessionDraftStorageKey("s2"), "draft-other");
    useFloatingPanelsStore.getState().setPosition("p1", "fp1", { x: 40, y: 50 }, { width: 320, height: 240 });
    setLastRoute("p1", "/chat/s1");

    const beforeEpoch = getSessionDraftEpoch();
    const deleteImpl = vi.fn().mockResolvedValue({ cleanupDeferred: true });
    const bridge = createBridge(undefined, deleteImpl);

    const result = await deleteProjectCascade(bridge, "p1");

    expect(deleteImpl).toHaveBeenCalledWith("p1");
    expect(result).toEqual({ nextProjectId: "p3", cleanupDeferred: true });
    expect(useAppStore.getState().activeProjectId).toBe("p3");
    expect(useAppStore.getState().projects.has("p1")).toBe(false);
    expect(bridge.project.setLastActiveProject).toHaveBeenCalledWith("p3");
    expect(bridge.project.clearLastActiveProject).not.toHaveBeenCalled();
    expect(localStorage.getItem(sessionDraftStorageKey("s1"))).toBeNull();
    expect(localStorage.getItem(sessionDraftStorageKey("s-cached"))).toBeNull();
    expect(localStorage.getItem(sessionDraftStorageKey("s-single"))).toBeNull();
    expect(localStorage.getItem(sessionDraftStorageKey("s2"))).toBe("draft-other");
    expect(isSessionDraftPurgedSince("s1", beforeEpoch)).toBe(true);
    expect(isSessionDraftPurgedSince("s-cached", beforeEpoch)).toBe(true);
    expect(isSessionDraftPurgedSince("s-single", beforeEpoch)).toBe(true);
    expect(isSessionDraftPurgedSince("s2", beforeEpoch)).toBe(false);
    expect(isSessionDraftPurgedSince("s1", getSessionDraftEpoch())).toBe(false);
    expect(useFloatingPanelsStore.getState().layoutsByProject.p1).toBeUndefined();
    expect(getLastRoute("p1")).toBeNull();
    expect(queryClient.getQueryData(projectQueryKeys.sessions("p1"))).toBeUndefined();
  });

  it("clears lastActiveProject when deleting the final space", async () => {
    const projects = new Map<string, ProjectState>([
      ["p1", project("p1", "2026-01-01T00:00:00.000Z")],
    ]);
    useAppStore.setState({ projects, activeProjectId: "p1", initializing: false });
    const bridge = createBridge();

    const result = await deleteProjectCascade(bridge, "p1");

    expect(result).toEqual({ nextProjectId: null, cleanupDeferred: false });
    expect(useAppStore.getState().projects.size).toBe(0);
    expect(useAppStore.getState().activeProjectId).toBeNull();
    expect(bridge.project.clearLastActiveProject).toHaveBeenCalledTimes(1);
    expect(bridge.project.setLastActiveProject).not.toHaveBeenCalled();
  });

  it("keeps local state intact when host deleteProject rejects", async () => {
    seedClosedProject();
    const beforeEpoch = getSessionDraftEpoch();
    localStorage.setItem(sessionDraftStorageKey("s1"), "keep-me");
    const bridge = createBridge(undefined, vi.fn().mockRejectedValue(new Error("delete failed")));

    await expect(deleteProjectCascade(bridge, "p1")).rejects.toThrow("delete failed");

    expect(useAppStore.getState().projects.has("p1")).toBe(true);
    expect(useAppStore.getState().activeProjectId).toBe("p1");
    expect(localStorage.getItem(sessionDraftStorageKey("s1"))).toBe("keep-me");
    expect(isSessionDraftPurgedSince("s1", beforeEpoch)).toBe(false);
    expect(getLastRoute("p1")).toBe("/chat");
  });
});
