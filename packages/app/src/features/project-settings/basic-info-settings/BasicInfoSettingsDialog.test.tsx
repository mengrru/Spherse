import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { MAX_PROJECT_NAME_LENGTH } from "@spherse/contracts";
import { createMockHostBridge } from "../../../test/host-bridge";
import { createTestQueryClient, renderWithProviders } from "../../../test/render";
import { createMockProjectRpc } from "../../../test/rpc";
import { useAppStore } from "../../../stores/app-store";
import { queryClient } from "../../../queries/client";
import { BasicInfoSettingsDialog } from "./index";

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: toastMocks,
}));

describe("BasicInfoSettingsDialog", () => {
  beforeEach(() => {
    toastMocks.success.mockClear();
    toastMocks.error.mockClear();
    queryClient.clear();
    useAppStore.setState({
      projects: new Map([
        [
          "p1",
          {
            id: "p1",
            path: "/Users/alice/spaces/alpha",
            name: "Alpha",
            lastOpened: "2026-01-01T00:00:00.000Z",
          },
        ],
      ]),
      activeProjectId: "p1",
    } as never);
  });

  afterEach(() => {
    queryClient.clear();
    useAppStore.setState({ projects: new Map(), activeProjectId: null } as never);
  });

  it("loads current space name, validates input, saves via RPC, and syncs app-store", async () => {
    const user = userEvent.setup();
    const updateBasicInfo = vi.fn(async ({ name }: { name: string }) => ({ ok: true as const, name }));
    const rpc = createMockProjectRpc({
      "settings.getBasicInfo": vi.fn(async () => ({ ok: true as const, name: "Alpha" })),
      "settings.updateBasicInfo": updateBasicInfo,
    });
    const onOpenChange = vi.fn();

    renderWithProviders(
      <BasicInfoSettingsDialog projectId="p1" rpc={rpc} open={true} onOpenChange={onOpenChange} />,
      {
        bridge: createMockHostBridge({ surface: "desktop" }),
        queryClient: createTestQueryClient(),
        locale: "en",
      },
    );

    const input = await screen.findByLabelText("Space Name");
    await waitFor(() => expect(input).toHaveValue("Alpha"));
    const saveButton = screen.getByRole("button", { name: "Save" });
    expect(saveButton).toBeDisabled();

    await user.clear(input);
    expect(screen.getByRole("alert")).toHaveTextContent("Space name cannot be empty");
    expect(saveButton).toBeDisabled();

    await user.type(input, "a".repeat(MAX_PROJECT_NAME_LENGTH + 1));
    expect(screen.getByRole("alert")).toHaveTextContent(
      `Space name must be ${MAX_PROJECT_NAME_LENGTH} characters or fewer`,
    );
    expect(saveButton).toBeDisabled();

    await user.clear(input);
    await user.type(input, "  🚀 New World  ");
    expect(saveButton).toBeEnabled();
    await user.click(saveButton);

    await waitFor(() => expect(updateBasicInfo).toHaveBeenCalledWith({ name: "🚀 New World" }));
    expect(useAppStore.getState().projects.get("p1")?.name).toBe("🚀 New World");
    expect(toastMocks.success).toHaveBeenCalledWith("Basic info saved");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("shows read-only local path with copy and open-folder actions on desktop", async () => {
    const user = userEvent.setup();
    const openProjectFolder = vi.fn(async () => {});
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const rpc = createMockProjectRpc({
      "settings.getBasicInfo": vi.fn(async () => ({ ok: true as const, name: "Alpha" })),
    });
    const baseBridge = createMockHostBridge({ surface: "desktop" });
    const bridge = createMockHostBridge({
      surface: "desktop",
      desktopProject: {
        ...baseBridge.desktopProject!,
        openProjectFolder,
      },
    });

    renderWithProviders(
      <BasicInfoSettingsDialog projectId="p1" rpc={rpc} open={true} onOpenChange={() => {}} />,
      {
        bridge,
        queryClient: createTestQueryClient(),
        locale: "en",
      },
    );

    expect(await screen.findByText("/Users/alice/spaces/alpha")).toBeInTheDocument();
    expect(screen.getByText("Changing the name does not rename the local folder.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Copy Path" }));
    expect(writeText).toHaveBeenCalledWith("/Users/alice/spaces/alpha");
    expect(toastMocks.success).toHaveBeenCalledWith("Path copied to clipboard");

    await user.click(screen.getByRole("button", { name: "Open Folder" }));
    expect(openProjectFolder).toHaveBeenCalledWith("/Users/alice/spaces/alpha");
  });

  it.each(["browser", "web"] as const)(
    "hides local path section on %s surface",
    async (surface) => {
      const rpc = createMockProjectRpc({
        "settings.getBasicInfo": vi.fn(async () => ({ ok: true as const, name: "Alpha" })),
      });

      renderWithProviders(
        <BasicInfoSettingsDialog projectId="p1" rpc={rpc} open={true} onOpenChange={() => {}} />,
        {
          bridge: createMockHostBridge({ surface }),
          queryClient: createTestQueryClient(),
          locale: "en",
        },
      );

      await waitFor(() => expect(screen.getByLabelText("Space Name")).toHaveValue("Alpha"));
      expect(screen.queryByText("Local Path")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Open Folder" })).not.toBeInTheDocument();
    },
  );

  it("submits on Enter and surfaces load and save failure toasts", async () => {
    const user = userEvent.setup();
    const updateBasicInfo = vi
      .fn()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValueOnce({ ok: true as const, name: "Saved By Enter" });
    const rpc = createMockProjectRpc({
      "settings.getBasicInfo": vi.fn(async () => ({ ok: true as const, name: "Alpha" })),
      "settings.updateBasicInfo": updateBasicInfo,
    });
    const onOpenChange = vi.fn();

    renderWithProviders(
      <BasicInfoSettingsDialog projectId="p1" rpc={rpc} open={true} onOpenChange={onOpenChange} />,
      {
        bridge: createMockHostBridge({ surface: "browser" }),
        queryClient: createTestQueryClient(),
        locale: "en",
      },
    );

    const input = await screen.findByLabelText("Space Name");
    await waitFor(() => expect(input).toHaveValue("Alpha"));
    await user.clear(input);
    await user.type(input, "Saved By Enter{Enter}");

    await waitFor(() => expect(toastMocks.error).toHaveBeenCalledWith("Save failed: disk full"));
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    await user.keyboard("{Enter}");
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith("Basic info saved"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("surfaces load failure toast when settings.getBasicInfo rejects", async () => {
    const rpc = createMockProjectRpc({
      "settings.getBasicInfo": vi.fn(async () => {
        throw new Error("rpc unavailable");
      }),
    });

    renderWithProviders(
      <BasicInfoSettingsDialog projectId="p1" rpc={rpc} open={true} onOpenChange={() => {}} />,
      {
        bridge: createMockHostBridge({ surface: "browser" }),
        queryClient: createTestQueryClient(),
        locale: "en",
      },
    );

    await waitFor(() =>
      expect(toastMocks.error).toHaveBeenCalledWith("Failed to load basic info: rpc unavailable"),
    );
  });
});
