import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeatureEnv } from "../../lib/feature-registry";
import { createMockProjectRpc } from "../../test/rpc";

const mockSetFloatingChat = vi.fn();
const mockNavigate = vi.fn();
const mockToastError = vi.fn();
const mockPostMessage = vi.fn();
const mockGetState = vi.fn(() => ({
  byProject: {} as Record<string, unknown>,
  setFloatingChat: mockSetFloatingChat,
}));
const projectSessions = vi.fn(() => [{ id: "s1" }] as any[]);

vi.mock("sonner", () => ({
  toast: { error: mockToastError },
}));

vi.mock("../../features/floating-chat/store", () => ({
  useFloatingChatStore: { getState: () => mockGetState() },
}));

vi.mock("../../features/floating-chat", () => ({
  getDefaultFloatingState: (sessionId: string) => ({ sessionId } as any),
}));

vi.mock("../../queries/project", () => ({
  ensureProjectSession: (_projectId: string, _rpc: unknown, sessionId: string) =>
    Promise.resolve(projectSessions().find((session) => session.id === sessionId) ?? null),
}));

vi.mock("../../stores/settings-store", () => ({
  useSettingsStore: { getState: () => ({ locale: "zh-CN" }) },
}));

const { dispatchAction } = await import("../registry");
await import("./float-session");

function makeCtx(env: Partial<FeatureEnv> = {}, withRespond = false) {
  return {
    projectId: "proj-1",
    navigate: mockNavigate,
    openExternal: vi.fn(async () => {}),
    featureEnv: { surface: "desktop" as const, viewport: "wide" as const, pointer: "fine" as const, ...env },
    rpc: createMockProjectRpc({}, "proj-1"),
    ...(withRespond
      ? { source: { postMessage: mockPostMessage } as unknown as MessageEventSource, requestId: "req-1" }
      : {}),
  };
}

describe("floatSession action", () => {
  beforeEach(() => {
    mockSetFloatingChat.mockReset();
    mockNavigate.mockReset();
    mockToastError.mockReset();
    mockPostMessage.mockReset();
    mockGetState.mockReset();
    mockGetState.mockReturnValue({
      byProject: {},
      setFloatingChat: mockSetFloatingChat,
    });
    projectSessions.mockReset();
    projectSessions.mockReturnValue([{ id: "s1" }]);
  });

  it("responds with bad_request when sessionId is missing and requestId is present", async () => {
    await dispatchAction("floatSession", {}, makeCtx({}, true));
    expect(mockSetFloatingChat).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(mockPostMessage).toHaveBeenCalledWith(
      { type: "spherse:response", requestId: "req-1", ok: false, data: { error: "bad_request" } },
      "*",
    );
  });

  it("opens floating chat on wide viewports across surfaces and responds ok when requestId is present", async () => {
    for (const surface of ["desktop", "web", "browser"] as const) {
      mockSetFloatingChat.mockReset();
      mockNavigate.mockReset();
      mockPostMessage.mockReset();
      await dispatchAction("floatSession", { sessionId: "s1" }, makeCtx({ surface, viewport: "wide" }, true));
      expect(mockSetFloatingChat).toHaveBeenCalledWith("proj-1", { sessionId: "s1" });
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(mockPostMessage).toHaveBeenCalledWith(
        { type: "spherse:response", requestId: "req-1", ok: true, data: undefined },
        "*",
      );
    }
  });

  it("is idempotent on wide viewports when session is already floating", async () => {
    mockGetState.mockReturnValueOnce({
      byProject: { "proj-1": { sessionId: "s1" } },
      setFloatingChat: mockSetFloatingChat,
    });
    await dispatchAction("floatSession", { sessionId: "s1" }, makeCtx({ surface: "desktop", viewport: "wide" }));
    expect(mockSetFloatingChat).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it("downgrades to chat page navigation on narrow viewports", async () => {
    await dispatchAction("floatSession", { sessionId: "s1" }, makeCtx({ surface: "desktop", viewport: "narrow" }));
    expect(mockSetFloatingChat).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith("/project/proj-1/chat/s1");
  });

  it("rejects unknown sessionId with toast and session_not_found error", async () => {
    await dispatchAction(
      "floatSession",
      { sessionId: "nonexistent" },
      makeCtx({}, true),
    );
    expect(mockToastError).toHaveBeenCalledTimes(1);
    expect(mockSetFloatingChat).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        data: { error: "session_not_found" },
      }),
      "*",
    );
  });
});
