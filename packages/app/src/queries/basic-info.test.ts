import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockProjectRpc } from "../test/rpc";
import { useAppStore } from "../stores/app-store";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";
import { clearProjectQueries } from "./project/lifecycle";
import { basicInfoQueryOptions, fetchAndSyncBasicInfo, updateBasicInfoSettings } from "./basic-info";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("queries/basic-info", () => {
  beforeEach(() => {
    queryClient.clear();
    clearProjectQueries("p1");
    useAppStore.setState({
      projects: new Map([
        ["p1", { id: "p1", path: "/tmp/p1", name: "Original", lastOpened: "2026-01-01T00:00:00.000Z" }],
      ]),
      activeProjectId: "p1",
    } as never);
  });

  it("updates query cache and app-store on updateBasicInfoSettings", async () => {
    const rpc = createMockProjectRpc({
      "settings.updateBasicInfo": vi.fn(async ({ name }) => ({ ok: true as const, name })),
    });

    const result = await updateBasicInfoSettings("p1", rpc, "Renamed");
    expect(result).toEqual({ ok: true, name: "Renamed" });
    expect(useAppStore.getState().projects.get("p1")?.name).toBe("Renamed");
    expect(queryClient.getQueryData(projectQueryKeys.basicInfo("p1"))).toEqual({
      ok: true,
      name: "Renamed",
    });
  });

  it("drops stale out-of-order fetchAndSyncBasicInfo responses when a newer update finishes first", async () => {
    const staleFetch = deferred<{ ok: true; name: string }>();
    const rpc = createMockProjectRpc({
      "settings.getBasicInfo": vi.fn(() => staleFetch.promise),
      "settings.updateBasicInfo": vi.fn(async ({ name }) => ({ ok: true as const, name })),
    });

    const slowFetch = fetchAndSyncBasicInfo("p1", rpc);
    await updateBasicInfoSettings("p1", rpc, "Newest Name");
    expect(useAppStore.getState().projects.get("p1")?.name).toBe("Newest Name");

    staleFetch.resolve({ ok: true, name: "Stale Name" });
    await slowFetch;

    expect(useAppStore.getState().projects.get("p1")?.name).toBe("Newest Name");
    expect(queryClient.getQueryData(projectQueryKeys.basicInfo("p1"))).toEqual({
      ok: true,
      name: "Newest Name",
    });
  });

  it("ignores late responses after clearProjectQueries increments the project generation", async () => {
    const pending = deferred<{ ok: true; name: string }>();
    const rpc = createMockProjectRpc({
      "settings.updateBasicInfo": vi.fn(() => pending.promise),
    });

    const inFlight = updateBasicInfoSettings("p1", rpc, "Late Name");
    clearProjectQueries("p1");
    pending.resolve({ ok: true, name: "Late Name" });
    await inFlight;

    expect(useAppStore.getState().projects.get("p1")?.name).toBe("Original");
    expect(queryClient.getQueryData(projectQueryKeys.basicInfo("p1"))).toBeUndefined();
  });

  it("prevents an in-flight basicInfoQueryOptions queryFn from rolling back a newer updateBasicInfoSettings cache entry", async () => {
    const slowQuery = deferred<{ ok: true; name: string }>();
    const rpc = createMockProjectRpc({
      "settings.getBasicInfo": vi.fn(() => slowQuery.promise),
      "settings.updateBasicInfo": vi.fn(async ({ name }) => ({ ok: true as const, name })),
    });

    const queryPromise = queryClient.fetchQuery(basicInfoQueryOptions("p1", rpc));
    await updateBasicInfoSettings("p1", rpc, "Updated First");
    slowQuery.resolve({ ok: true, name: "Stale Query Value" });
    await queryPromise.catch(() => undefined);

    expect(useAppStore.getState().projects.get("p1")?.name).toBe("Updated First");
    expect(queryClient.getQueryData(projectQueryKeys.basicInfo("p1"))).toEqual({
      ok: true,
      name: "Updated First",
    });
  });
});
