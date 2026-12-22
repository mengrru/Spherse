import { describe, expect, it, vi } from "vitest";
import { RpcErrorCode } from "@spherse/contracts";
import { RpcCallError } from "@spherse/rpc";
import type { ProjectRpcClient } from "../../lib/rpc/typed";
import { createMockProjectRpc } from "../../test/rpc";

const { dispatchAction } = await import("../registry");
await import("./api");

function makeRpc() {
  return createMockProjectRpc(
    {
      "agents.list": async () => [{ id: "a1", slug: "writer-abc" }] as never,
      "agents.get": async ({ id }) => ({ id, slug: "writer-abc" }) as never,
      "sessions.listByAgent": async () => [{ id: "s1" }] as never,
      "sessions.listProject": async () =>
        ({ ok: true, sessions: [{ id: "s1", agentId: "a1" }], byAgent: {} }) as never,
      "sessions.get": async ({ agentId, sessionId }) =>
        ({ id: sessionId, agentId, status: "active" }) as never,
      "sessions.messages": async () => ({ sessionId: "s1", messages: [] }) as never,
      "sessions.messagesPage": async () =>
        ({ entries: [], hasMore: false, oldestId: null }) as never,
      "sessions.status": async () =>
        ({ currentTokens: 0, contextWindowLimit: null, running: false }) as never,
      "sessions.search": async () => ({ results: [{ sessionId: "s1", snippet: "hit" }] }) as never,
      "content.read": async () => ({ path: "notes.md", content: "hi" }) as never,
      "content.list": async () => [{ name: "notes.md", type: "file" as const }] as never,
      "content.stat": async () => ({ size: 42, mtime: 1700000000, isDirectory: false }) as never,
      "content.fileTree": async () => ["notes.md"] as never,
    },
    "proj-1",
  );
}

function makeCtx(rpc: ProjectRpcClient | null) {
  const postMessage = vi.fn();
  return {
    rpc,
    projectId: "proj-1",
    navigate: vi.fn(),
    featureEnv: { surface: "desktop" as const, viewport: "wide" as const, pointer: "fine" as const },
    openExternal: vi.fn(async () => {}),
    requestId: "req-1",
    source: { postMessage } as unknown as MessageEventSource,
    postMessage,
  };
}

function lastResponse(ctx: ReturnType<typeof makeCtx>) {
  const calls = ctx.postMessage.mock.calls;
  return calls[calls.length - 1]?.[0];
}

