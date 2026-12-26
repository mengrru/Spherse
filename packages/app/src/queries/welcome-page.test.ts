import { beforeEach, describe, expect, it } from "vitest";
import { RpcErrorCode } from "@spherse/contracts";
import { RpcCallError } from "@spherse/rpc";
import { createMockProjectRpc } from "../test/rpc";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";
import { invalidateWelcomePage, updateWelcomePageSettings, welcomePageQueryOptions } from "./welcome-page";

function fakeRpc(
  settings: { path: string | null },
  existingFiles: Record<string, { isDirectory: boolean }> = {},
) {
  return createMockProjectRpc({
    "settings.getWelcomePage": () => ({ ok: true, path: settings.path }),
    "content.stat": (params) => {
      const target = (params as { path: string }).path;
      const entry = existingFiles[target];
      if (!entry) {
        throw new RpcCallError("content.stat", RpcErrorCode.AppNotFound, "not found");
      }
      return { isDirectory: entry.isDirectory, size: 128, mtime: 1 };
    },
  });
}

describe("welcome page query", () => {
  beforeEach(() => {
    queryClient.clear();
  });

  it("keys the query to the project welcome-page domain and survives gc between mounts", () => {
    const rpc = fakeRpc({ path: null });
    const options = welcomePageQueryOptions("p1", rpc);
    expect(options.queryKey).toEqual(projectQueryKeys.welcomePage("p1"));
    expect(options.gcTime).toBe(Number.POSITIVE_INFINITY);
  });

  it("resolves the configured path when its file exists via content.stat", async () => {
    const rpc = fakeRpc({ path: "welcome.html" }, { "welcome.html": { isDirectory: false } });

    const data = await queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc));

    expect(data).toEqual({ path: "welcome.html", watchPath: "welcome.html" });
  });

  it("falls back to project root index.html when no welcome page is configured", async () => {
    const rpc = fakeRpc({ path: null }, { "index.html": { isDirectory: false } });

    const data = await queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc));

    expect(data).toEqual({ path: "index.html", watchPath: "index.html" });
  });

  it("resolves null path with watchPath when the configured file or fallback is missing or a directory", async () => {
    const missingRpc = fakeRpc({ path: "gone.html" });
    expect(await queryClient.fetchQuery(welcomePageQueryOptions("p1", missingRpc))).toEqual({
      path: null,
      watchPath: "gone.html",
    });

    const dirRpc = fakeRpc({ path: null }, { "index.html": { isDirectory: true } });
    expect(await queryClient.fetchQuery(welcomePageQueryOptions("p2", dirRpc))).toEqual({
      path: null,
      watchPath: "index.html",
    });
  });

  it("propagates settings fetch errors instead of caching them as a missing page", async () => {
    const rpc = createMockProjectRpc({
      "settings.getWelcomePage": () => Promise.reject(new Error("offline")),
    });

    await expect(queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc))).rejects.toThrow(
      "offline",
    );
  });

  it("serves the cached resolution on remount without refetching", async () => {
    const rpc = fakeRpc({ path: "welcome.html" }, { "welcome.html": { isDirectory: false } });

    await queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc));
    await queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc));

    expect(rpc.call.mock.calls.filter(([m]) => m === "settings.getWelcomePage")).toHaveLength(1);
  });

  it("refetches after the settings dialog invalidates the cache", async () => {
    const rpc = fakeRpc({ path: "welcome.html" }, { "welcome.html": { isDirectory: false } });

    await queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc));
    await invalidateWelcomePage("p1");
    await queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc));

    expect(rpc.call.mock.calls.filter(([m]) => m === "settings.getWelcomePage")).toHaveLength(2);
  });

  it("invalidates the cache after updating settings", async () => {
    const rpc = createMockProjectRpc({
      "settings.getWelcomePage": () => ({ ok: true, path: null }),
      "settings.updateWelcomePage": () => ({ ok: true, path: "welcome.html" }),
      "content.stat": () => ({ isDirectory: false, size: 128, mtime: 1 }),
    });

    await queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc));
    const result = await updateWelcomePageSettings("p1", rpc, "welcome.html");
    await queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc));

    expect(result).toEqual({ ok: true, path: "welcome.html" });
    expect(rpc.call).toHaveBeenCalledWith("settings.updateWelcomePage", { path: "welcome.html" });
    expect(rpc.call.mock.calls.filter(([m]) => m === "settings.getWelcomePage")).toHaveLength(2);
  });

  it("keeps per-project resolutions isolated", async () => {
    const aRpc = fakeRpc({ path: "a.html" }, { "a.html": { isDirectory: false } });
    const bRpc = fakeRpc({ path: "b.html" }, { "b.html": { isDirectory: false } });

    const a = await queryClient.fetchQuery(welcomePageQueryOptions("p1", aRpc));
    const b = await queryClient.fetchQuery(welcomePageQueryOptions("p2", bRpc));

    expect(a).toEqual({ path: "a.html", watchPath: "a.html" });
    expect(b).toEqual({ path: "b.html", watchPath: "b.html" });
  });
});
