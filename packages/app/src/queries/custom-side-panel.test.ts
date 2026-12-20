import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type ApiClient } from "../lib/api";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";
import {
  customSidePanelQueryOptions,
  invalidateCustomSidePanel,
  updateCustomSidePanelSettings,
} from "./custom-side-panel";

function fakeClient(
  settings: { path: string | null },
  statImpl?: (filePath: string) => Promise<{ isDirectory: boolean; size: number; mtime: number }>,
): ApiClient {
  return {
    getSidePanelSettings: vi.fn().mockResolvedValue(settings),
    stat: vi.fn(
      statImpl ?? (async () => ({ isDirectory: false, size: 120, mtime: 1 })),
    ),
  } as unknown as ApiClient;
}

describe("custom side panel query", () => {
  beforeEach(() => {
    queryClient.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keys the query to the project custom-side-panel domain and survives gc between mounts", () => {
    const client = fakeClient({ path: null });
    const options = customSidePanelQueryOptions("p1", client);
    expect(options.queryKey).toEqual(projectQueryKeys.customSidePanel("p1"));
    expect(options.gcTime).toBe(Number.POSITIVE_INFINITY);
  });

  it("resolves the configured path when its file exists via RPC stat", async () => {
    const client = fakeClient({ path: "panel/index.html" });

    const data = await queryClient.fetchQuery(customSidePanelQueryOptions("p1", client));

    expect(data).toEqual({ path: "panel/index.html" });
    expect(client.stat).toHaveBeenCalledWith("panel/index.html");
  });

  it("resolves a null path when nothing is configured, without probing", async () => {
    const client = fakeClient({ path: null });

    const data = await queryClient.fetchQuery(customSidePanelQueryOptions("p1", client));

    expect(data).toEqual({ path: null });
    expect(client.stat).not.toHaveBeenCalled();
  });

  it("resolves a null path when the configured file is missing (404/403/400) or is a directory", async () => {
    const missingClient = fakeClient({ path: "gone.html" }, async () => {
      throw new ApiError("Not found", 404);
    });
    expect(await queryClient.fetchQuery(customSidePanelQueryOptions("p1", missingClient))).toEqual({
      path: null,
    });

    const forbiddenClient = fakeClient({ path: "secret.html" }, async () => {
      throw new ApiError("Access denied", 403);
    });
    expect(await queryClient.fetchQuery(customSidePanelQueryOptions("p3", forbiddenClient))).toEqual({
      path: null,
    });

    const dirClient = fakeClient({ path: "folder.html" }, async () => ({
      isDirectory: true,
      size: 0,
      mtime: 1,
    }));
    expect(await queryClient.fetchQuery(customSidePanelQueryOptions("p2", dirClient))).toEqual({
      path: null,
    });
  });

  it("propagates transient stat errors instead of caching a null path", async () => {
    const serverErrorClient = fakeClient({ path: "panel/index.html" }, async () => {
      throw new ApiError("Worker offline", 500);
    });
    await expect(
      queryClient.fetchQuery(customSidePanelQueryOptions("p1", serverErrorClient)),
    ).rejects.toThrow("Worker offline");
    expect(queryClient.getQueryData(projectQueryKeys.customSidePanel("p1"))).toBeUndefined();
  });

  it("propagates settings fetch errors instead of caching them as a missing panel", async () => {
    const client = {
      getSidePanelSettings: vi.fn().mockRejectedValue(new Error("offline")),
      stat: vi.fn(),
    } as unknown as ApiClient;

    await expect(
      queryClient.fetchQuery(customSidePanelQueryOptions("p1", client)),
    ).rejects.toThrow("offline");
  });

  it("refetches after the settings dialog invalidates the cache", async () => {
    const client = fakeClient({ path: "panel/index.html" });

    await queryClient.fetchQuery(customSidePanelQueryOptions("p1", client));
    await invalidateCustomSidePanel("p1");
    await queryClient.fetchQuery(customSidePanelQueryOptions("p1", client));

    expect(client.getSidePanelSettings).toHaveBeenCalledTimes(2);
  });

  it("invalidates the cache after updating settings", async () => {
    const client = {
      getSidePanelSettings: vi.fn().mockResolvedValue({ path: null }),
      updateSidePanelSettings: vi.fn().mockResolvedValue({ path: "panel/index.html" }),
      stat: vi.fn().mockResolvedValue({ isDirectory: false, size: 120, mtime: 1 }),
    } as unknown as ApiClient;

    await queryClient.fetchQuery(customSidePanelQueryOptions("p1", client));
    const result = await updateCustomSidePanelSettings("p1", client, "panel/index.html");
    await queryClient.fetchQuery(customSidePanelQueryOptions("p1", client));

    expect(result).toEqual({ path: "panel/index.html" });
    expect(client.updateSidePanelSettings).toHaveBeenCalledWith("panel/index.html");
    expect(client.getSidePanelSettings).toHaveBeenCalledTimes(2);
  });

  it("keeps per-project resolutions isolated", async () => {
    const clientA = fakeClient({ path: "a.html" });
    const clientB = fakeClient({ path: "b.html" });

    const a = await queryClient.fetchQuery(customSidePanelQueryOptions("p1", clientA));
    const b = await queryClient.fetchQuery(customSidePanelQueryOptions("p2", clientB));

    expect(a).toEqual({ path: "a.html" });
    expect(b).toEqual({ path: "b.html" });
  });
});