describe("api.call action", () => {
  it("dispatches a whitelisted op and forwards the result", async () => {
    const rpc = makeRpc();
    const ctx = makeCtx(rpc);
    await dispatchAction("api.call", { op: "agents.list", args: {} }, ctx);
    const res = lastResponse(ctx);
    expect(res).toMatchObject({ type: "spherse:response", requestId: "req-1", ok: true });
    expect(res.data).toEqual([{ id: "a1", slug: "writer-abc" }]);
    expect(rpc.call).toHaveBeenCalledWith("agents.list");
  });

  it("forwards args to the underlying rpc method", async () => {
    const rpc = makeRpc();
    const ctx = makeCtx(rpc);
    await dispatchAction(
      "api.call",
      { op: "sessions.messages", args: { agentId: "agt-1", id: "s1" } },
      ctx,
    );
    expect(rpc.call).toHaveBeenCalledWith("sessions.messages", {
      agentId: "agt-1",
      sessionId: "s1",
    });
    expect(lastResponse(ctx).ok).toBe(true);
  });

  it("rejects an unknown op and Object.prototype keys with ok:false and unknown_op", async () => {
    const rpc = makeRpc();
    const ctx = makeCtx(rpc);
    for (const op of ["agents.delete", "toString", "valueOf", "constructor"]) {
      await dispatchAction("api.call", { op, args: {} }, ctx);
      const res = lastResponse(ctx);
      expect(res.ok).toBe(false);
      expect(res.data).toEqual({ error: "unknown_op" });
    }
    expect(rpc.call).not.toHaveBeenCalled();
  });

  it("returns bad_request when rpc is missing", async () => {
    const ctx = makeCtx(null);
    await dispatchAction("api.call", { op: "agents.list", args: {} }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "bad_request" } });
  });

  it("returns bad_request when op is not a string", async () => {
    const ctx = makeCtx(makeRpc());
    await dispatchAction("api.call", { op: 42, args: {} }, ctx);
    expect(lastResponse(ctx).data).toEqual({ error: "bad_request" });
  });

  it("returns request_failed when the rpc method throws", async () => {
    const rpc = makeRpc();
    rpc.call.mockRejectedValueOnce(new Error("network"));
    const ctx = makeCtx(rpc);
    await dispatchAction("api.call", { op: "agents.list", args: {} }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "request_failed" } });
  });

  it("treats a missing args object as empty", async () => {
    const rpc = makeRpc();
    const ctx = makeCtx(rpc);
    await dispatchAction("api.call", { op: "fileTree" }, ctx);
    expect(rpc.call).toHaveBeenCalledWith("content.fileTree");
    expect(lastResponse(ctx).ok).toBe(true);
  });

  it("coerces non-string arg values to empty string rather than throwing", async () => {
    const rpc = makeRpc();
    const ctx = makeCtx(rpc);
    await dispatchAction(
      "api.call",
      { op: "agents.get", args: { id: 123 } },
      ctx,
    );
    expect(rpc.call).toHaveBeenCalledWith("agents.get", { id: "" });
  });

  it("dispatches content.listDir and returns directory entries", async () => {
    const rpc = makeRpc();
    const ctx = makeCtx(rpc);
    await dispatchAction("api.call", { op: "content.listDir", args: { path: "world" } }, ctx);
    expect(rpc.call).toHaveBeenCalledWith("content.list", { path: "world" });
    expect(lastResponse(ctx)).toMatchObject({
      ok: true,
      data: [{ name: "notes.md", type: "file" }],
    });
  });

  it("dispatches content.stat and returns file metadata", async () => {
    const rpc = makeRpc();
    const ctx = makeCtx(rpc);
    await dispatchAction("api.call", { op: "content.stat", args: { path: "notes.md" } }, ctx);
    expect(rpc.call).toHaveBeenCalledWith("content.stat", { path: "notes.md" });
    expect(lastResponse(ctx)).toMatchObject({
      ok: true,
      data: { size: 42, mtime: 1700000000, isDirectory: false },
    });
  });

  it("maps AppNotFound/AppAccessDenied on content.get, content.listDir, and fileTree to empty fallbacks", async () => {
    const rpc = makeRpc();
    const ctx = makeCtx(rpc);

    rpc.call.mockRejectedValueOnce(new RpcCallError("missing", RpcErrorCode.AppNotFound));
    await dispatchAction("api.call", { op: "content.get", args: { path: "missing.md" } }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: true, data: null });

    rpc.call.mockRejectedValueOnce(new RpcCallError("denied", RpcErrorCode.AppAccessDenied));
    await dispatchAction("api.call", { op: "content.listDir", args: { path: "secret" } }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: true, data: [] });

    rpc.call.mockRejectedValueOnce(new RpcCallError("missing", RpcErrorCode.AppNotFound));
    await dispatchAction("api.call", { op: "fileTree" }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: true, data: [] });
  });

  it("dispatches sessions.listProject, sessions.get, sessions.messagesPage, and sessions.search", async () => {
    const rpc = makeRpc();
    const ctx = makeCtx(rpc);

    await dispatchAction("api.call", { op: "sessions.listProject", args: { perPage: 25 } }, ctx);
    expect(rpc.call).toHaveBeenCalledWith("sessions.listProject", { perPage: 25 });
    expect(lastResponse(ctx).ok).toBe(true);

    await dispatchAction("api.call", { op: "sessions.get", args: { agentId: "a1", id: "s1" } }, ctx);
    expect(rpc.call).toHaveBeenCalledWith("sessions.get", { agentId: "a1", sessionId: "s1" });
    expect(lastResponse(ctx).ok).toBe(true);

    await dispatchAction("api.call", { op: "sessions.messagesPage", args: { agentId: "a1", id: "s1" } }, ctx);
    expect(rpc.call).toHaveBeenCalledWith("sessions.messagesPage", {
      agentId: "a1",
      sessionId: "s1",
      limit: 20,
    });
    expect(lastResponse(ctx).ok).toBe(true);

    await dispatchAction("api.call", { op: "sessions.search", args: { q: "todo", limit: 10 } }, ctx);
    expect(rpc.call).toHaveBeenCalledWith("sessions.search", { q: "todo", limit: 10 });
    expect(lastResponse(ctx).ok).toBe(true);
  });

  it("validates args and pagination bounds with bad_request", async () => {
    const rpc = makeRpc();
    const ctx = makeCtx(rpc);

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
