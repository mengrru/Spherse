import { cleanup, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_FLOATING_PANELS } from "@spherse/contracts";
import type { FloatingPanelConfig } from "../../../lib/types";
import { queryClient as globalQueryClient } from "../../../queries/client";
import { createTestQueryClient, renderWithProviders } from "../../../test/render";
import { createMockProjectRpc, type MockProjectRpcHandlers } from "../../../test/rpc";
import { useFloatingPanelsStore } from "../../floating-panels/store";
import { FloatingPanelsSettingsDialog } from "./index";

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: toastMocks,
}));

function createStatefulRpc(
  initialPanels: FloatingPanelConfig[],
  fileTree: string[] = [],
  overrides: MockProjectRpcHandlers = {},
) {
  let panels = [...initialPanels];
  let seq = 1;
  const addFloatingPanel = vi.fn(async (input: { path: string; name?: string; hidden?: boolean }) => {
    const panel: FloatingPanelConfig = {
      id: `fp-new-${seq++}`,
      path: input.path,
      ...(input.name ? { name: input.name } : {}),
      ...(input.hidden ? { hidden: true } : {}),
    };
    panels = [...panels, panel];
    return { ok: true as const, panel, panels: [...panels] };
  });
  const updateFloatingPanel = vi.fn(
    async ({ id, ...patch }: { id: string; path?: string; name?: string | null; hidden?: boolean }) => {
      panels = panels.map((p) => {
        if (p.id !== id) return p;
        const nextName = patch.name === undefined ? p.name : patch.name ?? undefined;
        const nextHidden = patch.hidden === undefined ? p.hidden : patch.hidden || undefined;
        return {
          id: p.id,
          path: patch.path ?? p.path,
          ...(nextName ? { name: nextName } : {}),
          ...(nextHidden ? { hidden: true } : {}),
        };
      });
      const panel = panels.find((p) => p.id === id)!;
      return { ok: true as const, panel, panels: [...panels] };
    },
  );
  const removeFloatingPanel = vi.fn(async ({ id }: { id: string }) => {
    const removed = panels.find((p) => p.id === id)!;
    panels = panels.filter((p) => p.id !== id);
    return { ok: true as const, removed, panels: [...panels] };
  });
  const rpc = createMockProjectRpc({
    "content.fileTree": vi.fn(async () => fileTree),
    "settings.getFloatingPanels": vi.fn(async () => ({ ok: true as const, panels: [...panels] })),
    "settings.addFloatingPanel": addFloatingPanel,
    "settings.updateFloatingPanel": updateFloatingPanel,
    "settings.removeFloatingPanel": removeFloatingPanel,
    ...overrides,
  });
  return { rpc, addFloatingPanel, updateFloatingPanel, removeFloatingPanel };
}

describe("FloatingPanelsSettingsDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    globalQueryClient.clear();
    localStorage.clear();
    useFloatingPanelsStore.setState({ layoutsByProject: {}, zOrderByProject: {} });
  });

  afterEach(() => {
    cleanup();
    globalQueryClient.clear();
    localStorage.clear();
  });

  it("adds, toggles hidden, edits, resets layout, and deletes panels", async () => {
    const user = userEvent.setup();
    const { rpc, addFloatingPanel, updateFloatingPanel, removeFloatingPanel } = createStatefulRpc(
      [{ id: "fp1", path: "widgets/clock.html", name: "Clock" }],
      ["widgets/clock.html", "widgets/notes.html", "readme.md"],
    );
    useFloatingPanelsStore.getState().setPosition("p1", "fp1", { x: 50, y: 60 }, { width: 320, height: 240 });

    renderWithProviders(
      <FloatingPanelsSettingsDialog
        projectId="p1"
        rpc={rpc}
        open={true}
        onOpenChange={() => {}}
      />,
      { locale: "en", queryClient: globalQueryClient },
    );

    expect(await screen.findByText("Clock")).toBeInTheDocument();
    expect(screen.getByText(`1 / ${MAX_FLOATING_PANELS}`)).toBeInTheDocument();

    const pathInput = screen.getByLabelText("HTML File Path");
    const nameInput = screen.getByLabelText("Name (optional)");

    await user.type(pathInput, "invalid.md");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(toastMocks.error).toHaveBeenCalled();
    expect(addFloatingPanel).not.toHaveBeenCalled();

    await user.clear(pathInput);
    await user.type(pathInput, "notes");
    const suggestion = await screen.findByRole("button", { name: "widgets/notes.html" });
    await user.click(suggestion);
    await user.type(nameInput, "Notes");
    await user.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() => {
      expect(addFloatingPanel).toHaveBeenCalledWith({
        path: "widgets/notes.html",
        name: "Notes",
      });
    });
    expect(await screen.findByText("Notes")).toBeInTheDocument();

    const editButtons = screen.getAllByRole("button", { name: "Edit" });
    await user.click(editButtons[0]);
    const editPathInputs = screen.getAllByLabelText("HTML File Path");
    const editNameInputs = screen.getAllByLabelText("Name (optional)");
    await user.clear(editPathInputs[1]);
    await user.type(editPathInputs[1], "widgets/clock-v2.html");
    await user.clear(editNameInputs[1]);
    await user.type(editNameInputs[1], "Clock V2");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(updateFloatingPanel).toHaveBeenCalledWith({
        id: "fp1",
        path: "widgets/clock-v2.html",
        name: "Clock V2",
      });
    });
    expect(await screen.findByText("Clock V2")).toBeInTheDocument();

    const hideButtons = screen.getAllByRole("button", { name: "Hide" });
    await user.click(hideButtons[0]);
    await waitFor(() => {
      expect(updateFloatingPanel).toHaveBeenCalledWith({ id: "fp1", hidden: true });
    });

    const resetButtons = screen.getAllByRole("button", { name: "Reset position & size" });
    await user.click(resetButtons[0]);
    expect(useFloatingPanelsStore.getState().layoutsByProject.p1?.fp1).toBeUndefined();

    const deleteButtons = screen.getAllByRole("button", { name: "Delete" });
    await user.click(deleteButtons[0]);
    await waitFor(() => {
      expect(removeFloatingPanel).toHaveBeenCalledWith({ id: "fp1" });
    });
  });

  it("blocks adding when the 20 panel limit is reached", async () => {
    const fullPanels: FloatingPanelConfig[] = Array.from({ length: MAX_FLOATING_PANELS }, (_, i) => ({
      id: `fp-${i}`,
      path: `widgets/p${i}.html`,
    }));
    const { rpc } = createStatefulRpc(fullPanels);

    renderWithProviders(
      <FloatingPanelsSettingsDialog
        projectId="p1"
        rpc={rpc}
        open={true}
        onOpenChange={() => {}}
      />,
      { locale: "en", queryClient: createTestQueryClient() },
    );

    expect(
      await screen.findByText(`Limit reached (maximum ${MAX_FLOATING_PANELS} floating panels)`),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    expect(screen.getByLabelText("HTML File Path")).toBeDisabled();
  });

  it("shows error state and disables add form when loading panels fails", async () => {
    const { rpc } = createStatefulRpc([], [], {
      "settings.getFloatingPanels": vi.fn().mockRejectedValue(new Error("rpc offline")),
    });

    renderWithProviders(
      <FloatingPanelsSettingsDialog
        projectId="p1"
        rpc={rpc}
        open={true}
        onOpenChange={() => {}}
      />,
      { locale: "en", queryClient: createTestQueryClient() },
    );

    expect(await screen.findByText("Failed to load floating panels: rpc offline")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    expect(screen.getByLabelText("HTML File Path")).toBeDisabled();
  });
});
