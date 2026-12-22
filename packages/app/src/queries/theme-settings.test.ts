import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockProjectRpc } from "../test/rpc";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";
import {
  invalidateThemeSettings,
  themeSettingsQueryOptions,
  updateProjectThemeSettings,
} from "./theme-settings";

function fakeRpc(content: string) {
  return createMockProjectRpc({
    "settings.getTheme": () => ({ ok: true, content }),
    "settings.updateTheme": () => ({ ok: true }),
  });
}

describe("theme settings query", () => {
  beforeEach(() => {
    queryClient.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keys the query to the project theme-settings domain and keeps cache alive after gc", () => {
    const rpc = fakeRpc("");
    const options = themeSettingsQueryOptions("p1", rpc, true);
    expect(options.queryKey).toEqual(projectQueryKeys.themeSettings("p1"));
    expect(options.enabled).toBe(true);
    expect(options.gcTime).toBe(Number.POSITIVE_INFINITY);
    expect(themeSettingsQueryOptions("p1", rpc, false).enabled).toBe(false);
  });

  it("serves the cached content on remount without refetching", async () => {
    const rpc = fakeRpc("body { color: red }");

    await queryClient.fetchQuery(themeSettingsQueryOptions("p1", rpc, true));
    await queryClient.fetchQuery(themeSettingsQueryOptions("p1", rpc, true));

    expect(rpc.call).toHaveBeenCalledTimes(1);
  });

  it("refetches after invalidation", async () => {
    const rpc = fakeRpc("");

    await queryClient.fetchQuery(themeSettingsQueryOptions("p1", rpc, true));
    await invalidateThemeSettings("p1");
    await queryClient.fetchQuery(themeSettingsQueryOptions("p1", rpc, true));

    expect(rpc.call).toHaveBeenCalledTimes(2);
  });

  it("persists updates through the facade and invalidates the cache", async () => {
    const rpc = fakeRpc("");

    await queryClient.fetchQuery(themeSettingsQueryOptions("p1", rpc, true));
    await updateProjectThemeSettings("p1", rpc, "body { color: blue }");
    await queryClient.fetchQuery(themeSettingsQueryOptions("p1", rpc, true));

    expect(rpc.call).toHaveBeenCalledWith("settings.updateTheme", { content: "body { color: blue }" });
    expect(rpc.call.mock.calls.filter(([m]) => m === "settings.getTheme")).toHaveLength(2);
  });

  it("keeps per-project content isolated", async () => {
    const rpcA = fakeRpc("a");
    const rpcB = fakeRpc("b");

    const a = await queryClient.fetchQuery(themeSettingsQueryOptions("p1", rpcA, true));
    const b = await queryClient.fetchQuery(themeSettingsQueryOptions("p2", rpcB, true));

    expect(a).toEqual({ ok: true, content: "a" });
    expect(b).toEqual({ ok: true, content: "b" });
  });
});
