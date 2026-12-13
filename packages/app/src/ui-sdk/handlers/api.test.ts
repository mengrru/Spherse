import { describe, expect, it, vi } from "vitest";

const { dispatchAction } = await import("../registry");
await import("./api");

/** Minimal ApiClient stub — only the methods the whitelist can reach. */
function makeClient() {
  return {
    listAgents: vi.fn(async () => [{ id: "a1", slug: "writer-abc" }]),
    getAgent: vi.fn(async (id: string) => ({ id, slug: "writer-abc" })),
    listSessions: vi.fn(async () => [{ id: "s1" }]),
    listProjectSessions: vi.fn(async () => ({ ok: true, sessions: [{ id: "s1", agentId: "a1" }], byAgent: {} })),
    getSession: vi.fn(async (agentId: string, id: string) => ({ id, agentId, status: "active" })),
    getSessionMessages: vi.fn(async () => ({ sessionId: "s1", messages: [] })),
    getSessionMessagesPage: vi.fn(async () => ({ entries: [], hasMore: false, oldestId: null })),
    getSessionStatus: vi.fn(async () => ({ currentTokens: 0, contextWindowLimit: null, running: false })),
    searchSessions: vi.fn(async () => ({ results: [{ sessionId: "s1", snippet: "hit" }] })),
    getContent: vi.fn(async () => ({ path: "notes.md", content: "hi" })),
    listContent: vi.fn(async () => [{ name: "notes.md", type: "file" as const }]),
    stat: vi.fn(async () => ({ size: 42, mtime: 1700000000, isDirectory: false })),
    getFileTree: vi.fn(async () => ["notes.md"]),
  } as any;
}

function makeCtx(client: any) {
  const postMessage = vi.fn();
  return {
    client,
    projectId: "proj-1",
    navigate: vi.fn(),
    featureEnv: { surface: "desktop" as const, viewport: "wide" as const, pointer: "fine" as const },
    requestId: "req-1",
    source: { postMessage } as any,
  } as any;
}

function lastResponse(ctx: any) {
  const calls = ctx.source.postMessage.mock.calls;
  return calls[calls.length - 1]?.[0];
}

