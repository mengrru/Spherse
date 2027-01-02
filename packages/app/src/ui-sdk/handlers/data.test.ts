import { describe, expect, it, vi } from "vitest";
import { RpcErrorCode } from "@spherse/contracts";
import { RpcCallError } from "@spherse/rpc";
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

  it("forwards ifVersion and returns { version, deleted: true } when withVersion is true", async () => {
    const rpc = makeRpc({ a: 1 });
    const ctx = makeCtx(rpc);
    await dispatchAction(
      "data.delete",
      { file: "world/game.data.json", key: "a", ifVersion: "12345678", withVersion: true },
      ctx,
    );
    expect(rpc.call).toHaveBeenCalledWith("data.rawDelete", {
      file: "world/game.data.json",
      key: "a",
      ifVersion: "12345678",
    });
    expect(lastResponse(ctx)).toEqual({
      type: "spherse:response",
      requestId: "req-1",
      ok: true,
      data: { version: "v3", deleted: true },
    });
  });
});

describe("data.read action", () => {
  it("returns versioned read payload for key, path, pagination, and ifVersion", async () => {
    const rpc = makeRpc({ score: 42, $manifest: { version: 1 } });
    const ctx = makeCtx(rpc);
    await dispatchAction(
      "data.read",
      { file: "world/game.data.json", key: "score", ifVersion: "12345678" },
      ctx,
    );
    expect(rpc.call).toHaveBeenCalledWith("data.read", {
      file: "world/game.data.json",
      key: "score",
      ifVersion: "12345678",
    });
    expect(lastResponse(ctx)).toMatchObject({ ok: true, data: { version: "v1", value: 42 } });

    const ctxPath = makeCtx(rpc);
    await dispatchAction(
      "data.read",
      { file: "world/game.data.json", path: ".", offset: 0, limit: 10 },
      ctxPath,
    );
    expect(rpc.call).toHaveBeenCalledWith("data.read", {
      file: "world/game.data.json",
      path: ".",
      offset: 0,
      limit: 10,
    });
    expect(lastResponse(ctxPath)).toMatchObject({ ok: true, data: { version: "v1", value: { score: 42 } } });
  });

  it("validates mutually exclusive key/path, reserved keys, safe integers, and ifVersion", async () => {
    const rpc = makeRpc({});
    const badPayloads: Array<{ params: Record<string, unknown>; error: string }> = [
      { params: { file: "world/game.data.json", key: "a", path: "a" }, error: "bad_request" },
      { params: { file: "world/game.data.json", key: "$manifest" }, error: "forbidden_key" },
      { params: { file: "world/game.data.json", key: "__proto__" }, error: "forbidden_key" },
      { params: { file: "world/game.data.json", path: "" }, error: "bad_request" },
      { params: { file: "world/game.data.json", path: ".", offset: -1 }, error: "bad_request" },
      { params: { file: "world/game.data.json", path: ".", offset: 1e20 }, error: "bad_request" },
      { params: { file: "world/game.data.json", path: ".", limit: 101 }, error: "bad_request" },
      { params: { file: "world/game.data.json", key: "a", ifVersion: "short" }, error: "bad_request" },
      { params: { file: ".spherse/x.data.json", key: "a" }, error: "bad_request" },
    ];
    for (const { params, error } of badPayloads) {
      const ctx = makeCtx(rpc);
      await dispatchAction("data.read", params, ctx);
      expect(lastResponse(ctx)).toMatchObject({ ok: false, data: { error } });
    }
    expect(rpc.call).not.toHaveBeenCalled();
  });
});

