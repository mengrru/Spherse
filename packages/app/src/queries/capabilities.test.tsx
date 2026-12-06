import { StrictMode } from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionCapabilitiesResponse } from "@spherse/contracts";
import { HostBridgeProvider } from "../context/host-bridge-context";
import { ProjectProvider } from "../context/project-context";
import { ConnectionCapabilitiesBridge } from "../layouts/ConnectionCapabilitiesBridge";
import { useFeature } from "../lib/use-feature";
import { useAppStore } from "../stores/app-store";
import { useBusStore } from "../stores/bus-store";
import { createMockHostBridge } from "../test/host-bridge";
import { createTestQueryClient } from "../test/render";
import { installFakeRpc } from "../test/rpc";
import {
  hasProjectCapabilities,
  resolveRuntimeCapabilities,
  setConnectionCapabilities,
} from "./capabilities";
import { connectionQueryKeys } from "./keys";

vi.mock("../lib/rpc/shared", async (importOriginal) =>
  (await import("../test/rpc")).mockSharedRpcClient(importOriginal),
);

function flushMicrotasks() {
  return act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function capabilityCalls(transport: { sent: Array<{ type: string; id?: number; method?: string }> }) {
  return transport.sent.filter((f) => f.type === "call" && f.method === "connection.capabilities");
}

function makeProject(id: string) {
  return { id, path: `/tmp/${id}`, name: id, lastOpened: "2026-12-06T00:00:00.000Z" };
}

beforeEach(() => {
  useAppStore.setState({
    connection: { baseUrl: "", accessToken: null },
    projects: new Map(),
    activeProjectId: null,
    initializing: false,
  });
  useBusStore.setState({ status: "idle", resumedAt: null });
});

afterEach(() => {
  cleanup();
  useAppStore.setState({
    connection: { baseUrl: "", accessToken: null },
    projects: new Map(),
    activeProjectId: null,
    initializing: false,
  });
  useBusStore.setState({ status: "idle", resumedAt: null });
});

describe("resolveRuntimeCapabilities", () => {
  const sample: ConnectionCapabilitiesResponse = {
    app: ["connection.capabilities", "skills.listMarketplace", "marketplace.prompts"],
    projects: [
      { projectId: "p1", methods: ["triggers.listProject", "skills.installMarketplace"] },
    ],
  };

  it("returns null when capabilities have not loaded", () => {
    expect(resolveRuntimeCapabilities(undefined, null)).toBeNull();
    expect(resolveRuntimeCapabilities(undefined, "p1")).toBeNull();
  });

  it("returns app-level methods outside a project context", () => {
    const caps = resolveRuntimeCapabilities(sample, null);
    expect(caps).not.toBeNull();
    expect(caps!.has("marketplace.prompts")).toBe(true);
    expect(caps!.has("triggers.listProject")).toBe(false);
  });

  it("merges app and project methods when the project is present in the snapshot", () => {
    const caps = resolveRuntimeCapabilities(sample, "p1");
    expect(caps).not.toBeNull();
    expect(caps!.has("skills.listMarketplace")).toBe(true);
    expect(caps!.has("skills.installMarketplace")).toBe(true);
    expect(caps!.has("triggers.listProject")).toBe(true);
    expect(caps!.has("agents.getMemoryConfig")).toBe(false);
    expect(resolveRuntimeCapabilities(sample, "p1")).toBe(caps);
  });

  it("fails open (null) when a newly opened project is not yet in the snapshot", () => {
    expect(hasProjectCapabilities(sample, "p2")).toBe(false);
    expect(resolveRuntimeCapabilities(sample, "p2")).toBeNull();
  });
});

describe("ConnectionCapabilitiesBridge", () => {
  it("fetches connection.capabilities over real RpcClient and updates useFeature reactively", async () => {
    const rpc = installFakeRpc();
    await rpc.client.connect();
    const queryClient = createTestQueryClient();
    const bridge = createMockHostBridge({ surface: "desktop" });

    useAppStore.setState({
      connection: { baseUrl: "http://localhost:53972", accessToken: "tok" },
      projects: new Map([["p1", makeProject("p1")]]),
      activeProjectId: "p1",
    });

    const observed: Array<{ trigger: boolean; memory: boolean }> = [];
    function Probe() {
      const trigger = useFeature("agent-trigger");
      const memory = useFeature("agent-memory");
      observed.push({ trigger, memory });
      return null;
    }

    render(
      <QueryClientProvider client={queryClient}>
        <HostBridgeProvider bridge={bridge}>
          <ProjectProvider projectId="p1" projectRoot="/tmp/p1">
            <Probe />
          </ProjectProvider>
          <ConnectionCapabilitiesBridge />
        </HostBridgeProvider>
      </QueryClientProvider>,
    );
    await flushMicrotasks();

    const calls = capabilityCalls(rpc.transport);
    expect(calls).toHaveLength(1);
    expect(observed.at(-1)).toEqual({ trigger: true, memory: true });

    act(() => {
      rpc.transport.emit({
        type: "result",
        id: calls[0].id!,
        ok: true,
        data: {
          app: ["connection.capabilities"],
          projects: [{ projectId: "p1", methods: ["agents.getMemoryConfig"] }],
        },
      });
    });

    await waitFor(() => {
      expect(observed.at(-1)).toEqual({ trigger: false, memory: true });
    });

    act(() => {
      useAppStore.setState({
        connection: { baseUrl: "", accessToken: null },
      });
    });

    await waitFor(() => {
      expect(observed.at(-1)).toEqual({ trigger: true, memory: true });
    });

    act(() => {
      useAppStore.setState({
        connection: { baseUrl: "http://localhost:53972", accessToken: "tok-2" },
      });
    });
    await flushMicrotasks();

    const reconnectCalls = capabilityCalls(rpc.transport);
    expect(reconnectCalls).toHaveLength(2);

    act(() => {
      rpc.transport.emit({
        type: "result",
        id: reconnectCalls[1].id!,
        ok: true,
        data: {
          app: ["connection.capabilities"],
          projects: [{ projectId: "p1", methods: ["triggers.listProject"] }],
        },
      });
    });

    await waitFor(() => {
      expect(observed.at(-1)).toEqual({ trigger: true, memory: false });
    });
  });

  it("populates capabilities cleanly under React StrictMode double-invoke", async () => {
    const rpc = installFakeRpc();
    await rpc.client.connect();
    const queryClient = createTestQueryClient();
    const bridge = createMockHostBridge({ surface: "desktop" });

    useAppStore.setState({
      connection: { baseUrl: "http://localhost:53972", accessToken: "tok" },
      projects: new Map([["p1", makeProject("p1")]]),
      activeProjectId: "p1",
    });

    const observed: boolean[] = [];
    function Probe() {
      observed.push(useFeature("agent-trigger"));
      return null;
    }

    render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <HostBridgeProvider bridge={bridge}>
            <ProjectProvider projectId="p1" projectRoot="/tmp/p1">
              <Probe />
            </ProjectProvider>
            <ConnectionCapabilitiesBridge />
          </HostBridgeProvider>
        </QueryClientProvider>
      </StrictMode>,
    );
    await flushMicrotasks();

    const calls = capabilityCalls(rpc.transport);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    const latestId = calls.at(-1)!.id!;

    act(() => {
      rpc.transport.emit({
        type: "result",
        id: latestId,
        ok: true,
        data: {
          app: ["connection.capabilities"],
          projects: [{ projectId: "p1", methods: [] }],
        },
      });
    });

    await waitFor(() => {
      expect(observed.at(-1)).toBe(false);
    });
  });

  it("refreshes on project changes and discards out-of-order stale responses", async () => {
    const rpc = installFakeRpc();
    await rpc.client.connect();
    const queryClient = createTestQueryClient();

    useAppStore.setState({
      connection: { baseUrl: "http://localhost:53972", accessToken: null },
      projects: new Map([["p1", makeProject("p1")]]),
      activeProjectId: "p1",
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ConnectionCapabilitiesBridge />
      </QueryClientProvider>,
    );
    await flushMicrotasks();

    expect(capabilityCalls(rpc.transport)).toHaveLength(1);
    const firstId = capabilityCalls(rpc.transport)[0].id!;

    act(() => {
      useAppStore.setState({
        projects: new Map([
          ["p1", makeProject("p1")],
          ["p2", makeProject("p2")],
        ]),
        activeProjectId: "p2",
      });
    });
    await flushMicrotasks();

    expect(capabilityCalls(rpc.transport)).toHaveLength(2);
    const secondId = capabilityCalls(rpc.transport)[1].id!;

    act(() => {
      rpc.transport.emit({
        type: "result",
        id: secondId,
        ok: true,
        data: {
          app: ["connection.capabilities"],
          projects: [
            { projectId: "p1", methods: ["triggers.listProject"] },
            { projectId: "p2", methods: ["agents.getMemoryConfig"] },
          ],
        },
      });
    });
    await flushMicrotasks();

    act(() => {
      rpc.transport.emit({
        type: "result",
        id: firstId,
        ok: true,
        data: {
          app: ["stale"],
          projects: [{ projectId: "p1", methods: [] }],
        },
      });
    });
    await flushMicrotasks();

    const cached = queryClient.getQueryData<ConnectionCapabilitiesResponse>(
      connectionQueryKeys.capabilities(),
    );
    expect(cached?.app).toEqual(["connection.capabilities"]);
    expect(cached?.projects).toHaveLength(2);
  });

  it("clears cache on disconnect and prevents late in-flight responses from writing back", async () => {
    const rpc = installFakeRpc();
    await rpc.client.connect();
    const queryClient = createTestQueryClient();

    useAppStore.setState({
      connection: { baseUrl: "http://server-a", accessToken: null },
      projects: new Map([["p1", makeProject("p1")]]),
      activeProjectId: "p1",
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ConnectionCapabilitiesBridge />
      </QueryClientProvider>,
    );
    await flushMicrotasks();

    const firstId = capabilityCalls(rpc.transport)[0].id!;

    act(() => {
      useAppStore.setState({
        connection: { baseUrl: "", accessToken: null },
      });
    });
    await flushMicrotasks();

    act(() => {
      rpc.transport.emit({
        type: "result",
        id: firstId,
        ok: true,
        data: { app: ["leaked"], projects: [] },
      });
    });
    await flushMicrotasks();

    expect(queryClient.getQueryData(connectionQueryKeys.capabilities())).toBeUndefined();
  });

  it("skips duplicate fetch on initial bus connect and refreshes on subsequent reconnect", async () => {
    const rpc = installFakeRpc();
    await rpc.client.connect();
    const queryClient = createTestQueryClient();

    useAppStore.setState({
      connection: { baseUrl: "http://localhost:53972", accessToken: null },
      projects: new Map([["p1", makeProject("p1")]]),
      activeProjectId: "p1",
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ConnectionCapabilitiesBridge />
      </QueryClientProvider>,
    );
    await flushMicrotasks();

    expect(capabilityCalls(rpc.transport)).toHaveLength(1);

    act(() => {
      useBusStore.setState({ status: "open", resumedAt: 1000 });
    });
    await flushMicrotasks();
    expect(capabilityCalls(rpc.transport)).toHaveLength(1);

    act(() => {
      useBusStore.setState({ status: "open", resumedAt: 2000 });
    });
    await flushMicrotasks();
    expect(capabilityCalls(rpc.transport)).toHaveLength(2);
  });

  it("refetches when activeProjectId is missing from cached snapshot but does not spam legacy servers", async () => {
    const rpc = installFakeRpc();
    await rpc.client.connect();
    const queryClient = createTestQueryClient();

    useAppStore.setState({
      connection: { baseUrl: "http://localhost:53972", accessToken: null },
      projects: new Map([
        ["p1", makeProject("p1")],
        ["p2", makeProject("p2")],
      ]),
      activeProjectId: "p1",
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ConnectionCapabilitiesBridge />
      </QueryClientProvider>,
    );
    await flushMicrotasks();

    const firstId = capabilityCalls(rpc.transport)[0].id!;
    act(() => {
      rpc.transport.emit({
        type: "result",
        id: firstId,
        ok: false,
        error: { code: -32601, message: "Method not found" },
      });
    });
    await flushMicrotasks();

    act(() => {
      useAppStore.setState({ activeProjectId: "p2" });
    });
    await flushMicrotasks();
    expect(capabilityCalls(rpc.transport)).toHaveLength(1);

    act(() => {
      setConnectionCapabilities(queryClient, {
        app: ["connection.capabilities"],
        projects: [{ projectId: "p1", methods: [] }],
      });
      useAppStore.setState({ activeProjectId: "p1" });
    });
    await flushMicrotasks();
    expect(capabilityCalls(rpc.transport)).toHaveLength(1);

    act(() => {
      useAppStore.setState({ activeProjectId: "p2" });
    });
    await flushMicrotasks();
    expect(capabilityCalls(rpc.transport)).toHaveLength(2);
  });
});
