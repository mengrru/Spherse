import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RpcErrorCode } from "@spherse/contracts";
import { RpcCallError } from "@spherse/rpc";
import { createMockProjectRpc } from "../test/rpc";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";
import {
  customSidePanelQueryOptions,
  invalidateCustomSidePanel,
  updateCustomSidePanelSettings,
} from "./custom-side-panel";

function fakeRpc(
  settings: { path: string | null },
  statImpl?: (filePath: string) => Promise<{ isDirectory: boolean; size: number; mtime: number }>,
) {
  return createMockProjectRpc({
    "settings.getSidePanel": () => ({ ok: true, path: settings.path }),
    "content.stat": ({ path }) =>
      statImpl ? statImpl(path) : { isDirectory: false, size: 120, mtime: 1 },
  });
}

describe("custom side panel query", () => {
  beforeEach(() => {
    queryClient.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keys the query to the project custom-side-panel domain and survives gc between mounts", () => {
    const rpc = fakeRpc({ path: null });
    const options = customSidePanelQueryOptions("p1", rpc);
    expect(options.queryKey).toEqual(projectQueryKeys.customSidePanel("p1"));
    expect(options.gcTime).toBe(Number.POSITIVE_INFINITY);
  });

  it("resolves the configured path when its file exists via RPC stat", async () => {
    const rpc = fakeRpc({ path: "panel/index.html" });

    const data = await queryClient.fetchQuery(customSidePanelQueryOptions("p1", rpc));

    expect(data).toEqual({ path: "panel/index.html" });
    expect(rpc.call).toHaveBeenCalledWith("content.stat", { path: "panel/index.html" });
  });

  it("resolves a null path when nothing is configured, without probing", async () => {
    const rpc = fakeRpc({ path: null });

    const data = await queryClient.fetchQuery(customSidePanelQueryOptions("p1", rpc));

    expect(data).toEqual({ path: null });
    expect(rpc.call).not.toHaveBeenCalledWith("content.stat", expect.anything());
  });

  it("resolves a null path when the configured file is missing (AppNotFound/AppAccessDenied/InvalidParams) or is a directory", async () => {
    const missingRpc = fakeRpc({ path: "gone.html" }, async () => {
      throw new RpcCallError("Not found", RpcErrorCode.AppNotFound);
    });
    expect(await queryClient.fetchQuery(customSidePanelQueryOptions("p1", missingRpc))).toEqual({
      path: null,
    });

    const forbiddenRpc = fakeRpc({ path: "secret.html" }, async () => {
      throw new RpcCallError("Access denied", RpcErrorCode.AppAccessDenied);
    });
    expect(await queryClient.fetchQuery(customSidePanelQueryOptions("p3", forbiddenRpc))).toEqual({
      path: null,
    });

    const dirRpc = fakeRpc({ path: "folder.html" }, async () => ({
      isDirectory: true,
      size: 0,
      mtime: 1,
    }));
    expect(await queryClient.fetchQuery(customSidePanelQueryOptions("p2", dirRpc))).toEqual({
      path: null,
    });
  });

  it("propagates transient stat errors instead of caching a null path", async () => {
    const serverErrorRpc = fakeRpc({ path: "panel/index.html" }, async () => {
      throw new RpcCallError("Worker offline", RpcErrorCode.InternalError);
    });
    await expect(
      queryClient.fetchQuery(customSidePanelQueryOptions("p1", serverErrorRpc)),
    ).rejects.toThrow("Worker offline");
    expect(queryClient.getQueryData(projectQueryKeys.customSidePanel("p1"))).toBeUndefined();
  });

  it("propagates settings fetch errors instead of caching them as a missing panel", async () => {
    const rpc = createMockProjectRpc({
      "settings.getSidePanel": () => Promise.reject(new Error("offline")),
    });

    await expect(
      queryClient.fetchQuery(customSidePanelQueryOptions("p1", rpc)),
    ).rejects.toThrow("offline");
  });

  it("refetches after the settings dialog invalidates the cache", async () => {
    const rpc = fakeRpc({ path: "panel/index.html" });

    await queryClient.fetchQuery(customSidePanelQueryOptions("p1", rpc));
    await invalidateCustomSidePanel("p1");
    await queryClient.fetchQuery(customSidePanelQueryOptions("p1", rpc));

    expect(rpc.call.mock.calls.filter(([m]) => m === "settings.getSidePanel")).toHaveLength(2);
  });

  it("invalidates the cache after updating settings", async () => {
    const rpc = createMockProjectRpc({
      "settings.getSidePanel": () => ({ ok: true, path: null }),
      "settings.updateSidePanel": () => ({ ok: true, path: "panel/index.html" }),
      "content.stat": () => ({ isDirectory: false, size: 120, mtime: 1 }),
    });

    await queryClient.fetchQuery(customSidePanelQueryOptions("p1", rpc));
    const result = await updateCustomSidePanelSettings("p1", rpc, "panel/index.html");
    await queryClient.fetchQuery(customSidePanelQueryOptions("p1", rpc));

    expect(result).toEqual({ ok: true, path: "panel/index.html" });
    expect(rpc.call).toHaveBeenCalledWith("settings.updateSidePanel", { path: "panel/index.html" });
    expect(rpc.call.mock.calls.filter(([m]) => m === "settings.getSidePanel")).toHaveLength(2);
  });

  it("keeps per-project resolutions isolated", async () => {
    const rpcA = fakeRpc({ path: "a.html" });
    const rpcB = fakeRpc({ path: "b.html" });

    const a = await queryClient.fetchQuery(customSidePanelQueryOptions("p1", rpcA));
    const b = await queryClient.fetchQuery(customSidePanelQueryOptions("p2", rpcB));

    expect(a).toEqual({ path: "a.html" });
    expect(b).toEqual({ path: "b.html" });
  });
});
