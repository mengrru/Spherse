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
await import("./open-session");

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

describe("openSession action", () => {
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
    await dispatchAction("openSession", {}, makeCtx({}, true));
    expect(mockSetFloatingChat).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(mockPostMessage).toHaveBeenCalledWith(
      { type: "spherse:response", requestId: "req-1", ok: false, data: { error: "bad_request" } },
      "*",
    );
  });

  it("navigates to chat page by default (no float) and responds ok when requestId is present", async () => {
    await dispatchAction("openSession", { sessionId: "s1" }, makeCtx({}, true));
    expect(mockNavigate).toHaveBeenCalledWith("/project/proj-1/chat/s1");
    expect(mockSetFloatingChat).not.toHaveBeenCalled();
    expect(mockPostMessage).toHaveBeenCalledWith(
      { type: "spherse:response", requestId: "req-1", ok: true, data: undefined },
      "*",
    );
  });

  it("opens floating chat when float is true on wide viewport", async () => {
    await dispatchAction(
      "openSession",
      { sessionId: "s1", float: true },
      makeCtx({ surface: "web", viewport: "wide" }),
    );
    expect(mockSetFloatingChat).toHaveBeenCalledWith("proj-1", { sessionId: "s1" });
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it("navigates on narrow viewports regardless of float and even if store has stale floatingChat", async () => {
    mockGetState.mockReturnValueOnce({
      byProject: { "proj-1": { sessionId: "s1" } },
      setFloatingChat: mockSetFloatingChat,
    });
    await dispatchAction(
      "openSession",
      { sessionId: "s1", float: true },
      makeCtx({ surface: "desktop", viewport: "narrow" }),
    );
    expect(mockSetFloatingChat).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith("/project/proj-1/chat/s1");
  });

  it("does not send any message (open-only)", async () => {
    await dispatchAction("openSession", { sessionId: "s1" }, makeCtx());
    expect(mockNavigate).toHaveBeenCalledTimes(1);
  });

  it("rejects unknown sessionId with toast and session_not_found error", async () => {
    await dispatchAction(
      "openSession",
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
