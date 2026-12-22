import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectRpcClient } from "../../lib/rpc/typed";
import type { FloatingPanelConfig } from "../../lib/types";
import { usePreviewTicketStore } from "../../stores/preview-ticket-store";
import { stubMatchMedia, type MatchMediaController } from "../../test/match-media";
import { createTestQueryClient, renderWithProviders } from "../../test/render";
import {
  createMockProjectRpc,
  createMockResourceClient,
  type MockProjectRpcHandlers,
} from "../../test/rpc";
import { FloatingPanelsManager } from "./FloatingPanelsManager";
import { useFloatingPanelsStore } from "./store";

const mockRpcRef = vi.hoisted(() => ({ current: null as ProjectRpcClient | null }));
const mockResources = createMockResourceClient({
  getPreviewUrl: vi.fn(
    (filePath: string) => `http://localhost:53972/api/projects/p1/preview/__ticket/t1/${filePath}`,
  ),
});

vi.mock("../../lib/use-connection", () => ({
  useProjectRpc: () => mockRpcRef.current,
  useResourceClient: () => mockResources,
}));

vi.mock("../../hooks/useBusSubscription", () => ({
  useBusSubscription: () => {},
}));

function createRpc(
  panels: FloatingPanelConfig[],
  overrides: MockProjectRpcHandlers = {},
) {
  return createMockProjectRpc({
    "settings.getFloatingPanels": vi.fn().mockResolvedValue({ ok: true, panels }),
    "settings.updateFloatingPanel": vi.fn().mockImplementation(async ({ id, ...patch }: { id: string; hidden?: boolean }) => {
      const updated = panels.map((p) => (p.id === id ? { ...p, ...patch } : p));
      return { ok: true, panel: updated.find((p) => p.id === id)!, panels: updated };
    }),
    "content.stat": vi.fn().mockResolvedValue({ isDirectory: false, size: 120, mtimeMs: 1 }),
    ...overrides,
  });
}

