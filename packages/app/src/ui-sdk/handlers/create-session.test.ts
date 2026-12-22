import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeatureEnv } from "../../lib/feature-registry";
import type { ProjectRpcClient } from "../../lib/rpc/typed";
import { createMockProjectRpc } from "../../test/rpc";
import type { ActionContext } from "../types";

const mockCreateSession = vi.fn();
const mockSetFloatingChat = vi.fn();
const mockPostMessage = vi.fn();
const mockGetState = vi.fn(() => ({
  projects: {} as Record<string, { agents: Array<{ id: string; slug: string }> }>,
}));

vi.mock("../../queries/project", () => ({
  ensureProjectAgents: (projectId: string, rpc: ProjectRpcClient) => {
    const cached = mockGetState().projects[projectId]?.agents;
    return cached ? Promise.resolve(cached) : rpc.call("agents.list");
  },
  createProjectSession: mockCreateSession,
}));

vi.mock("../../features/floating-chat/store", () => ({
  useFloatingChatStore: { getState: () => ({ byProject: {}, setFloatingChat: mockSetFloatingChat }) },
}));

vi.mock("../../features/floating-chat", () => ({
  getDefaultFloatingState: (sessionId: string) => ({ sessionId } as any),
}));

const { dispatchAction } = await import("../registry");
await import("./create-session");

function makeRpc(listAgents: () => Promise<any[]>) {
  return createMockProjectRpc({ "agents.list": listAgents }, "proj-1");
}

function makeCtx(
  rpc: ProjectRpcClient | null,
  projectId = "proj-1",
  env: Partial<FeatureEnv> = {},
): ActionContext {
  return {
    rpc,
    projectId,
    navigate: vi.fn(),
    openExternal: vi.fn(async () => {}),
    featureEnv: { surface: "desktop", viewport: "wide", pointer: "fine", ...env },
  };
}

function makeRequestCtx(rpc: ProjectRpcClient | null, projectId = "proj-1"): ActionContext {
  return {
    ...makeCtx(rpc, projectId),
    source: { postMessage: mockPostMessage } as unknown as MessageEventSource,
    requestId: "req-1",
  };
}