describe("api.call action", () => {
  it("dispatches a whitelisted op and forwards the result", async () => {
    const ctx = makeCtx(makeClient());
    await dispatchAction("api.call", { op: "agents.list", args: {} }, ctx);
    const res = lastResponse(ctx);
    expect(res).toMatchObject({ type: "spherse:response", requestId: "req-1", ok: true });
    expect(res.data).toEqual([{ id: "a1", slug: "writer-abc" }]);
    expect(ctx.client.listAgents).toHaveBeenCalledTimes(1);
  });

  it("forwards args to the underlying client method", async () => {
    const ctx = makeCtx(makeClient());
    await dispatchAction(
      "api.call",
      { op: "sessions.messages", args: { agentId: "agt-1", id: "s1" } },
      ctx,
    );
    expect(ctx.client.getSessionMessages).toHaveBeenCalledWith("agt-1", "s1");
    expect(lastResponse(ctx).ok).toBe(true);
  });

  it("rejects an unknown op and Object.prototype keys with ok:false and unknown_op", async () => {
    const ctx = makeCtx(makeClient());
    for (const op of ["agents.delete", "toString", "valueOf", "constructor"]) {
      await dispatchAction("api.call", { op, args: {} }, ctx);
      const res = lastResponse(ctx);
      expect(res.ok).toBe(false);
      expect(res.data).toEqual({ error: "unknown_op" });
    }
    expect(ctx.client.deleteAgent).toBeUndefined();
  });

  it("returns bad_request when client is missing", async () => {
    const ctx = makeCtx(undefined);
    await dispatchAction("api.call", { op: "agents.list", args: {} }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "bad_request" } });
  });

  it("returns bad_request when op is not a string", async () => {
    const ctx = makeCtx(makeClient());
    await dispatchAction("api.call", { op: 42, args: {} }, ctx);
    expect(lastResponse(ctx).data).toEqual({ error: "bad_request" });
  });

  it("returns request_failed when the client method throws", async () => {
    const client = makeClient();
    client.listAgents.mockRejectedValueOnce(new Error("network"));
    const ctx = makeCtx(client);
    await dispatchAction("api.call", { op: "agents.list", args: {} }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "request_failed" } });
  });

  it("treats a missing args object as empty", async () => {
    const ctx = makeCtx(makeClient());
    await dispatchAction("api.call", { op: "fileTree" }, ctx);
    expect(ctx.client.getFileTree).toHaveBeenCalledTimes(1);
    expect(lastResponse(ctx).ok).toBe(true);
  });

  it("coerces non-string arg values to empty string rather than throwing", async () => {
    const ctx = makeCtx(makeClient());
    await dispatchAction(
      "api.call",
      { op: "agents.get", args: { id: 123 } },
      ctx,
    );
    expect(ctx.client.getAgent).toHaveBeenCalledWith("");
  });

  it("dispatches content.listDir and returns directory entries", async () => {
    const ctx = makeCtx(makeClient());
    await dispatchAction("api.call", { op: "content.listDir", args: { path: "world" } }, ctx);
    expect(ctx.client.listContent).toHaveBeenCalledWith("world");
    expect(lastResponse(ctx)).toMatchObject({
      ok: true,
      data: [{ name: "notes.md", type: "file" }],
    });
  });

  it("dispatches content.stat and returns file metadata", async () => {
    const ctx = makeCtx(makeClient());
    await dispatchAction("api.call", { op: "content.stat", args: { path: "notes.md" } }, ctx);
    expect(ctx.client.stat).toHaveBeenCalledWith("notes.md");
    expect(lastResponse(ctx)).toMatchObject({
      ok: true,
      data: { size: 42, mtime: 1700000000, isDirectory: false },
    });
  });

  it("dispatches sessions.listProject, sessions.get, sessions.messagesPage, and sessions.search", async () => {
    const client = makeClient();
    const ctx = makeCtx(client);

    await dispatchAction("api.call", { op: "sessions.listProject", args: { perPage: 25 } }, ctx);
    expect(client.listProjectSessions).toHaveBeenCalledWith({ perPage: 25 });
    expect(lastResponse(ctx).ok).toBe(true);

    await dispatchAction("api.call", { op: "sessions.get", args: { agentId: "a1", id: "s1" } }, ctx);
    expect(client.getSession).toHaveBeenCalledWith("a1", "s1");
    expect(lastResponse(ctx).ok).toBe(true);

    await dispatchAction("api.call", { op: "sessions.messagesPage", args: { agentId: "a1", id: "s1" } }, ctx);
    expect(client.getSessionMessagesPage).toHaveBeenCalledWith("a1", "s1", { limit: 20 });
    expect(lastResponse(ctx).ok).toBe(true);

    await dispatchAction("api.call", { op: "sessions.search", args: { q: "todo", limit: 10 } }, ctx);
    expect(client.searchSessions).toHaveBeenCalledWith("todo", { limit: 10 });
    expect(lastResponse(ctx).ok).toBe(true);
  });

  it("validates args and pagination bounds with bad_request", async () => {
    const client = makeClient();
    const ctx = makeCtx(client);

    await dispatchAction("api.call", { op: "agents.list", args: "bad" }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "bad_request" } });

    await dispatchAction("api.call", { op: "sessions.listProject", args: { perPage: 0 } }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "bad_request" } });

    await dispatchAction("api.call", { op: "sessions.messagesPage", args: { agentId: "a1", id: "s1", limit: 201 } }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "bad_request" } });

    await dispatchAction("api.call", { op: "sessions.search", args: { q: 123 } }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "bad_request" } });
  });
});