describe("FloatingPanelsManager", () => {
  let media: MatchMediaController;

  beforeEach(() => {
    media = stubMatchMedia();
    localStorage.clear();
    useFloatingPanelsStore.setState({ layoutsByProject: {}, zOrderByProject: {} });
    usePreviewTicketStore.getState().setTicket("p1", {
      baseUrl: "http://localhost:53972",
      ticket: "t1",
      expiresAt: Date.now() + 60_000,
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    media.restore();
    localStorage.clear();
    usePreviewTicketStore.getState().clearProject("p1");
    vi.restoreAllMocks();
  });

  it("renders only visible panels and reveals desktop chrome on hover after 250ms", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rpc = createRpc([
      { id: "fp1", path: "widgets/clock.html", name: "Clock" },
      { id: "fp2", path: "widgets/secret.html", hidden: true },
    ]);
    mockRpcRef.current = rpc;

    renderWithProviders(<FloatingPanelsManager />, {
      locale: "en",
      queryClient: createTestQueryClient(),
    });

    await waitFor(() => {
      expect(screen.getByTitle("Clock")).toBeInTheDocument();
    });
    expect(document.querySelector('[data-floating-panel-id="fp2"]')).toBeNull();

    const panelRoot = document.querySelector('[data-floating-panel-id="fp1"]') as HTMLElement;
    expect(panelRoot.dataset.chromeVisible).toBe("false");

    fireEvent.pointerEnter(panelRoot, { pointerType: "mouse" });
    expect(panelRoot.dataset.chromeVisible).toBe("false");

    act(() => {
      vi.advanceTimersByTime(260);
    });
    expect(panelRoot.dataset.chromeVisible).toBe("true");

    const hideBtn = screen.getByRole("button", { name: "Hide" });
    fireEvent.click(hideBtn);

    await waitFor(() => {
      expect(rpc.call).toHaveBeenCalledWith("settings.updateFloatingPanel", { id: "fp1", hidden: true });
    });

    const refreshBtn = screen.getByRole("button", { name: "Refresh" });
    fireEvent.mouseDown(refreshBtn);
    fireEvent.click(refreshBtn);
    fireEvent.pointerLeave(panelRoot, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(220);
    });
    expect(panelRoot.dataset.chromeVisible).toBe("false");
  });

  it("uses tap-shield on coarse pointers, keeps chrome open on self iframe focus, and collapses on outside tap", async () => {
    media.setPointer("coarse");

    const rpc = createRpc([{ id: "fp1", path: "widgets/clock.html", name: "Clock" }]);
    mockRpcRef.current = rpc;

    renderWithProviders(<FloatingPanelsManager />, {
      locale: "en",
      queryClient: createTestQueryClient(),
    });

    const tapShield = await screen.findByRole("button", {
      name: "Tap to show floating panel controls: Clock",
    });
    expect(tapShield).toBeInTheDocument();

    fireEvent.click(tapShield);
    expect(
      screen.queryByRole("button", { name: "Tap to show floating panel controls: Clock" }),
    ).not.toBeInTheDocument();

    const iframe = await screen.findByTitle("Clock");
    Object.defineProperty(document, "activeElement", {
      value: iframe,
      configurable: true,
    });
    fireEvent(window, new Event("blur"));
    expect(
      screen.queryByRole("button", { name: "Tap to show floating panel controls: Clock" }),
    ).not.toBeInTheDocument();

    Object.defineProperty(document, "activeElement", {
      value: document.body,
      configurable: true,
    });
    fireEvent.pointerDown(document.body);
    expect(
      await screen.findByRole("button", { name: "Tap to show floating panel controls: Clock" }),
    ).toBeInTheDocument();
  });

  it("shows error fallback with Retry and Hide when file stat fails", async () => {
    const stat = vi
      .fn()
      .mockRejectedValueOnce(new Error("not found"))
      .mockResolvedValueOnce({ isDirectory: false, size: 50, mtimeMs: 2 });
    const rpc = createRpc([{ id: "fp1", path: "widgets/missing.html", name: "Missing" }], { "content.stat": stat });
    mockRpcRef.current = rpc;

    renderWithProviders(<FloatingPanelsManager />, {
      locale: "en",
      queryClient: createTestQueryClient(),
    });

    expect(await screen.findByText("Failed to load floating panel")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(screen.getByTitle("Missing")).toBeInTheDocument();
    });
  });

  it("uses panel defaultSize and defaultPosition initially and restores them after resetLayout", async () => {
    const rpc = createRpc([
      {
        id: "fp-qs",
        path: "quick-start/floating-assistant.html",
        name: "Assistant",
        defaultSize: { width: 256, height: 148 },
        defaultPosition: { anchor: "top-left", offsetX: 14, offsetY: 28 },
      },
    ]);
    mockRpcRef.current = rpc;

    renderWithProviders(<FloatingPanelsManager />, {
      locale: "en",
      queryClient: createTestQueryClient(),
    });

    await waitFor(() => {
      expect(screen.getByTitle("Assistant")).toBeInTheDocument();
    });
    expect((screen.getByTitle("Assistant") as HTMLIFrameElement).style.colorScheme).toBe("light");

    const panelRoot = document.querySelector('[data-floating-panel-id="fp-qs"]') as HTMLElement;
    expect(panelRoot.style.width).toBe("256px");
    expect(panelRoot.style.height).toBe("148px");
    expect(panelRoot.style.left).toBe("14px");
    expect(panelRoot.style.top).toBe("28px");

    act(() => {
      useFloatingPanelsStore
        .getState()
        .setSize("p1", "fp-qs", { width: 400, height: 300 }, { x: 120, y: 150 });
    });
    expect(panelRoot.style.width).toBe("400px");
    expect(panelRoot.style.left).toBe("120px");

    act(() => {
      useFloatingPanelsStore.getState().resetLayout("p1", "fp-qs");
    });
    expect(panelRoot.style.width).toBe("256px");
    expect(panelRoot.style.height).toBe("148px");
    expect(panelRoot.style.left).toBe("14px");
    expect(panelRoot.style.top).toBe("28px");
  });
});