describe("createSession action", () => {
  beforeEach(() => {
    mockCreateSession.mockReset();
    mockSetFloatingChat.mockReset();
    mockPostMessage.mockReset();
    mockGetState.mockReset();
    mockGetState.mockReturnValue({
      projects: {},
    });
    mockCreateSession.mockResolvedValue({ id: "session-1" });
  });

  it("uses agentId directly and does not list agents", async () => {
    const rpc = makeRpc(async () => []);
    await dispatchAction(
      "createSession",
      { agentId: "agent-uuid-1", message: "hi" },
      makeCtx(rpc),
    );
    expect(rpc.call).not.toHaveBeenCalled();
    expect(mockCreateSession).toHaveBeenCalledWith("proj-1", rpc, "agent-uuid-1", "hi", undefined);
  });

  it("passes a string name through as the session title", async () => {
    const rpc = makeRpc(async () => []);
    await dispatchAction(
      "createSession",
      { agentId: "agent-1", name: "Trip Plan" },
      makeCtx(rpc),
    );
    expect(mockCreateSession).toHaveBeenCalledWith("proj-1", rpc, "agent-1", undefined, "Trip Plan");
  });

  it("trims the name and ignores blank or non-string names", async () => {
    const rpc = makeRpc(async () => []);
    await dispatchAction(
      "createSession",
      { agentId: "agent-1", name: "  Trip Plan  " },
      makeCtx(rpc),
    );
    expect(mockCreateSession).toHaveBeenCalledWith("proj-1", rpc, "agent-1", undefined, "Trip Plan");

    await dispatchAction("createSession", { agentId: "agent-1", name: "   " }, makeCtx(rpc));
    await dispatchAction("createSession", { agentId: "agent-1", name: 42 }, makeCtx(rpc));
    expect(mockCreateSession).toHaveBeenLastCalledWith("proj-1", rpc, "agent-1", undefined, undefined);
  });

  it("resolves agentSlug from cached agents without listing", async () => {
    mockGetState.mockReturnValue({
      projects: { "proj-1": { agents: [{ id: "id-writer", slug: "writer-a1b2c3" }] } },
    });
    const rpc = makeRpc(async () => []);
    await dispatchAction(
      "createSession",
      { agentSlug: "writer-a1b2c3" },
      makeCtx(rpc),
    );
    expect(rpc.call).not.toHaveBeenCalled();
    expect(mockCreateSession).toHaveBeenCalledWith("proj-1", rpc, "id-writer", undefined, undefined);
  });

  it("falls back to rpc agents.list when slug not in cache", async () => {
    const rpc = makeRpc(async () => [
      { id: "id-historian", slug: "historian-9f8e7d" },
      { id: "id-writer", slug: "writer-a1b2c3" },
    ]);
    await dispatchAction(
      "createSession",
      { agentSlug: "historian-9f8e7d" },
      makeCtx(rpc),
    );
    expect(rpc.call).toHaveBeenCalledWith("agents.list");
    expect(mockCreateSession).toHaveBeenCalledWith("proj-1", rpc, "id-historian", undefined, undefined);
  });

  it("is a no-op when slug cannot be resolved", async () => {
    const rpc = makeRpc(async () => [{ id: "id-x", slug: "x-112233" }]);
    await dispatchAction(
      "createSession",
      { agentSlug: "missing-deadbe" },
      makeCtx(rpc),
    );
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it("is a no-op when rpc agents.list rejects", async () => {
    const rpc = makeRpc(async () => {
      throw new Error("network");
    });
    await dispatchAction(
      "createSession",
      { agentSlug: "writer-a1b2c3" },
      makeCtx(rpc),
    );
    expect(rpc.call).toHaveBeenCalledWith("agents.list");
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it("prefers agentId when both agentId and agentSlug are provided", async () => {
    mockGetState.mockReturnValue({
      projects: { "proj-1": { agents: [{ id: "id-writer", slug: "writer-a1b2c3" }] } },
    });
    const rpc = makeRpc(async () => []);
    await dispatchAction(
      "createSession",
      { agentId: "explicit-id", agentSlug: "writer-a1b2c3" },
      makeCtx(rpc),
    );
    expect(rpc.call).not.toHaveBeenCalled();
    expect(mockCreateSession).toHaveBeenCalledWith("proj-1", rpc, "explicit-id", undefined, undefined);
  });

  it("falls through to slug resolution when agentId is an empty string", async () => {
    mockGetState.mockReturnValue({
      projects: { "proj-1": { agents: [{ id: "id-writer", slug: "writer-a1b2c3" }] } },
    });
    const rpc = makeRpc(async () => []);
    await dispatchAction(
      "createSession",
      { agentId: "", agentSlug: "writer-a1b2c3" },
      makeCtx(rpc),
    );
    expect(mockCreateSession).toHaveBeenCalledWith("proj-1", rpc, "id-writer", undefined, undefined);
  });

  it("is a no-op when neither agentId nor agentSlug is provided", async () => {
    const rpc = makeRpc(async () => []);
    await dispatchAction("createSession", { message: "hi" }, makeCtx(rpc));
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it("is a no-op when ctx.rpc is missing", async () => {
    await dispatchAction("createSession", { agentId: "agent-1" }, makeCtx(null));
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it("navigates to the chat route by default", async () => {
    const navigate = vi.fn();
    await dispatchAction(
      "createSession",
      { agentId: "agent-1" },
      {
        ...makeCtx(makeRpc(async () => [])),
        navigate,
      },
    );
    expect(navigate).toHaveBeenCalledWith("/project/proj-1/chat/session-1");
    expect(mockSetFloatingChat).not.toHaveBeenCalled();
  });

  it("opens floating chat when float is true on wide viewport", async () => {
    const navigate = vi.fn();
    await dispatchAction(
      "createSession",
      { agentId: "agent-1", float: true },
      {
        ...makeCtx(makeRpc(async () => [])),
        navigate,
      },
    );
    expect(mockSetFloatingChat).toHaveBeenCalledWith("proj-1", { sessionId: "session-1" });
    expect(navigate).not.toHaveBeenCalled();
  });

  it("downgrades float to chat page navigation on narrow viewports", async () => {
    const navigate = vi.fn();
    await dispatchAction(
      "createSession",
      { agentId: "agent-1", float: true },
      {
        ...makeCtx(makeRpc(async () => []), "proj-1", {
          surface: "web",
          viewport: "narrow",
          pointer: "coarse",
        }),
        navigate,
      },
    );
    expect(mockSetFloatingChat).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith("/project/proj-1/chat/session-1");
  });

  it("responds with the new sessionId on success", async () => {
    await dispatchAction(
      "createSession",
      { agentId: "agent-1" },
      makeRequestCtx(makeRpc(async () => [])),
    );
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "spherse:response",
        requestId: "req-1",
        ok: true,
        data: { sessionId: "session-1" },
      }),
      "*",
    );
  });

  it("responds agent_not_found when the slug cannot be resolved", async () => {
    const rpc = makeRpc(async () => [{ id: "id-x", slug: "x-112233" }]);
    await dispatchAction(
      "createSession",
      { agentSlug: "missing-deadbe" },
      makeRequestCtx(rpc),
    );
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        data: { error: "agent_not_found" },
      }),
      "*",
    );
  });

  it("responds create_failed when the store returns null", async () => {
    mockCreateSession.mockResolvedValue(null);
    await dispatchAction(
      "createSession",
      { agentId: "agent-1" },
      makeRequestCtx(makeRpc(async () => [])),
    );
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        data: { error: "create_failed" },
      }),
      "*",
    );
  });

  it("skips navigation when open is false", async () => {
    const navigate = vi.fn();
    await dispatchAction(
      "createSession",
      { agentId: "agent-1", open: false },
      {
        ...makeCtx(makeRpc(async () => [])),
        navigate,
      },
    );
    expect(navigate).not.toHaveBeenCalled();
    expect(mockSetFloatingChat).not.toHaveBeenCalled();
  });

  it("skips navigation when open is false even with float", async () => {
    const navigate = vi.fn();
    await dispatchAction(
      "createSession",
      { agentId: "agent-1", open: false, float: true },
      {
        ...makeCtx(makeRpc(async () => [])),
        navigate,
      },
    );
    expect(navigate).not.toHaveBeenCalled();
    expect(mockSetFloatingChat).not.toHaveBeenCalled();
  });
});
