import { describe, expect, it, vi } from "vitest";
import type { ProjectRpcClient } from "../../lib/rpc/typed";
import { createMockProjectRpc, type MockProjectRpcHandlers } from "../../test/rpc";

const { dispatchAction } = await import("../registry");
await import("./data");

function makeRpc(
  doc: Record<string, unknown> | null,
  overrides: MockProjectRpcHandlers = {},
) {
  return createMockProjectRpc(
    {
      "data.read": async (params) => {
        if (doc === null) {
          return { version: "none", value: params.path === "." ? {} : null };
        }
        if (params.path === ".") {
          const stripped = Object.fromEntries(
            Object.entries(doc).filter(([k]) => !k.startsWith("$")),
          );
          return { version: "v1", value: stripped };
        }
        if (params.key !== undefined) {
          return { version: "v1", value: params.key in doc ? doc[params.key] : null };
        }
        return { version: "v1", value: null };
      },
      "data.query": async () => ({
        version: "v5",
        value: [{ id: "n1", title: "t" }],
        total: 1,
        count: 1,
        pagination: "cursor" as const,
      }),
      "data.mutate": async () => ({ version: "v9", result: { id: "n1", title: "t" } }),
      "data.rawSet": async () => ({ version: "v2" }),
      "data.rawDelete": async () => ({ version: "v3" }),
      ...overrides,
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
    openExternal: vi.fn(async () => {}),
    featureEnv: { surface: "desktop" as const, viewport: "wide" as const, pointer: "fine" as const },
    requestId: "req-1",
    source: { postMessage } as unknown as MessageEventSource,
    postMessage,
  };
}

function lastResponse(ctx: ReturnType<typeof makeCtx>) {
  const calls = ctx.postMessage.mock.calls;
  return calls[calls.length - 1]?.[0];
}

describe("data.keys action", () => {
  it("returns all top-level keys from the data file", async () => {
    const ctx = makeCtx(makeRpc({ score: 100, name: "Alice", items: [1, 2] }));
    await dispatchAction("data.keys", { file: "world/game.data.json" }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: true });
    expect(lastResponse(ctx).data).toEqual(
      expect.arrayContaining(["score", "name", "items"]),
    );
    expect(lastResponse(ctx).data).toHaveLength(3);
  });

  it("returns empty array when file does not exist", async () => {
    const ctx = makeCtx(makeRpc(null));
    await dispatchAction("data.keys", { file: "world/game.data.json" }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: true, data: [] });
  });

  it("responds bad_request for non .data.json files", async () => {
    const ctx = makeCtx(makeRpc({}));
    await dispatchAction("data.keys", { file: "world/game.json" }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "bad_request" } });
  });
});

describe("data.entries action", () => {
  it("returns the full document without $-prefixed keys", async () => {
    const ctx = makeCtx(makeRpc({ score: 1, $manifest: { version: 1 } }));
    await dispatchAction("data.entries", { file: "world/game.data.json" }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: true });
    expect(lastResponse(ctx).data).toEqual({ score: 1 });
  });
});

describe("data.get action", () => {
  it("returns the value for an existing key", async () => {
    const ctx = makeCtx(makeRpc({ score: 42, "user.name": "alice" }));
    await dispatchAction("data.get", { file: "world/game.data.json", key: "score" }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: true, data: 42 });
  });

  it("returns null for a missing key", async () => {
    const ctx = makeCtx(makeRpc({ score: 1 }));
    await dispatchAction("data.get", { file: "world/game.data.json", key: "nope" }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: true, data: null });
  });

  it("treats dotted keys as literal keys (no path traversal)", async () => {
    const ctx = makeCtx(makeRpc({ "user.name": "alice" }));
    await dispatchAction("data.get", { file: "world/game.data.json", key: "user.name" }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: true, data: "alice" });
  });

  it("rejects $-prefixed keys with ok:false", async () => {
    const ctx = makeCtx(makeRpc({ $manifest: {} }));
    await dispatchAction("data.get", { file: "world/game.data.json", key: "$manifest" }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false });
  });
});

