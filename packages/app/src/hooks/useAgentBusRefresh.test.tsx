import { createElement, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAgentBusRefresh } from "./useAgentBusRefresh";
import { queryClient } from "../queries/client";
import { projectQueryKeys } from "../queries/keys";
import { useProjectAgentProfile } from "../queries/project";
import {
  bumpBusResumedAt,
  connectMockBus,
  emitBusEvent,
  stubMockBusSocket,
  teardownMockBus,
} from "../test/bus";
import { createMockProjectRpc } from "../test/rpc";
import type { AgentProfile } from "../lib/types";

vi.mock("../lib/rpc/shared", async (importOriginal) =>
  (await import("../test/rpc")).mockSharedRpcClient(importOriginal));

function makeProfile(id: string, quickLinks: string[] = []): AgentProfile {
  return {
    id,
    name: `Agent ${id}`,
    slug: id,
    quickLinks,
    systemPrompt: "",
    filePath: `.spherse/agents/${id}/agent.md`,
  };
}

function queryWrapper({ children }: { children: ReactNode }) {
  return createElement(QueryClientProvider, { client: queryClient }, children);
}

beforeEach(() => {
  queryClient.clear();
  stubMockBusSocket();
});

afterEach(() => {
  cleanup();
  teardownMockBus();
  queryClient.clear();
  vi.restoreAllMocks();
});

