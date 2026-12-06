import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { createMockHostBridge } from "../../test/host-bridge";
import { renderWithProviders } from "../../test/render";
import { ApprovalNoticeBridge } from "./ApprovalNoticeBridge";
import { useChatSessionStore } from "./runtime/session-store";
import { createSessionState } from "./runtime/session-state";
import { useFloatingChatStore } from "../floating-chat/store";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("../../queries/project", () => ({
  getCachedSession: () => ({ id: "s1", agentId: "a1" }),
  getCachedAgents: () => [{ id: "a1", name: "Helper" }],
}));

function setPendingApprovalSession(projectId: string, sessionId: string, requestId: string) {
  const base = createSessionState(sessionId, projectId, "a1", 1);
  useChatSessionStore.setState({
    sessions: {
      ...useChatSessionStore.getState().sessions,
      [sessionId]: {
        ...base,
        entries: [
          {
            kind: "assistant",
            id: "asst-1",
            text: "",
            toolCalls: [{ toolCallId: "tc1", toolName: "run_command", args: { command: "ls" } }],
          },
          {
            kind: "tool-result",
            id: "tr:tc1",
            ownerId: "asst-1",
            toolCallId: "tc1",
            toolName: "run_command",
            args: { command: "ls" },
            control: { requestId, kind: "approval", status: "pending" },
          },
        ],
      },
    },
  });
}

beforeEach(() => {
  vi.mocked(toast.success).mockClear();
  useChatSessionStore.setState({ sessions: {} });
  useFloatingChatStore.setState({ byProject: {} });
});

afterEach(() => {
  cleanup();
  useChatSessionStore.setState({ sessions: {} });
  useFloatingChatStore.setState({ byProject: {} });
});

describe("ApprovalNoticeBridge", () => {
  it("suppresses toast when the session is open in the floating chat on a non-chat route", () => {
    useFloatingChatStore.setState({
      byProject: {
        p1: { sessionId: "s1", position: { x: 0, y: 0 }, size: { width: 420, height: 600 } },
      },
    });
    setPendingApprovalSession("p1", "s1", "req-1");

    renderWithProviders(<ApprovalNoticeBridge />, {
      route: "/project/p1/content?path=a.md",
      bridge: createMockHostBridge(),
    });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("suppresses toast on the project welcome route when floating chat is open and notifies once floating chat closes", () => {
    useFloatingChatStore.setState({
      byProject: {
        p1: { sessionId: "s1", position: { x: 0, y: 0 }, size: { width: 420, height: 600 } },
      },
    });
    setPendingApprovalSession("p1", "s1", "req-close");

    renderWithProviders(<ApprovalNoticeBridge />, {
      route: "/project/p1",
      bridge: createMockHostBridge(),
    });
    expect(toast.success).not.toHaveBeenCalled();

    act(() => {
      useFloatingChatStore.setState({ byProject: {} });
    });
    expect(toast.success).toHaveBeenCalledTimes(1);
  });

  it("still notifies for a background project even if that project had a stored floating session", () => {
    useFloatingChatStore.setState({
      byProject: {
        p2: { sessionId: "s2", position: { x: 0, y: 0 }, size: { width: 420, height: 600 } },
      },
    });
    setPendingApprovalSession("p2", "s2", "req-2");

    renderWithProviders(<ApprovalNoticeBridge />, {
      route: "/project/p1/content?path=a.md",
      bridge: createMockHostBridge(),
    });
    expect(toast.success).toHaveBeenCalledTimes(1);
  });

  it("notifies once when a pending approval appears and ignores subsequent plain text updates", () => {
    renderWithProviders(<ApprovalNoticeBridge />, {
      route: "/project/p1",
      bridge: createMockHostBridge(),
    });
    expect(toast.success).not.toHaveBeenCalled();

    act(() => {
      setPendingApprovalSession("p1", "s1", "req-3");
    });
    expect(toast.success).toHaveBeenCalledTimes(1);

    act(() => {
      const base = createSessionState("s-text", "p1", "a1", 1);
      useChatSessionStore.setState({
        sessions: {
          ...useChatSessionStore.getState().sessions,
          "s-text": {
            ...base,
            entries: [{ kind: "assistant", id: "m1", text: "streaming chunk", toolCalls: [], streaming: true }],
          },
        },
      });
    });
    expect(toast.success).toHaveBeenCalledTimes(1);
  });
});
