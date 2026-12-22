import { describe, expect, it, vi } from "vitest";
import { RpcErrorCode } from "@spherse/contracts";
import { RpcCallError, type RpcClient } from "@spherse/rpc";
import { getErrorCode, getRpcErrorDataCode, isRpcError, ResourceError } from "./errors";
import { createGlobalRpcClient, createProjectRpcClient } from "./typed";

function fakeRpcClient(responder: (method: string, params?: Record<string, unknown>) => unknown): RpcClient {
  return {
    call: vi.fn(async (method: string, params?: Record<string, unknown>) => responder(method, params)),
  } as unknown as RpcClient;
}

describe("createProjectRpcClient & createGlobalRpcClient", () => {
  it("injects projectId and validates response via rpcMethodSchemas", async () => {
    const inner = fakeRpcClient((method, params) => {
      expect(method).toBe("agents.list");
      expect(params).toEqual({ projectId: "proj-1" });
      return [{ id: "a1", name: "Agent 1", slug: "agent-1", memoryEnabled: false }];
    });
    const rpc = createProjectRpcClient("proj-1", inner);
    const list = await rpc.call("agents.list");
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("a1");
  });

  it("merges explicit params with injected projectId", async () => {
    const inner = fakeRpcClient((method, params) => {
      expect(method).toBe("content.read");
      expect(params).toEqual({ projectId: "proj-1", path: "notes/a.md" });
      return { path: "notes/a.md", content: "hello", size: 5, binary: false };
    });
    const rpc = createProjectRpcClient("proj-1", inner);
    const res = await rpc.call("content.read", { path: "notes/a.md" });
    expect(res.content).toBe("hello");
  });

  it("propagates RpcCallError without swallowing or remapping", async () => {
    const err = new RpcCallError("conflict", RpcErrorCode.AppInvalidState, { code: "version_conflict" });
    const inner = fakeRpcClient(() => {
      throw err;
    });
    const rpc = createProjectRpcClient("proj-1", inner);
    await expect(rpc.call("content.list")).rejects.toBe(err);
  });

  it("rejects invalid response payloads against contract schema", async () => {
    const inner = fakeRpcClient(() => ({ invalid: true }));
    const rpc = createProjectRpcClient("proj-1", inner);
    await expect(rpc.call("agents.getTheme", { id: "a1" })).rejects.toThrow();
  });

  it("createGlobalRpcClient calls app-level methods with schema validation and supports destructuring", async () => {
    const inner = fakeRpcClient((method) => {
      expect(method).toBe("connection.info");
      return { authRequired: true, serverVersion: "1.0.0", apiVersion: "1", appVersion: "1.0.0" };
    });
    const { call } = createGlobalRpcClient(inner);
    const info = await call("connection.info");
    expect(info.authRequired).toBe(true);
  });

  it("supports destructuring call on ProjectRpcClient without losing this binding", async () => {
    const inner = fakeRpcClient((method, params) => {
      expect(method).toBe("agents.list");
      expect(params).toEqual({ projectId: "proj-1" });
      return [];
    });
    const { call } = createProjectRpcClient("proj-1", inner);
    await expect(call("agents.list")).resolves.toEqual([]);
  });
});

describe("RPC error helpers", () => {
  it("matches RpcCallError codes and extracts data.code", () => {
    const err = new RpcCallError("not found", RpcErrorCode.AppNotFound, { code: "file_not_found" });
    expect(isRpcError(err)).toBe(true);
    expect(isRpcError(err, RpcErrorCode.AppNotFound)).toBe(true);
    expect(isRpcError(err, RpcErrorCode.AppAccessDenied, RpcErrorCode.AppNotFound)).toBe(true);
    expect(isRpcError(err, RpcErrorCode.AppAccessDenied)).toBe(false);
    expect(getRpcErrorDataCode(err)).toBe("file_not_found");
    expect(getErrorCode(err)).toBe("file_not_found");
  });

  it("extracts code from ResourceError and returns undefined for generic errors", () => {
    const resErr = new ResourceError("too large", 413, "file_too_large");
    expect(isRpcError(resErr)).toBe(false);
    expect(getRpcErrorDataCode(resErr)).toBeUndefined();
    expect(getErrorCode(resErr)).toBe("file_too_large");
    expect(getErrorCode(new Error("boom"))).toBeUndefined();
  });
});
