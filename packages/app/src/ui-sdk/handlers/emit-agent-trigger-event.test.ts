import { createElement, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionCapabilitiesResponse } from "@spherse/contracts";
import { HostBridgeProvider } from "../../context/host-bridge-context";
import { ProjectProvider } from "../../context/project-context";
import { queryClient as singletonQueryClient } from "../../queries/client";
import { connectionQueryKeys } from "../../queries/keys";
import { useBusStore } from "../../stores/bus-store";
import { createMockHostBridge } from "../../test/host-bridge";
import { createTestQueryClient } from "../../test/render";
import { dispatchAction } from "../registry";
import type { ActionContext } from "../types";
import { useDispatchAction } from "../use-dispatch-action";
import { useSpherseMessageListener } from "../use-spherse-message-listener";
import "./emit-agent-trigger-event";

const emitAgentTriggerEvent = vi.fn();

vi.mock("../../lib/use-connection", () => ({
  useApiClient: () => ({ baseUrl: "http://localhost:53972", accessToken: null }),
  useConnection: () => ({ baseUrl: "http://localhost:53972", accessToken: null }),
}));

function makeCtx(overrides: Partial<ActionContext> = {}): ActionContext {
  return {
    navigate: vi.fn(),
    projectId: "p1",
    client: null,
    featureEnv: { surface: "desktop", viewport: "wide", pointer: "fine" },
    openExternal: vi.fn(async () => {}),
    ...overrides,
  };
}

beforeEach(() => {
  emitAgentTriggerEvent.mockReset();
  useBusStore.setState({ emitAgentTriggerEvent });
});

afterEach(() => {
  singletonQueryClient.removeQueries({ queryKey: connectionQueryKeys.capabilities() });
});

describe("emitAgentTriggerEvent action and UI SDK runtime capability wiring", () => {
  it("skips emitting when agent-trigger is disabled by runtimeCapabilities", async () => {
    await dispatchAction(
      "emitAgentTriggerEvent",
      { eventName: "daily", payload: "1" },
      makeCtx({
        featureEnv: {
          surface: "desktop",
          viewport: "wide",
          pointer: "fine",
          runtimeCapabilities: new Set(),
        },
      }),
    );
    expect(emitAgentTriggerEvent).not.toHaveBeenCalled();

    await dispatchAction(
      "emitAgentTriggerEvent",
      { eventName: "daily", payload: "1" },
      makeCtx({
        featureEnv: {
          surface: "desktop",
          viewport: "wide",
          pointer: "fine",
          runtimeCapabilities: new Set(["triggers.listProject"]),
        },
      }),
    );
    expect(emitAgentTriggerEvent).toHaveBeenCalledWith("p1", "daily", "1");
  });

  it("feeds QueryClientContext capabilities through useDispatchAction and fails open without provider", async () => {
    singletonQueryClient.setQueryData<ConnectionCapabilitiesResponse>(
      connectionQueryKeys.capabilities(),
      {
        app: [],
        projects: [{ projectId: "p1", methods: [] }],
      },
    );

    const bridge = createMockHostBridge({ surface: "desktop" });
    const noQueryWrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        MemoryRouter,
        null,
        createElement(HostBridgeProvider, {
          bridge,
          children: createElement(ProjectProvider, { projectId: "p1", projectRoot: "/tmp/p1", children }),
        }),
      );

    const withoutQc = renderHook(() => useDispatchAction(), { wrapper: noQueryWrapper });
    await act(async () => {
      await withoutQc.result.current("emitAgentTriggerEvent", { eventName: "from-no-qc" });
    });
    expect(emitAgentTriggerEvent).toHaveBeenCalledWith("p1", "from-no-qc", undefined);

    emitAgentTriggerEvent.mockClear();
    const testQc = createTestQueryClient();
    testQc.setQueryData<ConnectionCapabilitiesResponse>(connectionQueryKeys.capabilities(), {
      app: [],
      projects: [{ projectId: "p1", methods: [] }],
    });
    const withQueryWrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        QueryClientProvider,
        { client: testQc },
        createElement(
          MemoryRouter,
          null,
          createElement(HostBridgeProvider, {
            bridge,
            children: createElement(ProjectProvider, { projectId: "p1", projectRoot: "/tmp/p1", children }),
          }),
        ),
      );

    const withQc = renderHook(() => useDispatchAction(), { wrapper: withQueryWrapper });
    await act(async () => {
      await withQc.result.current("emitAgentTriggerEvent", { eventName: "blocked" });
    });
    expect(emitAgentTriggerEvent).not.toHaveBeenCalled();
  });

  it("feeds QueryClientContext capabilities through useSpherseMessageListener", () => {
    const bridge = createMockHostBridge({ surface: "desktop" });
    const testQc = createTestQueryClient();
    testQc.setQueryData<ConnectionCapabilitiesResponse>(connectionQueryKeys.capabilities(), {
      app: [],
      projects: [{ projectId: "p1", methods: [] }],
    });

    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        QueryClientProvider,
        { client: testQc },
        createElement(
          MemoryRouter,
          null,
          createElement(HostBridgeProvider, { bridge, children }),
        ),
      );

    const fakeClient = { baseUrl: "http://localhost:53972" } as never;
    const { unmount } = renderHook(() => useSpherseMessageListener("p1", fakeClient), { wrapper });

    window.dispatchEvent(
      new MessageEvent("message", {
        origin: window.location.origin,
        data: {
          type: "spherse:action",
          action: "emitAgentTriggerEvent",
          params: { eventName: "blocked-msg" },
        },
      }),
    );
    expect(emitAgentTriggerEvent).not.toHaveBeenCalled();

    testQc.setQueryData<ConnectionCapabilitiesResponse>(connectionQueryKeys.capabilities(), {
      app: [],
      projects: [{ projectId: "p1", methods: ["triggers.listProject"] }],
    });

    window.dispatchEvent(
      new MessageEvent("message", {
        origin: window.location.origin,
        data: {
          type: "spherse:action",
          action: "emitAgentTriggerEvent",
          params: { eventName: "allowed-msg" },
        },
      }),
    );
    expect(emitAgentTriggerEvent).toHaveBeenCalledWith("p1", "allowed-msg", undefined);

    unmount();
  });
});
