import { createElement, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostBridgeProvider } from "../../context/host-bridge-context";
import { ProjectProvider } from "../../context/project-context";
import {
  clearConnectionCapabilities,
  setConnectionCapabilities,
} from "../../queries/capabilities";
import { queryClient as singletonQueryClient } from "../../queries/client";
import { useBusStore } from "../../stores/bus-store";
import { createMockHostBridge } from "../../test/host-bridge";
import { createTestQueryClient } from "../../test/render";
import { createMockProjectRpc, createMockResourceClient } from "../../test/rpc";
import { dispatchAction } from "../registry";
import type { ActionContext } from "../types";
import { useDispatchAction } from "../use-dispatch-action";
import { useSpherseMessageListener } from "../use-spherse-message-listener";
import { registerSdkIframe, unregisterSdkIframe } from "../iframe-registry";
import "./emit-agent-trigger-event";

const originalEmitAgentTriggerEvent = useBusStore.getState().emitAgentTriggerEvent;
const emitAgentTriggerEvent = vi.fn();

vi.mock("../../lib/use-connection", () => ({
  useProjectRpc: () => createMockProjectRpc({}, "p1"),
  useResourceClient: () => createMockResourceClient(),
  useConnection: () => ({ baseUrl: "http://localhost:53972", accessToken: null }),
}));

function makeCtx(overrides: Partial<ActionContext> = {}): ActionContext {
  return {
    navigate: vi.fn(),
    projectId: "p1",
    rpc: null,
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
  useBusStore.setState({ emitAgentTriggerEvent: originalEmitAgentTriggerEvent });
  clearConnectionCapabilities(singletonQueryClient);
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

  it("feeds QueryClientContext capabilities through useDispatchAction and fails closed without provider", async () => {
    setConnectionCapabilities(singletonQueryClient, {
      app: [],
      projects: [{ projectId: "p1", methods: ["triggers.listProject"] }],
    });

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
    expect(emitAgentTriggerEvent).not.toHaveBeenCalled();

    emitAgentTriggerEvent.mockClear();
    const testQc = createTestQueryClient();
    setConnectionCapabilities(testQc, {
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

    setConnectionCapabilities(testQc, {
      app: [],
      projects: [{ projectId: "p1", methods: ["triggers.listProject"] }],
    });
    await act(async () => {
      await withQc.result.current("emitAgentTriggerEvent", { eventName: "allowed" });
    });
    expect(emitAgentTriggerEvent).toHaveBeenCalledWith("p1", "allowed", undefined);
  });

  it("feeds QueryClientContext capabilities through useSpherseMessageListener and fails closed without provider", () => {
    setConnectionCapabilities(singletonQueryClient, {
      app: [],
      projects: [{ projectId: "p1", methods: ["triggers.listProject"] }],
    });

    const bridge = createMockHostBridge({ surface: "desktop" });
    const fakeRpc = createMockProjectRpc({}, "p1");
    const fakeSource = {} as MessageEventSource;
    registerSdkIframe(fakeSource, { projectId: "p1" });

    try {
      const noQueryWrapper = ({ children }: { children: ReactNode }) =>
        createElement(
          MemoryRouter,
          null,
          createElement(HostBridgeProvider, { bridge, children }),
        );
      const withoutQc = renderHook(() => useSpherseMessageListener("p1", fakeRpc), {
        wrapper: noQueryWrapper,
      });

      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "null",
          source: fakeSource,
          data: {
            type: "spherse:action",
            action: "emitAgentTriggerEvent",
            params: { eventName: "from-no-qc-msg" },
          },
        }),
      );
      expect(emitAgentTriggerEvent).not.toHaveBeenCalled();
      withoutQc.unmount();

      emitAgentTriggerEvent.mockClear();
      const testQc = createTestQueryClient();
      setConnectionCapabilities(testQc, {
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

      const { unmount } = renderHook(() => useSpherseMessageListener("p1", fakeRpc), { wrapper });

      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "null",
          source: fakeSource,
          data: {
            type: "spherse:action",
            action: "emitAgentTriggerEvent",
            params: { eventName: "blocked-msg" },
          },
        }),
      );
      expect(emitAgentTriggerEvent).not.toHaveBeenCalled();

      setConnectionCapabilities(testQc, {
        app: [],
        projects: [{ projectId: "p1", methods: ["triggers.listProject"] }],
      });

      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "null",
          source: fakeSource,
          data: {
            type: "spherse:action",
            action: "emitAgentTriggerEvent",
            params: { eventName: "allowed-msg" },
          },
        }),
      );
      expect(emitAgentTriggerEvent).toHaveBeenCalledWith("p1", "allowed-msg", undefined);

      unmount();
    } finally {
      unregisterSdkIframe(fakeSource);
    }
  });
});