describe("data.set action", () => {
  it("proxies to data.rawSet and responds with the value", async () => {
    const rpc = makeRpc({});
    const ctx = makeCtx(rpc);
    await dispatchAction("data.set", { file: "world/game.data.json", key: "score", value: 100 }, ctx);
    expect(rpc.call).toHaveBeenCalledWith("data.rawSet", {
      file: "world/game.data.json",
      key: "score",
      value: 100,
    });
    expect(lastResponse(ctx)).toMatchObject({ ok: true, data: 100 });
  });

  it("responds forbidden_key for $-prefixed and prototype keys and bad_request for invalid/.spherse files", async () => {
    const rpc = makeRpc({});
    for (const key of ["$manifest", "__proto__", "constructor", "prototype"]) {
      const ctx1 = makeCtx(rpc);
      await dispatchAction("data.set", { file: "world/game.data.json", key, value: 1 }, ctx1);
      expect(lastResponse(ctx1)).toMatchObject({ ok: false, data: { error: "forbidden_key" } });
      const ctxGet = makeCtx(rpc);
      await dispatchAction("data.get", { file: "world/game.data.json", key }, ctxGet);
      expect(lastResponse(ctxGet)).toMatchObject({ ok: false, data: { error: "forbidden_key" } });
      const ctxDel = makeCtx(rpc);
      await dispatchAction("data.delete", { file: "world/game.data.json", key }, ctxDel);
      expect(lastResponse(ctxDel)).toMatchObject({ ok: false, data: { error: "forbidden_key" } });
    }
    const ctxNested = makeCtx(rpc);
    await dispatchAction(
      "data.set",
      { file: "world/game.data.json", key: "ok", value: JSON.parse('{"a":{"__proto__":{"p":1}}}') },
      ctxNested,
    );
    expect(lastResponse(ctxNested)).toMatchObject({ ok: false, data: { error: "forbidden_key" } });
    for (const badFile of [
      ".spherse/x.data.json",
      ".Spherse/x.data.json",
      ".spherse./x.data.json",
      ".spherse /x.data.json",
      ".spherse::$DATA/x.data.json",
      "./.spherse/x.data.json",
      "a/../.spherse/x.data.json",
    ]) {
      const ctx2 = makeCtx(rpc);
      await dispatchAction("data.set", { file: badFile, key: "a", value: 1 }, ctx2);
      expect(lastResponse(ctx2)).toMatchObject({ ok: false, data: { error: "bad_request" } });
    }
  });

  it("responds ok:false when the server rejects the write", async () => {
    const rpc = makeRpc(
      {},
      {
        "data.rawSet": async () => {
          throw new Error("conflict");
        },
      },
    );
    const ctx = makeCtx(rpc);
    await dispatchAction("data.set", { file: "world/game.data.json", key: "a", value: 1 }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false });
  });
});

describe("data.mutate action", () => {
  it("proxies to data.mutate with args and responds with result", async () => {
    const rpc = makeRpc({});
    const ctx = makeCtx(rpc);
    await dispatchAction(
      "data.mutate",
      { file: "world/game.data.json", name: "addTodo", args: { title: "x" }, idempotencyKey: "k1" },
      ctx,
    );
    expect(rpc.call).toHaveBeenCalledWith("data.mutate", {
      file: "world/game.data.json",
      name: "addTodo",
      args: { title: "x" },
      idempotencyKey: "k1",
    });
    expect(lastResponse(ctx)).toMatchObject({ ok: true, data: { id: "n1", title: "t" } });
  });

  it("responds ok:false when the mutation fails (validation/unknown entry)", async () => {
    const rpc = makeRpc(
      {},
      {
        "data.mutate": async () => {
          throw new Error("validation failed");
        },
      },
    );
    const ctx = makeCtx(rpc);
    await dispatchAction("data.mutate", { file: "world/game.data.json", name: "addTodo", args: {} }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false });
  });

  it("responds bad_request for invalid file or missing name", async () => {
    const rpc = makeRpc({});
    const ctx = makeCtx(rpc);
    await dispatchAction("data.mutate", { file: "world/game.json", name: "addTodo" }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "bad_request" } });
    await dispatchAction("data.mutate", { file: "world/game.data.json" }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "bad_request" } });
  });
});

describe("data.query action", () => {
  it("proxies to data.query and returns query result", async () => {
    const rpc = makeRpc({});
    const ctx = makeCtx(rpc);
    await dispatchAction(
      "data.query",
      { file: "world/game.data.json", name: "listTodos", params: { status: "open" }, limit: 10, after: "cur" },
      ctx,
    );
    expect(rpc.call).toHaveBeenCalledWith("data.query", {
      file: "world/game.data.json",
      name: "listTodos",
      params: { status: "open" },
      limit: 10,
      after: "cur",
    });
    expect(lastResponse(ctx)).toMatchObject({
      ok: true,
      data: { version: "v5", value: [{ id: "n1", title: "t" }], total: 1, count: 1, pagination: "cursor" },
    });
  });

  it("rejects invalid file, limit, or params with bad_request", async () => {
    const rpc = makeRpc({});
    const ctx = makeCtx(rpc);
    await dispatchAction("data.query", { file: ".Spherse/x.data.json", name: "list" }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "bad_request" } });
    await dispatchAction("data.query", { file: "world/game.data.json", name: "list", limit: 0 }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "bad_request" } });
    await dispatchAction("data.query", { file: "world/game.data.json", name: "list", params: [] }, ctx);
    expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error: "bad_request" } });
  });
});

describe("data.delete action", () => {
  it("proxies to data.rawDelete", async () => {
    const rpc = makeRpc({ a: 1 });
    const ctx = makeCtx(rpc);
    await dispatchAction("data.delete", { file: "world/game.data.json", key: "a" }, ctx);
    expect(rpc.call).toHaveBeenCalledWith("data.rawDelete", {
      file: "world/game.data.json",
      key: "a",
    });
    expect(lastResponse(ctx)).toMatchObject({ ok: true, data: true });
  });
});