describe("useAgentBusRefresh", () => {
  it("invalidates both agents list and the updated agent profile on agent_updated(updated)", async () => {
    const rpc = createMockProjectRpc({});
    renderHook(() => useAgentBusRefresh("p1", rpc));
    await connectMockBus();

    queryClient.setQueryData(projectQueryKeys.agents("p1"), []);
    queryClient.setQueryData(projectQueryKeys.agent("p1", "a1"), makeProfile("a1", ["old.md"]));
    queryClient.setQueryData(projectQueryKeys.agent("p1", "a2"), makeProfile("a2", ["stay.md"]));
    queryClient.setQueryData(projectQueryKeys.agent("p2", "a1"), makeProfile("a1", ["other.md"]));
    queryClient.setQueryData(projectQueryKeys.sessions("p1"), { sessions: [], paging: {} });

    emitBusEvent({
      channel: "agent",
      projectId: "p1",
      type: "agent_updated",
      payload: { agentId: "a1", action: "updated" },
    });

    await waitFor(() => {
      expect(queryClient.getQueryState(projectQueryKeys.agents("p1"))?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(projectQueryKeys.agent("p1", "a1"))?.isInvalidated).toBe(true);
    });
    expect(queryClient.getQueryState(projectQueryKeys.agent("p1", "a2"))?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(projectQueryKeys.agent("p2", "a1"))?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(projectQueryKeys.sessions("p1"))?.isInvalidated).toBe(false);
  });

  it("invalidates all project agent profiles by prefix when agent_updated payload lacks agentId", async () => {
    const rpc = createMockProjectRpc({});
    renderHook(() => useAgentBusRefresh("p1", rpc));
    await connectMockBus();

    queryClient.setQueryData(projectQueryKeys.agents("p1"), []);
    queryClient.setQueryData(projectQueryKeys.agent("p1", "a1"), makeProfile("a1"));
    queryClient.setQueryData(projectQueryKeys.agent("p1", "a2"), makeProfile("a2"));
    queryClient.setQueryData(projectQueryKeys.agent("p2", "a1"), makeProfile("a1"));

    emitBusEvent({
      channel: "agent",
      projectId: "p1",
      type: "agent_updated",
      payload: { action: "updated" },
    });

    await waitFor(() => {
      expect(queryClient.getQueryState(projectQueryKeys.agents("p1"))?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(projectQueryKeys.agent("p1", "a1"))?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(projectQueryKeys.agent("p1", "a2"))?.isInvalidated).toBe(true);
    });
    expect(queryClient.getQueryState(projectQueryKeys.agent("p2", "a1"))?.isInvalidated).toBe(false);
  });

  it("handles empty or missing payload safely by invalidating all project agent profiles", async () => {
    const rpc = createMockProjectRpc({});
    renderHook(() => useAgentBusRefresh("p1", rpc));
    await connectMockBus();

    queryClient.setQueryData(projectQueryKeys.agent("p1", "a1"), makeProfile("a1"));
    queryClient.setQueryData(projectQueryKeys.agent("p1", "a2"), makeProfile("a2"));

    emitBusEvent({
      channel: "agent",
      projectId: "p1",
      type: "agent_updated",
      payload: undefined,
    });

    await waitFor(() => {
      expect(queryClient.getQueryState(projectQueryKeys.agent("p1", "a1"))?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(projectQueryKeys.agent("p1", "a2"))?.isInvalidated).toBe(true);
    });

    queryClient.setQueryData(projectQueryKeys.agent("p1", "a1"), makeProfile("a1"));
    queryClient.setQueryData(projectQueryKeys.agent("p1", "a2"), makeProfile("a2"));

    emitBusEvent({
      channel: "agent",
      projectId: "p1",
      type: "agent_updated",
      payload: { agentId: "", action: "updated" },
    });

    await waitFor(() => {
      expect(queryClient.getQueryState(projectQueryKeys.agent("p1", "a1"))?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(projectQueryKeys.agent("p1", "a2"))?.isInvalidated).toBe(true);
    });
  });

  it("removes the deleted agent profile and refreshes agents and sessions on agent_updated(deleted)", async () => {
    const rpc = createMockProjectRpc({});
    renderHook(() => useAgentBusRefresh("p1", rpc));
    await connectMockBus();

    queryClient.setQueryData(projectQueryKeys.agents("p1"), []);
    queryClient.setQueryData(projectQueryKeys.agent("p1", "a1"), makeProfile("a1"));
    queryClient.setQueryData(projectQueryKeys.agent("p1", "a2"), makeProfile("a2"));
    queryClient.setQueryData(projectQueryKeys.agent("p2", "a1"), makeProfile("a1"));
    queryClient.setQueryData(projectQueryKeys.sessions("p1"), { sessions: [], paging: {} });

    emitBusEvent({
      channel: "agent",
      projectId: "p1",
      type: "agent_updated",
      payload: { agentId: "a1", action: "deleted" },
    });

    expect(queryClient.getQueryData(projectQueryKeys.agent("p1", "a1"))).toBeUndefined();
    expect(queryClient.getQueryData(projectQueryKeys.agent("p1", "a2"))).toBeDefined();
    expect(queryClient.getQueryData(projectQueryKeys.agent("p2", "a1"))).toBeDefined();

    await waitFor(() => {
      expect(queryClient.getQueryState(projectQueryKeys.agents("p1"))?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(projectQueryKeys.sessions("p1"))?.isInvalidated).toBe(true);
    });
  });

  it("invalidates agent profiles by prefix without removing them when deleted payload lacks agentId", async () => {
    const rpc = createMockProjectRpc({});
    renderHook(() => useAgentBusRefresh("p1", rpc));
    await connectMockBus();

    queryClient.setQueryData(projectQueryKeys.agents("p1"), []);
    queryClient.setQueryData(projectQueryKeys.agent("p1", "a1"), makeProfile("a1"));
    queryClient.setQueryData(projectQueryKeys.sessions("p1"), { sessions: [], paging: {} });

    emitBusEvent({
      channel: "agent",
      projectId: "p1",
      type: "agent_updated",
      payload: { action: "deleted" },
    });

    await waitFor(() => {
      expect(queryClient.getQueryData(projectQueryKeys.agent("p1", "a1"))).toBeDefined();
      expect(queryClient.getQueryState(projectQueryKeys.agent("p1", "a1"))?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(projectQueryKeys.agents("p1"))?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(projectQueryKeys.sessions("p1"))?.isInvalidated).toBe(true);
    });
  });

  it("refreshes agents, target agent profile, and sessions on agent_updated(created)", async () => {
    const rpc = createMockProjectRpc({});
    renderHook(() => useAgentBusRefresh("p1", rpc));
    await connectMockBus();

    queryClient.setQueryData(projectQueryKeys.agents("p1"), []);
    queryClient.setQueryData(projectQueryKeys.agent("p1", "a1"), makeProfile("a1"));
    queryClient.setQueryData(projectQueryKeys.agent("p1", "a2"), makeProfile("a2"));
    queryClient.setQueryData(projectQueryKeys.sessions("p1"), { sessions: [], paging: {} });

    emitBusEvent({
      channel: "agent",
      projectId: "p1",
      type: "agent_updated",
      payload: { agentId: "a1", action: "created" },
    });

    await waitFor(() => {
      expect(queryClient.getQueryState(projectQueryKeys.agents("p1"))?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(projectQueryKeys.agent("p1", "a1"))?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(projectQueryKeys.sessions("p1"))?.isInvalidated).toBe(true);
    });
    expect(queryClient.getQueryState(projectQueryKeys.agent("p1", "a2"))?.isInvalidated).toBe(false);
  });

  it("invalidates all project agent profiles, agents list, and sessions on bus reconnect", async () => {
    const rpc = createMockProjectRpc({});
    renderHook(() => useAgentBusRefresh("p1", rpc));
    await connectMockBus();

    queryClient.setQueryData(projectQueryKeys.agents("p1"), []);
    queryClient.setQueryData(projectQueryKeys.agent("p1", "a1"), makeProfile("a1"));
    queryClient.setQueryData(projectQueryKeys.agent("p1", "a2"), makeProfile("a2"));
    queryClient.setQueryData(projectQueryKeys.agent("p2", "a1"), makeProfile("a1"));
    queryClient.setQueryData(projectQueryKeys.sessions("p1"), { sessions: [], paging: {} });

    bumpBusResumedAt();

    await waitFor(() => {
      expect(queryClient.getQueryState(projectQueryKeys.agents("p1"))?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(projectQueryKeys.agent("p1", "a1"))?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(projectQueryKeys.agent("p1", "a2"))?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(projectQueryKeys.sessions("p1"))?.isInvalidated).toBe(true);
    });
    expect(queryClient.getQueryState(projectQueryKeys.agent("p2", "a1"))?.isInvalidated).toBe(false);
  });

  it("ignores unrelated events and does nothing when rpc or projectId is missing", async () => {
    const rpc = createMockProjectRpc({});
    const { rerender } = renderHook(
      ({ pid, client }: { pid: string | undefined; client: typeof rpc | null }) =>
        useAgentBusRefresh(pid, client),
      { initialProps: { pid: "p1" as string | undefined, client: rpc as typeof rpc | null } },
    );
    await connectMockBus();

    queryClient.setQueryData(projectQueryKeys.agent("p1", "a1"), makeProfile("a1"));

    emitBusEvent({
      channel: "agent",
      projectId: "p1",
      type: "other_event",
      payload: { agentId: "a1", action: "updated" },
    });
    expect(queryClient.getQueryState(projectQueryKeys.agent("p1", "a1"))?.isInvalidated).toBe(false);

    rerender({ pid: "p1", client: null });
    emitBusEvent({
      channel: "agent",
      projectId: "p1",
      type: "agent_updated",
      payload: { agentId: "a1", action: "updated" },
    });
    bumpBusResumedAt();
    expect(queryClient.getQueryState(projectQueryKeys.agent("p1", "a1"))?.isInvalidated).toBe(false);

    rerender({ pid: undefined, client: rpc });
    bumpBusResumedAt();
    expect(queryClient.getQueryState(projectQueryKeys.agent("p1", "a1"))?.isInvalidated).toBe(false);
  });

  it("updates mounted useProjectAgentProfile quickLinks live and after unmount/remount despite staleTime Infinity", async () => {
    let quickLinks = ["notes/v1.md"];
    const rpc = createMockProjectRpc({
      "agents.get": ({ id }) => makeProfile(id, [...quickLinks]),
    });

    renderHook(() => useAgentBusRefresh("p1", rpc));
    await connectMockBus();

    const firstMount = renderHook(() => useProjectAgentProfile("p1", rpc, "a1"), {
      wrapper: queryWrapper,
    });

    await waitFor(() => expect(firstMount.result.current.data?.quickLinks).toEqual(["notes/v1.md"]));

    quickLinks = ["notes/v1.md", "notes/v2.md"];
    emitBusEvent({
      channel: "agent",
      projectId: "p1",
      type: "agent_updated",
      payload: { agentId: "a1", action: "updated" },
    });

    await waitFor(() =>
      expect(firstMount.result.current.data?.quickLinks).toEqual(["notes/v1.md", "notes/v2.md"]),
    );

    firstMount.unmount();

    quickLinks = ["notes/v3.md"];
    emitBusEvent({
      channel: "agent",
      projectId: "p1",
      type: "agent_updated",
      payload: { agentId: "a1", action: "updated" },
    });

    const secondMount = renderHook(() => useProjectAgentProfile("p1", rpc, "a1"), {
      wrapper: queryWrapper,
    });

    await waitFor(() => expect(secondMount.result.current.data?.quickLinks).toEqual(["notes/v3.md"]));

    quickLinks = ["notes/v4.md"];
    bumpBusResumedAt();

    await waitFor(() => expect(secondMount.result.current.data?.quickLinks).toEqual(["notes/v4.md"]));
  });

  it("removes deleted agent profile without triggering a refetch on a mounted hook", async () => {
    const rpc = createMockProjectRpc({
      "agents.get": ({ id }) => makeProfile(id, ["notes/v1.md"]),
    });

    renderHook(() => useAgentBusRefresh("p1", rpc));
    await connectMockBus();

    const profileHook = renderHook(() => useProjectAgentProfile("p1", rpc, "a1"), {
      wrapper: queryWrapper,
    });

    await waitFor(() => expect(profileHook.result.current.data?.quickLinks).toEqual(["notes/v1.md"]));
    expect(rpc.call).toHaveBeenCalledTimes(1);

    emitBusEvent({
      channel: "agent",
      projectId: "p1",
      type: "agent_updated",
      payload: { agentId: "a1", action: "deleted" },
    });

    await waitFor(() => expect(queryClient.getQueryData(projectQueryKeys.agent("p1", "a1"))).toBeUndefined());
    expect(rpc.call).toHaveBeenCalledTimes(1);
  });
});
