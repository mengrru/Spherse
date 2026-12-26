import { act, render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { useNavigate } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { HostBridgeProvider } from "../../context/host-bridge-context";
import { useAppStore } from "../../stores/app-store";
import { useSettingsStore } from "../../stores/settings-store";
import { createMockHostBridge } from "../../test/host-bridge";
import { registerSdkIframe, unregisterSdkIframe } from "../iframe-registry";
import { useEventBridge } from "./use-event-bridge";

const busHandlers = new Map<string, (type: string, payload: unknown) => void>();

vi.mock("../../hooks/useBusSubscription", () => ({
  useBusSubscription: vi.fn((_projectId: string, channel: string, handler: (type: string, payload: unknown) => void) => {
    busHandlers.set(channel, handler);
  }),
}));

function subscribeNavigate(
  source: { postMessage: ReturnType<typeof vi.fn> },
  subscriptionId: string,
): void {
  window.dispatchEvent(new MessageEvent("message", {
    data: { type: "spherse:event-subscribe", subscriptionId, event: "navigate" },
    origin: "null",
    source: source as unknown as MessageEventSource,
  }));
}

function Harness({ projectId = "p1" }: { projectId?: string }) {
  useEventBridge(projectId);
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => navigate(`/project/${projectId}/chat/s1`)}>chat</button>
      <button onClick={() => navigate(`/project/${projectId}`)}>home</button>
    </>
  );
}

