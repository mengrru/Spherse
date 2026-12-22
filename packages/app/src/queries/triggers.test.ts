import { createElement, type ReactNode } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectRpcClient } from "../lib/rpc/typed";
import { createMockProjectRpc } from "../test/rpc";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";
import {
  createAgentTrigger,
  deleteAgentTrigger,
  invalidateProjectTriggers,
  projectTriggersQueryOptions,
  updateAgentTrigger,
  resetAgentTriggerBinding,
  selectAgentHasEnabledTrigger,
  selectAgentTriggers,
  useAgentHasEnabledTrigger,
} from "./triggers";
import type { ProjectTriggerListResponse, TriggerEntry } from "../lib/types";

const TRIGGERS: ProjectTriggerListResponse["triggers"] = [
  {
    agentId: "agent-1",
    id: "t1",
    enabled: true,
    type: "time",
    cron: "0 9 * * *",
    mode: "new_session",
    message: "hello",
    notify: false,
    createdAt: 1,
    updatedAt: 1,
    nextTriggerAt: 100,
  },
  {
    agentId: "agent-2",
    id: "t2",
    enabled: false,
    type: "event",
    eventName: "evt",
    mode: "new_session",
    message: "hi",
    notify: false,
    createdAt: 1,
    updatedAt: 1,
    nextTriggerAt: null,
  },
];

const ENTRY = TRIGGERS[0] as unknown as TriggerEntry;

function fakeRpc() {
  return createMockProjectRpc({
    "triggers.listProject": () => ({ ok: true, triggers: TRIGGERS }),
    "triggers.create": () => ENTRY,
    "triggers.update": () => ENTRY,
    "triggers.delete": () => ({ ok: true }),
    "triggers.run": () => ({ ok: true }),
    "triggers.resetBinding": () => ENTRY,
  });
}

describe("triggers query", () => {
  beforeEach(() => {
    queryClient.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keys the query to the project triggers domain with gcTime for remount reuse", () => {
    const rpc = fakeRpc();
    const options = projectTriggersQueryOptions("p1", rpc);
    expect(options.queryKey).toEqual(projectQueryKeys.triggers("p1"));
    expect(options.gcTime).toBe(Number.POSITIVE_INFINITY);
  });

  it("serves the cached list without refetching", async () => {
    const rpc = fakeRpc();

    await queryClient.fetchQuery(projectTriggersQueryOptions("p1", rpc));
    await queryClient.fetchQuery(projectTriggersQueryOptions("p1", rpc));

    expect(rpc.call.mock.calls.filter(([m]) => m === "triggers.listProject")).toHaveLength(1);
  });

  it("selects one agent's triggers from the merged list", () => {
    expect(selectAgentTriggers(TRIGGERS, "agent-1").map((item) => item.id)).toEqual(["t1"]);
    expect(selectAgentTriggers(TRIGGERS, "missing")).toEqual([]);
  });

  it("derives hasEnabledTrigger per agent for the indicator", () => {
    expect(selectAgentHasEnabledTrigger(TRIGGERS, "agent-1")).toBe(true);
    expect(selectAgentHasEnabledTrigger(TRIGGERS, "agent-2")).toBe(false);
    expect(selectAgentHasEnabledTrigger(TRIGGERS, "missing")).toBe(false);
  });

  it("refetches after invalidation", async () => {
    const rpc = fakeRpc();

    await queryClient.fetchQuery(projectTriggersQueryOptions("p1", rpc));
    await invalidateProjectTriggers("p1");
    await queryClient.fetchQuery(projectTriggersQueryOptions("p1", rpc));

    expect(rpc.call.mock.calls.filter(([m]) => m === "triggers.listProject")).toHaveLength(2);
  });

  it.each([
    ["createAgentTrigger", (r: ProjectRpcClient) => createAgentTrigger("p1", r, "agent-1", {} as never), "triggers.create"],
    ["updateAgentTrigger", (r: ProjectRpcClient) => updateAgentTrigger("p1", r, "agent-1", "t1", {}), "triggers.update"],
    ["deleteAgentTrigger", (r: ProjectRpcClient) => deleteAgentTrigger("p1", r, "agent-1", "t1"), "triggers.delete"],
    ["resetAgentTriggerBinding", (r: ProjectRpcClient) => resetAgentTriggerBinding("p1", r, "agent-1", "t1"), "triggers.resetBinding"],
  ] as const)("%s invalidates the cache after writing", async (_name, run, method) => {
    const rpc = fakeRpc();

    await queryClient.fetchQuery(projectTriggersQueryOptions("p1", rpc));
    await run(rpc);
    await queryClient.fetchQuery(projectTriggersQueryOptions("p1", rpc));

    expect(rpc.call.mock.calls.filter(([m]) => m === method)).toHaveLength(1);
    expect(rpc.call.mock.calls.filter(([m]) => m === "triggers.listProject")).toHaveLength(2);
  });

  it("keeps per-project lists isolated", async () => {
    const rpcA = fakeRpc();
    const rpcB = createMockProjectRpc({
      "triggers.listProject": () => ({ ok: true, triggers: [] }),
    });

    const a = await queryClient.fetchQuery(projectTriggersQueryOptions("p1", rpcA));
    const b = await queryClient.fetchQuery(projectTriggersQueryOptions("p2", rpcB));

    expect(a.triggers).toHaveLength(2);
    expect(b.triggers).toEqual([]);
  });

  it("returns false and skips fetching in useAgentHasEnabledTrigger when disabled, even with cached triggers", async () => {
    const rpc = fakeRpc();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);

    const disabledHook = renderHook(
      () => useAgentHasEnabledTrigger("p1", rpc, "agent-1", false),
      { wrapper },
    );
    expect(disabledHook.result.current).toBe(false);
    expect(rpc.call).not.toHaveBeenCalled();
    disabledHook.unmount();

    queryClient.setQueryData(projectQueryKeys.triggers("p1"), { ok: true, triggers: TRIGGERS });

    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useAgentHasEnabledTrigger("p1", rpc, "agent-1", enabled),
      { wrapper, initialProps: { enabled: false } },
    );
    expect(result.current).toBe(false);
    expect(rpc.call).not.toHaveBeenCalled();

    rerender({ enabled: true });
    await waitFor(() => {
      expect(result.current).toBe(true);
    });
  });
});
