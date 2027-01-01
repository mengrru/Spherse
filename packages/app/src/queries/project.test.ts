import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { RpcErrorCode } from "@spherse/contracts";
import { RpcCallError } from "@spherse/rpc";
import { createMockProjectRpc } from "../test/rpc";
import {
  clearProjectQueries,
  createProjectSession,
  deleteProjectAgent,
  deleteProjectSession,
  fetchProjectSessionCatalog,
  getCachedSession,
  loadMoreProjectSessions,
  refreshProjectAgentProfile,
  removeProjectAgentProfile,
  renameProjectSession,
  ensureProjectSession,
  updateProjectAgent,
  useProjectSession,
} from "./project";
import { queryClient } from "./client";
import { projectQueryKeys } from "./keys";
import { useAgentThemeStore } from "../stores/agent-theme-store";
import type { AgentProfile, SessionInfo } from "../lib/types";

function agentProfile(id: string, quickLinks: string[] = []): AgentProfile {
  return {
    id,
    name: `Agent ${id}`,
    slug: id,
    quickLinks,
    systemPrompt: "",
    filePath: `.spherse/agents/${id}/agent.md`,
  };
}

function session(id: string): SessionInfo {
  return {
    id,
    agentId: "agent-1",
    createdAt: 1,
    updatedAt: 1,
    status: "active",
  };
}