describe("useEventBridge navigate", () => {
  it("preserves subscriptions across rerenders and clears them only when projectId changes", () => {
    const sourceA = { postMessage: vi.fn() };
    const sourceB = { postMessage: vi.fn() };
    registerSdkIframe(sourceA as unknown as MessageEventSource, { projectId: "p1" });
    registerSdkIframe(sourceB as unknown as MessageEventSource, { projectId: "p1" });
    try {
      const view = render(
        <MemoryRouter initialEntries={["/project/p1"]}>
          <Harness projectId="p1" />
        </MemoryRouter>,
      );

      subscribeNavigate(sourceA, "s1");
      expect(sourceA.postMessage).toHaveBeenCalledWith({
        type: "spherse:event",
        event: "navigate",
        subscriptionId: "s1",
        payload: { kind: "welcome" },
      }, "*");

      fireEvent.click(screen.getByText("chat"));
      expect(sourceA.postMessage).toHaveBeenCalledWith({
        type: "spherse:event",
        event: "navigate",
        subscriptionId: "s1",
        payload: { kind: "chat", sessionId: "s1" },
      }, "*");

      view.rerender(
        <MemoryRouter initialEntries={["/project/p1/chat/s1"]}>
          <Harness projectId="p1" />
        </MemoryRouter>,
      );

      subscribeNavigate(sourceB, "s2");
      expect(sourceB.postMessage).toHaveBeenCalledWith({
        type: "spherse:event",
        event: "navigate",
        subscriptionId: "s2",
        payload: { kind: "chat", sessionId: "s1" },
      }, "*");

      fireEvent.click(screen.getByText("home"));
      expect(sourceA.postMessage).toHaveBeenCalledTimes(3);
      expect(sourceA.postMessage).toHaveBeenLastCalledWith({
        type: "spherse:event",
        event: "navigate",
        subscriptionId: "s1",
        payload: { kind: "welcome" },
      }, "*");
      expect(sourceB.postMessage).toHaveBeenCalledWith({
        type: "spherse:event",
        event: "navigate",
        subscriptionId: "s2",
        payload: { kind: "welcome" },
      }, "*");

      view.rerender(
        <MemoryRouter initialEntries={["/project/p2"]}>
          <Harness projectId="p2" />
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByText("chat"));
      expect(sourceA.postMessage).toHaveBeenCalledTimes(3);
      expect(sourceB.postMessage).toHaveBeenCalledTimes(2);
    } finally {
      unregisterSdkIframe(sourceA as unknown as MessageEventSource);
      unregisterSdkIframe(sourceB as unknown as MessageEventSource);
    }
  });

  it("bridges host:change (sticky + live), session:update, agent:update, and prefix file:update", () => {
    vi.useFakeTimers();
    busHandlers.clear();
    useSettingsStore.setState({ locale: "zh-CN", theme: "light" });
    useAppStore.setState({
      projects: new Map([["p1", { id: "p1", path: "/p1", name: "Alpha", lastOpened: "2026-01-01" }]]),
    });
    const source = { postMessage: vi.fn() };
    registerSdkIframe(source as unknown as MessageEventSource, {
      projectId: "p1",
      container: "home",
      sandboxOrigin: null,
    });
    const bridge = createMockHostBridge({ surface: "desktop" });

    try {
      render(
        <HostBridgeProvider bridge={bridge}>
          <MemoryRouter initialEntries={["/project/p1"]}>
            <Harness projectId="p1" />
          </MemoryRouter>
        </HostBridgeProvider>,
      );

      for (const [subId, event, filter] of [
        ["h1", "host:change", undefined],
        ["s1", "session:update", undefined],
        ["a1", "agent:update", undefined],
        ["f1", "file:update", { prefix: "notes" }],
      ] as const) {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: { type: "spherse:event-subscribe", subscriptionId: subId, event, filter },
            origin: "null",
            source: source as unknown as MessageEventSource,
          }),
        );
      }

      expect(source.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "spherse:event",
          event: "host:change",
          subscriptionId: "h1",
          payload: expect.objectContaining({
            container: "home",
            colorScheme: "light",
            project: { id: "p1", name: "Alpha" },
          }),
        }),
        "*",
      );

      act(() => {
        useSettingsStore.setState({ theme: "dark" });
      });
      expect(source.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "host:change",
          subscriptionId: "h1",
          payload: expect.objectContaining({ colorScheme: "dark" }),
        }),
        "*",
      );

      busHandlers.get("session")?.("session_updated", {
        agentId: "ag1",
        sessionId: "se1",
        action: "created",
      });
      expect(source.postMessage).toHaveBeenCalledWith(
        {
          type: "spherse:event",
          event: "session:update",
          subscriptionId: "s1",
          payload: { agentId: "ag1", sessionId: "se1", action: "created" },
        },
        "*",
      );

      busHandlers.get("agent")?.("agent_updated", { agentId: "ag1", action: "updated" });
      expect(source.postMessage).toHaveBeenCalledWith(
        {
          type: "spherse:event",
          event: "agent:update",
          subscriptionId: "a1",
          payload: { agentId: "ag1", action: "updated" },
        },
        "*",
      );

      busHandlers.get("fs-watch")?.("change", { eventType: "change", path: "notes/todo.md" });
      vi.advanceTimersByTime(350);
      expect(source.postMessage).toHaveBeenCalledWith(
        {
          type: "spherse:event",
          event: "file:update",
          subscriptionId: "f1",
          payload: { path: "notes/todo.md" },
        },
        "*",
      );
    } finally {
      vi.useRealTimers();
      unregisterSdkIframe(source as unknown as MessageEventSource);
    }
  });

  it("cancels pending debounced file:update events and re-seeds navigate when projectId changes", () => {
    vi.useFakeTimers();
    busHandlers.clear();
    const sourceP2 = { postMessage: vi.fn() };
    registerSdkIframe(sourceP2 as unknown as MessageEventSource, {
      projectId: "p2",
      container: "home",
      sandboxOrigin: null,
    });
    try {
      const view = render(
        <MemoryRouter initialEntries={["/project/p1"]}>
          <Harness projectId="p1" />
        </MemoryRouter>,
      );

      busHandlers.get("fs-watch")?.("change", { eventType: "change", path: "notes/from-p1.md" });

      view.rerender(
        <MemoryRouter initialEntries={["/project/p1"]}>
          <Harness projectId="p2" />
        </MemoryRouter>,
      );

      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            type: "spherse:event-subscribe",
            subscriptionId: "f-p2",
            event: "file:update",
            filter: { prefix: "" },
          },
          origin: "null",
          source: sourceP2 as unknown as MessageEventSource,
        }),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            type: "spherse:event-subscribe",
            subscriptionId: "n-p2",
            event: "navigate",
          },
          origin: "null",
          source: sourceP2 as unknown as MessageEventSource,
        }),
      );

      vi.advanceTimersByTime(350);

      expect(sourceP2.postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ event: "file:update" }),
        expect.anything(),
      );
      expect(sourceP2.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "spherse:event",
          event: "navigate",
          subscriptionId: "n-p2",
          payload: { kind: "welcome" },
        }),
        "*",
      );
    } finally {
      vi.useRealTimers();
      unregisterSdkIframe(sourceP2 as unknown as MessageEventSource);
    }
  });
});