describe("optimistic concurrency and structured error propagation", () => {
  it("forwards ifVersion and withVersion for data.set and data.mutate, rejecting invalid options", async () => {
    const rpc = makeRpc({});
    const ctxSet = makeCtx(rpc);
    await dispatchAction(
      "data.set",
      { file: "world/game.data.json", key: "score", value: 99, ifVersion: "12345678", withVersion: true },
      ctxSet,
    );
    expect(rpc.call).toHaveBeenCalledWith("data.rawSet", {
      file: "world/game.data.json",
      key: "score",
      value: 99,
      ifVersion: "12345678",
    });
    expect(lastResponse(ctxSet)).toMatchObject({ ok: true, data: { version: "v2", value: 99 } });

    const ctxMut = makeCtx(rpc);
    await dispatchAction(
      "data.mutate",
      {
        file: "world/game.data.json",
        name: "addTodo",
        args: { title: "x" },
        ifVersion: "12345678",
        withVersion: true,
      },
      ctxMut,
    );
    expect(rpc.call).toHaveBeenCalledWith("data.mutate", {
      file: "world/game.data.json",
      name: "addTodo",
      args: { title: "x" },
      ifVersion: "12345678",
    });
    expect(lastResponse(ctxMut)).toMatchObject({
      ok: true,
      data: { version: "v9", result: { id: "n1", title: "t" } },
    });

    const ctxBadIf = makeCtx(rpc);
    await dispatchAction(
      "data.mutate",
      { file: "world/game.data.json", name: "addTodo", ifVersion: "123" },
      ctxBadIf,
    );
    expect(lastResponse(ctxBadIf)).toMatchObject({ ok: false, data: { error: "bad_request" } });

    const ctxBadWith = makeCtx(rpc);
    await dispatchAction(
      "data.set",
      { file: "world/game.data.json", key: "a", value: 1, withVersion: "yes" },
      ctxBadWith,
    );
    expect(lastResponse(ctxBadWith)).toMatchObject({ ok: false, data: { error: "bad_request" } });
  });

  it("maps RpcCallError data codes cleanly and hides raw messages for access_denied, bad_request, and fallback", async () => {
    const cases: Array<{ err: unknown; expected: Record<string, unknown> }> = [
      {
        err: new RpcCallError("version conflict", RpcErrorCode.AppInvalidState, {
          code: "version_conflict",
          currentVersion: "abc12345",
        }),
        expected: { error: "version_conflict", currentVersion: "abc12345" },
      },
      {
        err: new RpcCallError("title is required", RpcErrorCode.InvalidParams, {
          code: "validation_failed",
          fields: { title: "required" },
        }),
        expected: { error: "validation_failed", fields: { title: "required" }, detail: "title is required" },
      },
      {
        err: new RpcCallError("unknown mutation entry: nope", RpcErrorCode.AppNotFound, {
          code: "unknown_entry",
          validNames: ["addTodo"],
        }),
        expected: { error: "unknown_entry", validNames: ["addTodo"], detail: "unknown mutation entry: nope" },
      },
      {
        err: new RpcCallError("manifest entry stale: addTodo", RpcErrorCode.AppInvalidState, {
          code: "manifest_stale",
          validNames: ["addTodo"],
        }),
        expected: { error: "manifest_stale", validNames: ["addTodo"], detail: "manifest entry stale: addTodo" },
      },
      {
        err: new RpcCallError("data file corrupted: board.data.json", RpcErrorCode.AppInvalidState, {
          code: "file_corrupted",
        }),
        expected: { error: "file_corrupted", detail: "data file corrupted: board.data.json" },
      },
      {
        err: new RpcCallError("key is reserved: $x", RpcErrorCode.AppAccessDenied, {
          code: "forbidden_key",
        }),
        expected: { error: "forbidden_key", detail: "key is reserved: $x" },
      },
      {
        err: new RpcCallError("blocked by denied path \"secret\"", RpcErrorCode.AppAccessDenied, {
          code: "access_denied",
        }),
        expected: { error: "access_denied" },
      },
      {
        err: new RpcCallError("EACCES: permission denied, open '/Users/me/secret'", RpcErrorCode.InvalidParams, {
          code: "bad_request",
        }),
        expected: { error: "bad_request" },
      },
      {
        err: new RpcCallError("method not found", RpcErrorCode.MethodNotFound),
        expected: { error: "data_error" },
      },
      {
        err: new Error("socket closed"),
        expected: { error: "data_error" },
      },
    ];

    for (const { err, expected } of cases) {
      const rpc = makeRpc({}, { "data.mutate": async () => { throw err; } });
      const ctx = makeCtx(rpc);
      await dispatchAction("data.mutate", { file: "world/game.data.json", name: "addTodo" }, ctx);
      expect(lastResponse(ctx)).toEqual({
        type: "spherse:response",
        requestId: "req-1",
        ok: false,
        data: expected,
      });
    }
  });
});
