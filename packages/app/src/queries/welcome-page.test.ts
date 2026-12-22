import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockProjectRpc, createMockResourceClient } from "../test/rpc";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";
import { invalidateWelcomePage, updateWelcomePageSettings, welcomePageQueryOptions } from "./welcome-page";

function fakeDeps(settings: { path: string | null }) {
  const rpc = createMockProjectRpc({
    "settings.getWelcomePage": () => ({ ok: true, path: settings.path }),
  });
  const resources = createMockResourceClient({
    getPreviewUrl: (filePath: string) => `http://preview/${filePath}`,
  });
  return { rpc, resources };
}

function stubProbeFetch(okByUrl: Record<string, boolean>) {
  return vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    return Promise.resolve({ ok: okByUrl[url] ?? false } as Response);
  });
}

describe("welcome page query", () => {
  beforeEach(() => {
    queryClient.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keys the query to the project welcome-page domain and survives gc between mounts", () => {
    const { rpc, resources } = fakeDeps({ path: null });
    const options = welcomePageQueryOptions("p1", rpc, resources);
    expect(options.queryKey).toEqual(projectQueryKeys.welcomePage("p1"));
    expect(options.gcTime).toBe(Number.POSITIVE_INFINITY);
  });

  it("resolves the configured path when its file exists", async () => {
    const { rpc, resources } = fakeDeps({ path: "welcome.html" });
    const fetchMock = stubProbeFetch({ "http://preview/welcome.html": true });
    vi.stubGlobal("fetch", fetchMock);

    const data = await queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc, resources));

    expect(data).toEqual({ path: "welcome.html" });
  });

  it("falls back to project root index.html when no welcome page is configured", async () => {
    const { rpc, resources } = fakeDeps({ path: null });
    const fetchMock = stubProbeFetch({ "http://preview/index.html": true });
    vi.stubGlobal("fetch", fetchMock);

    const data = await queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc, resources));

    expect(data).toEqual({ path: "index.html" });
  });

  it("resolves a null path when the configured file or fallback is missing", async () => {
    const { rpc, resources } = fakeDeps({ path: "gone.html" });
    vi.stubGlobal("fetch", stubProbeFetch({}));

    const data = await queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc, resources));

    expect(data).toEqual({ path: null });
  });

  it("propagates settings fetch errors instead of caching them as a missing page", async () => {
    const rpc = createMockProjectRpc({
      "settings.getWelcomePage": () => Promise.reject(new Error("offline")),
    });
    const resources = createMockResourceClient();

    await expect(
      queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc, resources)),
    ).rejects.toThrow("offline");
  });

  it("serves the cached resolution on remount without refetching", async () => {
    const { rpc, resources } = fakeDeps({ path: "welcome.html" });
    vi.stubGlobal("fetch", stubProbeFetch({ "http://preview/welcome.html": true }));

    await queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc, resources));
    await queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc, resources));

    expect(rpc.call).toHaveBeenCalledTimes(1);
  });

  it("refetches after the settings dialog invalidates the cache", async () => {
    const { rpc, resources } = fakeDeps({ path: "welcome.html" });
    vi.stubGlobal("fetch", stubProbeFetch({ "http://preview/welcome.html": true }));

    await queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc, resources));
    await invalidateWelcomePage("p1");
    await queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc, resources));

    expect(rpc.call).toHaveBeenCalledTimes(2);
  });

  it("invalidates the cache after updating settings", async () => {
    const rpc = createMockProjectRpc({
      "settings.getWelcomePage": () => ({ ok: true, path: null }),
      "settings.updateWelcomePage": () => ({ ok: true, path: "welcome.html" }),
    });
    const resources = createMockResourceClient({
      getPreviewUrl: (filePath: string) => `http://preview/${filePath}`,
    });
    vi.stubGlobal("fetch", stubProbeFetch({ "http://preview/index.html": true }));

    await queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc, resources));
    const result = await updateWelcomePageSettings("p1", rpc, "welcome.html");
    await queryClient.fetchQuery(welcomePageQueryOptions("p1", rpc, resources));

    expect(result).toEqual({ ok: true, path: "welcome.html" });
    expect(rpc.call).toHaveBeenCalledWith("settings.updateWelcomePage", { path: "welcome.html" });
    expect(rpc.call.mock.calls.filter(([m]) => m === "settings.getWelcomePage")).toHaveLength(2);
  });

  it("keeps per-project resolutions isolated", async () => {
    const aDeps = fakeDeps({ path: "a.html" });
    const bDeps = fakeDeps({ path: "b.html" });
    vi.stubGlobal(
      "fetch",
      stubProbeFetch({ "http://preview/a.html": true, "http://preview/b.html": true }),
    );

    const a = await queryClient.fetchQuery(welcomePageQueryOptions("p1", aDeps.rpc, aDeps.resources));
    const b = await queryClient.fetchQuery(welcomePageQueryOptions("p2", bDeps.rpc, bDeps.resources));

    expect(a).toEqual({ path: "a.html" });
    expect(b).toEqual({ path: "b.html" });
  });
});