describe("project queries", () => {
  beforeEach(() => {
    queryClient.clear();
    useAgentThemeStore.setState({ byProject: {} });
  });

  it("caches created and renamed sessions", async () => {
    const renamed = { ...session("session-1"), title: "Renamed" };
    const rpc = createMockProjectRpc({
      "sessions.create": () => ({ sessionId: "session-1" }),
      "sessions.rename": () => renamed,
    });

    const created = await createProjectSession("project-1", rpc, "agent-1", undefined, "Title");
    expect(getCachedSession("project-1", "session-1")?.title).toBe("Title");

    await renameProjectSession("project-1", rpc, created, "Renamed");
    expect(getCachedSession("project-1", "session-1")?.title).toBe("Renamed");
  });

  it("fetches the catalog with a single project-level call and maps byAgent into paging", async () => {
    const rpc = createMockProjectRpc({
      "sessions.listProject": () => ({
        ok: true,
        sessions: [session("session-1"), session("session-2")],
        byAgent: {
          "agent-1": { hasMore: true, loaded: 2 },
          "agent-2": { hasMore: false, loaded: 0 },
        },
      }),
    });

    const catalog = await fetchProjectSessionCatalog("project-1", rpc);

    expect(rpc.call).toHaveBeenCalledTimes(1);
    expect(rpc.call).toHaveBeenCalledWith("sessions.listProject", { perPage: 10 });
    expect(catalog.sessions.map((item) => item.id)).toEqual(["session-1", "session-2"]);
    expect(catalog.paging["agent-1"]).toEqual({ hasMore: true, offset: 2, loadingMore: false });
  });

  it("omits agents without sessions from the paging map", async () => {
    const rpc = createMockProjectRpc({
      "sessions.listProject": () => ({
        ok: true,
        sessions: [session("session-1")],
        byAgent: { "agent-1": { hasMore: false, loaded: 1 } },
      }),
    });

    const catalog = await fetchProjectSessionCatalog("project-1", rpc);

    expect(catalog.paging).toEqual({ "agent-1": { hasMore: false, offset: 1, loadingMore: false } });
  });

  it("preserves optimistic sessions that carry an unsent initial message", async () => {
    queryClient.setQueryData(projectQueryKeys.sessions("project-1"), {
      sessions: [session("session-optimistic")],
      paging: {},
    });
    const { clearPendingInitialMessage, setPendingInitialMessage } = await import(
      "../lib/pending-initial-messages"
    );
    setPendingInitialMessage("project-1", "session-optimistic", "hello");
    const rpc = createMockProjectRpc({
      "sessions.listProject": () => ({
        ok: true,
        sessions: [session("session-1")],
        byAgent: { "agent-1": { hasMore: false, loaded: 1 } },
      }),
    });

    const catalog = await fetchProjectSessionCatalog("project-1", rpc);

    const ids = catalog.sessions.map((item) => item.id);
    expect(ids).toContain("session-optimistic");
    expect(ids).toContain("session-1");
    clearPendingInitialMessage("project-1", "session-optimistic");
  });

  it("loads and deduplicates another session page", async () => {
    queryClient.setQueryData(projectQueryKeys.sessions("project-1"), {
      sessions: [session("session-1")],
      paging: { "agent-1": { hasMore: true, offset: 1, loadingMore: false } },
    });
    const rpc = createMockProjectRpc({
      "sessions.listByAgent": () => ({
        items: [session("session-1"), session("session-2")],
        hasMore: false,
      }),
    });

    await loadMoreProjectSessions("project-1", rpc, "agent-1");

    expect(getCachedSession("project-1", "session-2")?.id).toBe("session-2");
    expect(rpc.call).toHaveBeenCalledWith("sessions.listByAgent", {
      agentId: "agent-1",
      limit: 10,
      offset: 1,
    });
  });

  it("resets loadingMore and keeps paging intact when loading another page fails", async () => {
    queryClient.setQueryData(projectQueryKeys.sessions("project-1"), {
      sessions: [session("session-1")],
      paging: { "agent-1": { hasMore: true, offset: 1, loadingMore: false } },
    });
    const rpc = createMockProjectRpc({
      "sessions.listByAgent": () => Promise.reject(new Error("network down")),
    });

    await loadMoreProjectSessions("project-1", rpc, "agent-1");

    expect(
      queryClient.getQueryData<{ paging: Record<string, { hasMore: boolean; offset: number; loadingMore: boolean }> }>(
        projectQueryKeys.sessions("project-1"),
      )?.paging["agent-1"],
    ).toEqual({ hasMore: true, offset: 1, loadingMore: false });
  });

  it("deletes a provided session without relying on a paginated lookup", async () => {
    const target = session("session-20");
    const rpc = createMockProjectRpc({
      "sessions.delete": () => ({ ok: true }),
    });
    queryClient.setQueryData(projectQueryKeys.sessions("project-1"), {
      sessions: [target],
      paging: { "agent-1": { hasMore: true, offset: 20, loadingMore: false } },
    });

    await deleteProjectSession("project-1", rpc, target);

    expect(rpc.call).toHaveBeenCalledWith("sessions.delete", {
      agentId: "agent-1",
      sessionId: "session-20",
    });
    expect(queryClient.getQueryData<{ paging: Record<string, { offset: number }> }>(
      projectQueryKeys.sessions("project-1"),
    )?.paging["agent-1"].offset).toBe(19);
  });

  it("removes only the closed project cache", () => {
    queryClient.setQueryData(projectQueryKeys.agents("project-1"), []);
    queryClient.setQueryData(projectQueryKeys.agents("project-2"), []);

    clearProjectQueries("project-1");

    expect(queryClient.getQueryData(projectQueryKeys.agents("project-1"))).toBeUndefined();
    expect(queryClient.getQueryData(projectQueryKeys.agents("project-2"))).toEqual([]);
  });

  it("does not recreate project cache when a mutation resolves after close", async () => {
    let resolveCreate!: (value: { sessionId: string }) => void;
    const rpc = createMockProjectRpc({
      "sessions.create": () =>
        new Promise<{ sessionId: string }>((resolve) => {
          resolveCreate = resolve;
        }),
    });

    const create = createProjectSession("project-1", rpc, "agent-1");
    clearProjectQueries("project-1");
    resolveCreate({ sessionId: "session-late" });
    await create;

    expect(queryClient.getQueryData(projectQueryKeys.sessions("project-1"))).toBeUndefined();
    expect(queryClient.getQueryData(projectQueryKeys.session("project-1", "session-late"))).toBeUndefined();
  });

  it("does not treat transient session lookup failures as not found", async () => {
    const target = session("session-1");
    queryClient.setQueryData(projectQueryKeys.sessions("project-1"), {
      sessions: [target],
      paging: { "agent-1": { hasMore: false, offset: 1, loadingMore: false } },
    });
    const rpc = createMockProjectRpc({
      "sessions.get": () => Promise.reject(new RpcCallError("unavailable", RpcErrorCode.InternalError)),
    });

    await expect(ensureProjectSession("project-1", rpc, target.id)).rejects.toThrow("unavailable");
  });

  it("finds an uncached session via a single project-level lookup", async () => {
    const target = { ...session("session-deep"), agentId: "agent-9" };
    const rpc = createMockProjectRpc({
      "sessions.listProject": () => ({
        ok: true,
        sessions: [target],
        byAgent: { "agent-9": { hasMore: false, loaded: 1 } },
      }),
      "sessions.get": () => target,
    });

    const found = await ensureProjectSession("project-1", rpc, "session-deep");

    expect(found?.id).toBe("session-deep");
    expect(rpc.call).toHaveBeenCalledWith("sessions.listProject", { perPage: 100 });
  });

  it("returns null when the project-level lookup cannot find the session", async () => {
    const rpc = createMockProjectRpc({
      "sessions.listProject": () => ({
        ok: true,
        sessions: [],
        byAgent: {},
      }),
      "agents.list": () => [],
    });

    const found = await ensureProjectSession("project-1", rpc, "session-missing");

    expect(found).toBeNull();
  });

  it("falls back to per-agent probes when the session lives beyond the first 100", async () => {
    const target = { ...session("session-deep"), agentId: "agent-9" };
    const rpc = createMockProjectRpc({
      "sessions.listProject": () => ({
        ok: true,
        sessions: [],
        byAgent: {},
      }),
      "agents.list": () => [
        { id: "agent-1", name: "A1", slug: "a1", memoryEnabled: false },
        { id: "agent-9", name: "A9", slug: "a9", memoryEnabled: false },
      ],
      "sessions.get": ({ agentId }) =>
        agentId === "agent-9"
          ? Promise.resolve(target)
          : Promise.reject(new RpcCallError("not found", RpcErrorCode.AppNotFound)),
    });

    const found = await ensureProjectSession("project-1", rpc, "session-deep");

    expect(found?.id).toBe("session-deep");
    expect(rpc.call.mock.calls.filter(([m]) => m === "sessions.get")).toHaveLength(2);
  });

  it("useProjectSession serves cached session immediately via placeholderData and reconciles with server", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cached = { ...session("session-1"), title: "Cached" };
    qc.setQueryData(projectQueryKeys.sessions("project-1"), {
      sessions: [cached],
      paging: {},
    });

    let resolveGet!: (value: SessionInfo) => void;
    const rpc = createMockProjectRpc({
      "sessions.get": () =>
        new Promise<SessionInfo>((resolve) => {
          resolveGet = resolve;
        }),
      "sessions.listProject": () => ({ ok: true, sessions: [], byAgent: {} }),
      "agents.list": () => [],
    });

    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);

    const { result, rerender } = renderHook(
      ({ sid }: { sid: string | null }) => useProjectSession("project-1", rpc, sid),
      { initialProps: { sid: "session-1" as string | null }, wrapper },
    );

    expect(result.current.data).toEqual(cached);
    expect(result.current.isPlaceholderData).toBe(true);

    resolveGet({ ...cached, title: "Verified" });
    await waitFor(() => expect(result.current.isPlaceholderData).toBe(false));
    expect(result.current.data?.title).toBe("Verified");

    rerender({ sid: null });
    expect(result.current.data).toBeUndefined();
  });

  it("useProjectSession reconciles a cached session to null when server returns AppNotFound", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cached = { ...session("session-gone"), title: "Gone" };
    qc.setQueryData(projectQueryKeys.sessions("project-1"), {
      sessions: [cached],
      paging: {},
    });

    const rpc = createMockProjectRpc({
      "sessions.get": () => Promise.reject(new RpcCallError("not found", RpcErrorCode.AppNotFound)),
      "sessions.listProject": () => ({ ok: true, sessions: [], byAgent: {} }),
      "agents.list": () => [],
    });

    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);

    const { result } = renderHook(() => useProjectSession("project-1", rpc, "session-gone"), {
      wrapper,
    });

    expect(result.current.data).toEqual(cached);
    await waitFor(() => expect(result.current.isPlaceholderData).toBe(false));
    expect(result.current.isSuccess).toBe(true);
    expect(result.current.data).toBeNull();
  });

  it("ignores late updateProjectAgent and deleteProjectAgent theme bumps after project close", async () => {
    useAgentThemeStore.setState({ byProject: {} });
    queryClient.setQueryData(projectQueryKeys.agents("project-1"), [
      { id: "a1", slug: "writer", name: "Writer" },
    ]);

    let resolveUpdate!: () => void;
    let resolveDelete!: () => void;
    const rpc = createMockProjectRpc({
      "agents.update": () =>
        new Promise((resolve) => {
          resolveUpdate = () => resolve({ ok: true, id: "a1", slug: "writer" } as never);
        }),
      "agents.delete": () =>
        new Promise((resolve) => {
          resolveDelete = () => resolve({ ok: true });
        }),
    });

    const updatePromise = updateProjectAgent("project-1", rpc, "a1", "content", "body{}");
    const deletePromise = deleteProjectAgent("project-1", rpc, "a1");

    clearProjectQueries("project-1");
    useAgentThemeStore.getState().clearProject("project-1");

    resolveUpdate();
    resolveDelete();
    await Promise.all([updatePromise, deletePromise]);

    expect(useAgentThemeStore.getState().byProject["project-1"]).toBeUndefined();
  });

  it("refreshProjectAgentProfile invalidates one agent profile or all profiles by prefix without touching agents list or other projects", async () => {
    queryClient.setQueryData(projectQueryKeys.agents("project-1"), []);
    queryClient.setQueryData(projectQueryKeys.agent("project-1", "a1"), agentProfile("a1", ["a.md"]));
    queryClient.setQueryData(projectQueryKeys.agent("project-1", "a2"), agentProfile("a2", ["b.md"]));
    queryClient.setQueryData(projectQueryKeys.agent("project-2", "a1"), agentProfile("a1", ["c.md"]));

    await refreshProjectAgentProfile("project-1", "a1");

    expect(queryClient.getQueryState(projectQueryKeys.agent("project-1", "a1"))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(projectQueryKeys.agent("project-1", "a2"))?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(projectQueryKeys.agents("project-1"))?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(projectQueryKeys.agent("project-2", "a1"))?.isInvalidated).toBe(false);

    await refreshProjectAgentProfile("project-1");

    expect(queryClient.getQueryState(projectQueryKeys.agent("project-1", "a2"))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(projectQueryKeys.agents("project-1"))?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(projectQueryKeys.agent("project-2", "a1"))?.isInvalidated).toBe(false);
  });

  it("removeProjectAgentProfile removes one agent profile or all profiles by prefix while isolating other projects", () => {
    queryClient.setQueryData(projectQueryKeys.agents("project-1"), []);
    queryClient.setQueryData(projectQueryKeys.agent("project-1", "a1"), agentProfile("a1"));
    queryClient.setQueryData(projectQueryKeys.agent("project-1", "a2"), agentProfile("a2"));
    queryClient.setQueryData(projectQueryKeys.agent("project-2", "a1"), agentProfile("a1"));

    removeProjectAgentProfile("project-1", "a1");

    expect(queryClient.getQueryData(projectQueryKeys.agent("project-1", "a1"))).toBeUndefined();
    expect(queryClient.getQueryData(projectQueryKeys.agent("project-1", "a2"))).toBeDefined();
    expect(queryClient.getQueryData(projectQueryKeys.agents("project-1"))).toEqual([]);
    expect(queryClient.getQueryData(projectQueryKeys.agent("project-2", "a1"))).toBeDefined();

    removeProjectAgentProfile("project-1");

    expect(queryClient.getQueryData(projectQueryKeys.agent("project-1", "a2"))).toBeUndefined();
    expect(queryClient.getQueryData(projectQueryKeys.agents("project-1"))).toEqual([]);
    expect(queryClient.getQueryData(projectQueryKeys.agent("project-2", "a1"))).toBeDefined();
  });

  it("updateProjectAgent invalidates and deleteProjectAgent removes the target agent profile cache", async () => {
    queryClient.setQueryData(projectQueryKeys.agents("project-1"), [
      { id: "a1", slug: "a1", name: "Agent a1", memoryEnabled: false },
    ]);
    queryClient.setQueryData(projectQueryKeys.agent("project-1", "a1"), agentProfile("a1", ["old.md"]));
    queryClient.setQueryData(projectQueryKeys.agent("project-1", "a2"), agentProfile("a2", ["keep.md"]));

    const rpc = createMockProjectRpc({
      "agents.update": () => ({ ok: true, id: "a1" }),
      "agents.delete": () => ({ ok: true }),
    });

    await updateProjectAgent("project-1", rpc, "a1", "updated");

    expect(queryClient.getQueryState(projectQueryKeys.agents("project-1"))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(projectQueryKeys.agent("project-1", "a1"))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(projectQueryKeys.agent("project-1", "a2"))?.isInvalidated).toBe(false);

    await deleteProjectAgent("project-1", rpc, "a1");

    expect(queryClient.getQueryData(projectQueryKeys.agent("project-1", "a1"))).toBeUndefined();
    expect(queryClient.getQueryData(projectQueryKeys.agent("project-1", "a2"))).toBeDefined();
  });
});
