import { beforeEach, describe, expect, it, vi } from "vitest";
import { closeProjectCascade } from "./project-lifecycle";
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
import { clearProjectNavHistory } from "../lib/use-project-navigation";
import type { HostBridge } from "../lib/host-bridge";

vi.mock("../lib/use-project-navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/use-project-navigation")>();
  return { ...actual, clearProjectNavHistory: vi.fn() };
});

function project(id: string): ProjectState {
  return { id, path: `/tmp/${id}`, name: id, lastOpened: new Date().toISOString() };
}

function createBridge(closeProjectImpl?: ReturnType<typeof vi.fn>): HostBridge {
  return {
    project: {
      restoreProjects: vi.fn().mockResolvedValue([]),
      setLastActiveProject: vi.fn().mockResolvedValue(undefined),
      getLastActiveProject: vi.fn().mockResolvedValue(null),
    },
    desktopProject: {
      closeProject: closeProjectImpl ?? vi.fn().mockResolvedValue(undefined),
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
