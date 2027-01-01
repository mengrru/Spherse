import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@spherse/i18n/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_PROJECT_ZIP_BYTES, PROJECT_ZIP_ERROR_CODES } from "@spherse/contracts";
import { HostBridgeProvider } from "../../context/host-bridge-context";
import type { BrowserProjectHostApi, ProjectSessionHostApi, Surface } from "../../lib/host-bridge";
import { useAppStore } from "../../stores/app-store";
import { useAppUiStore } from "../../stores/app-ui-store";
import { createMockBrowserProjectApi, createMockHostBridge } from "../../test/host-bridge";
import { stubMatchMedia } from "../../test/match-media";
import { seedFullConnectionCapabilities } from "../../test/capabilities";
import { createTestQueryClient, renderWithProviders } from "../../test/render";
import { createMockGlobalRpc, createMockProjectRpc } from "../../test/rpc";
import { ProjectSwitcher } from "./ProjectSwitcher";
import { GlobalSearchDialog } from "../global-search";

const toastMocks = vi.hoisted(() => ({
  loading: vi.fn(() => "toast-id"),
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: toastMocks,
}));

const mockProjectRpc = createMockProjectRpc({
  "settings.getBasicInfo": vi.fn(async () => ({ ok: true as const, name: "Alpha" })),
  "settings.updateBasicInfo": vi.fn(async ({ name }) => ({ ok: true as const, name })),
  "settings.getSidePanel": vi.fn(async () => ({ ok: true as const, path: null })),
  "sessions.search": vi.fn(async () => ({ results: [] })),
  "content.fileTree": vi.fn(async () => []),
});

const mockGlobalRpc = createMockGlobalRpc({
  "marketplace.projects": vi.fn(async () => ({ schemaVersion: 1, generatedAt: "", projects: [] })),
});

vi.mock("../../lib/use-connection", () => ({
  useProjectRpc: () => mockProjectRpc,
  useGlobalRpc: () => mockGlobalRpc,
}));

function renderSwitcher(
  surface: Surface,
  overrides?: {
    restoreProjects?: ProjectSessionHostApi["restoreProjects"];
    exportProjectZip?: BrowserProjectHostApi["exportProjectZip"];
    importProjectZip?: BrowserProjectHostApi["importProjectZip"];
    deleteProject?: BrowserProjectHostApi["deleteProject"];
  },
) {
  const project: ProjectSessionHostApi = {
    restoreProjects: overrides?.restoreProjects ?? vi.fn(async () => []),
    setLastActiveProject: vi.fn(async () => {}),
    getLastActiveProject: vi.fn(async () => null),
    clearLastActiveProject: vi.fn(async () => {}),
  };
  const browserProject: BrowserProjectHostApi | undefined =
    surface === "browser"
      ? createMockBrowserProjectApi({
          ...(overrides?.importProjectZip ? { importProjectZip: overrides.importProjectZip } : {}),
          ...(overrides?.exportProjectZip ? { exportProjectZip: overrides.exportProjectZip } : {}),
          ...(overrides?.deleteProject ? { deleteProject: overrides.deleteProject } : {}),
        })
      : undefined;
  return renderWithProviders(<ProjectSwitcher />, {
    bridge: createMockHostBridge({ surface, project, ...(browserProject ? { browserProject } : {}) }),
    queryClient: seedFullConnectionCapabilities(createTestQueryClient()),
    locale: "en",
  });
}

beforeEach(() => {
  toastMocks.loading.mockClear();
  toastMocks.success.mockClear();
  toastMocks.warning.mockClear();
  toastMocks.error.mockClear();
  useAppUiStore.setState({ globalSearchOpen: false });
  useAppStore.setState({
    projects: new Map([
      ["p1", { id: "p1", path: "/tmp/p1", name: "Alpha", lastOpened: "2026-01-01T00:00:00.000Z" }],
    ]),
    activeProjectId: "p1",
  } as never);
});

afterEach(() => {
  useAppUiStore.setState({ globalSearchOpen: false });
  useAppStore.setState({ projects: new Map(), activeProjectId: null } as never);
});

describe("ProjectSwitcher surface gating", () => {
  it("shows Close Space, Open Space Folder, and Open or Create Locally on desktop, and hides backup export/import", async () => {
    const user = userEvent.setup();
    renderSwitcher("desktop");

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    const items = await screen.findAllByRole("menuitem");
    const settingsItem = screen.getByRole("menuitem", { name: "Settings" });
    const searchItem = screen.getByRole("menuitem", { name: "Search" });
    const openFolderItem = screen.getByRole("menuitem", { name: "Open Space Folder" });

    expect(items.indexOf(searchItem)).toBe(items.indexOf(settingsItem) + 1);
    expect(items.indexOf(openFolderItem)).toBe(items.indexOf(searchItem) + 1);
    expect(screen.getByRole("menuitem", { name: "Close Space" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Open or Create Locally" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Create Locally" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Back Up Current Space" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Import from Backup" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "More" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Delete Space" })).not.toBeInTheDocument();
  });

  it("shows Back Up Current Space below Settings, Search below Back Up Current Space, More below Search, and Create Locally / Import from Backup inside Add Space on browser", async () => {
    const user = userEvent.setup();
    renderSwitcher("browser");

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    const items = await screen.findAllByRole("menuitem");
    const settingsItem = screen.getByRole("menuitem", { name: "Settings" });
    const backupItem = screen.getByRole("menuitem", { name: "Back Up Current Space" });
    const searchItem = screen.getByRole("menuitem", { name: "Search" });
    const moreItem = screen.getByRole("menuitem", { name: "More" });
    const createLocalItem = screen.getByRole("menuitem", { name: "Create Locally" });
    const importItem = screen.getByRole("menuitem", { name: "Import from Backup" });

    expect(screen.getByRole("menuitem", { name: "Market" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Open or Create Locally" })).not.toBeInTheDocument();
    expect(items.indexOf(backupItem)).toBe(items.indexOf(settingsItem) + 1);
    expect(items.indexOf(searchItem)).toBe(items.indexOf(backupItem) + 1);
    expect(items.indexOf(moreItem)).toBe(items.indexOf(searchItem) + 1);
    expect(screen.queryByRole("menuitem", { name: "Delete Space" })).not.toBeInTheDocument();
    expect(items.indexOf(importItem)).toBeGreaterThan(items.indexOf(createLocalItem));
    expect(screen.queryByRole("menuitem", { name: "Close Space" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Open Space Folder" })).not.toBeInTheDocument();

    await user.click(createLocalItem);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText("Space name")).toBeInTheDocument();
  });

  it("hides Close Space, Add Space, and backup export/import on web while showing Search below Settings", async () => {
    const user = userEvent.setup();
    renderSwitcher("web");

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    const items = await screen.findAllByRole("menuitem");
    const settingsItem = screen.getByRole("menuitem", { name: "Settings" });
    const searchItem = screen.getByRole("menuitem", { name: "Search" });

    expect(items.indexOf(searchItem)).toBe(items.indexOf(settingsItem) + 1);
    expect(items.indexOf(searchItem)).toBe(items.length - 1);
    expect(screen.queryByRole("menuitem", { name: "Close Space" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Open or Create Locally" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Create Locally" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Back Up Current Space" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Import from Backup" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "More" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Delete Space" })).not.toBeInTheDocument();
  });

  it.each([
    { platform: "MacIntel", expectedLabel: "⌘P", expectedAria: "Meta+P" },
    { platform: "Win32", expectedLabel: "Ctrl P", expectedAria: "Control+P" },
  ])(
    "opens global search and shows platform shortcut ($expectedLabel) on wide fine-pointer viewports",
    async ({ platform, expectedLabel, expectedAria }) => {
      const platformDescriptor = Object.getOwnPropertyDescriptor(Navigator.prototype, "platform");
      Object.defineProperty(navigator, "platform", { value: platform, configurable: true });
      try {
        const user = userEvent.setup();
        renderSwitcher("desktop");

        await user.click(screen.getByRole("button", { name: /Alpha/ }));
        const searchItem = await screen.findByRole("menuitem", { name: "Search" });
        expect(searchItem).toHaveAttribute("aria-keyshortcuts", expectedAria);
        const shortcut = searchItem.querySelector('[data-slot="dropdown-menu-shortcut"]');
        expect(shortcut).not.toBeNull();
        expect(shortcut).toHaveAttribute("aria-hidden", "true");
        expect(shortcut?.textContent).toBe(expectedLabel);

        await user.click(searchItem);
        expect(useAppUiStore.getState().globalSearchOpen).toBe(true);
      } finally {
        if (platformDescriptor) {
          Object.defineProperty(navigator, "platform", platformDescriptor);
        } else {
          Reflect.deleteProperty(navigator, "platform");
        }
      }
    },
  );

  it.each([
    {
      label: "narrow fine-pointer",
      mediaState: { "(max-width: 767px)": true, "(pointer: coarse)": false },
    },
    {
      label: "wide coarse-pointer",
      mediaState: { "(max-width: 767px)": false, "(pointer: coarse)": true },
    },
  ])("hides the search shortcut hint on $label viewports", async ({ mediaState }) => {
    const media = stubMatchMedia(mediaState);
    try {
      const user = userEvent.setup();
      renderSwitcher("web");

      await user.click(screen.getByRole("button", { name: /Alpha/ }));
      const searchItem = await screen.findByRole("menuitem", { name: "Search" });
      expect(searchItem).not.toHaveAttribute("aria-keyshortcuts");
      expect(searchItem.querySelector('[data-slot="dropdown-menu-shortcut"]')).toBeNull();
    } finally {
      media.restore();
    }
  });

  it("hides Search when rendered outside ProjectProvider (onboarding page)", async () => {
    const user = userEvent.setup();
    const queryClient = seedFullConnectionCapabilities(createTestQueryClient());
    render(
      <I18nProvider locale="en">
        <MemoryRouter initialEntries={["/"]}>
          <HostBridgeProvider bridge={createMockHostBridge({ surface: "desktop" })}>
            <QueryClientProvider client={queryClient}>
              <ProjectSwitcher />
            </QueryClientProvider>
          </HostBridgeProvider>
        </MemoryRouter>
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    expect(await screen.findByRole("menuitem", { name: "Settings" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Search" })).not.toBeInTheDocument();
  });

  it("backs up the active project in full (after confirmation) and template modes, and imports a local backup zip via HostBridge on browser", async () => {
    const user = userEvent.setup();
    const exportProjectZip = vi.fn(async (_projectId: string, mode?: "full" | "template") => ({
      filename:
        mode === "template"
          ? "spherse空间备份-Alpha-template.zip"
          : "spherse空间备份-Alpha.zip",
    }));
    const importProjectZip = vi.fn(async () => ({ projectId: "p2" }));
    const restoreProjects = vi.fn(async () => [
      { id: "p1", path: "/projects/alpha", name: "Alpha", lastOpened: "2026-01-01T00:00:00.000Z" },
      { id: "p2", path: "/projects/imported", name: "Imported", lastOpened: "2026-01-02T00:00:00.000Z" },
    ]);
    useAppStore.setState({
      connection: { baseUrl: "http://localhost:5173", accessToken: null },
    } as never);

    renderSwitcher("browser", { exportProjectZip, importProjectZip, restoreProjects });

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    await user.hover(await screen.findByRole("menuitem", { name: "Back Up Current Space" }));
    const fullBackupItem = await screen.findByRole("menuitem", { name: "Full Backup" });
    expect(fullBackupItem.closest("[data-side]")).toHaveAttribute("data-side", "right");
    fireEvent.click(fullBackupItem);

    expect(exportProjectZip).not.toHaveBeenCalled();
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(screen.getByText("Confirm Full Backup")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(exportProjectZip).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    await user.hover(await screen.findByRole("menuitem", { name: "Back Up Current Space" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Full Backup" }));
    await user.click(await screen.findByRole("button", { name: "Back Up Full Space" }));

    expect(toastMocks.loading).toHaveBeenCalledWith("Backing up current space…");
    await waitFor(() => expect(exportProjectZip).toHaveBeenCalledWith("p1", "full"));
    expect(toastMocks.success).toHaveBeenCalledWith(
      "Space backed up: spherse空间备份-Alpha.zip",
      { id: "toast-id" },
    );

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    await user.hover(await screen.findByRole("menuitem", { name: "Back Up Current Space" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Shareable Template Only" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(toastMocks.loading).toHaveBeenCalledWith("Backing up shareable template…");
    await waitFor(() => expect(exportProjectZip).toHaveBeenCalledWith("p1", "template"));
    expect(toastMocks.success).toHaveBeenCalledWith(
      "Shareable template backed up: spherse空间备份-Alpha-template.zip",
      { id: "toast-id" },
    );

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).not.toBeNull();
    const zipFile = new File([new Uint8Array([0x50, 0x4b])], "imported.zip", { type: "application/zip" });
    fireEvent.change(fileInput, { target: { files: [zipFile] } });

    expect(toastMocks.loading).toHaveBeenCalledWith("Importing backup…");
    await waitFor(() => expect(importProjectZip).toHaveBeenCalledWith(zipFile));
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith("Backup imported", { id: "toast-id" }));
  });

  it("maps missing project.yaml error code to a localized toast message", async () => {
    const importProjectZip = vi.fn(async () => {
      throw Object.assign(new Error("missing"), {
        data: { code: PROJECT_ZIP_ERROR_CODES.MISSING_PROJECT_CONFIG },
      });
    });
    renderSwitcher("browser", { importProjectZip });

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const zipFile = new File([new Uint8Array([0x50, 0x4b])], "bad.zip", { type: "application/zip" });
    fireEvent.change(fileInput, { target: { files: [zipFile] } });

    await waitFor(() =>
      expect(toastMocks.error).toHaveBeenCalledWith(
        "ZIP archive is missing .spherse/project.yaml and is not a valid Spherse space",
        { id: "toast-id" },
      ),
    );
  });

  it("blocks oversized zips client-side and surfaces quota, server size-limit, and export failures", async () => {
    const user = userEvent.setup();
    const importProjectZip = vi.fn();
    const exportProjectZip = vi.fn(async () => {
      throw new Error("OPFS read failed");
    });
    renderSwitcher("browser", { importProjectZip, exportProjectZip });

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const hugeFile = new File(["x"], "huge.zip", { type: "application/zip" });
    Object.defineProperty(hugeFile, "size", { value: MAX_PROJECT_ZIP_BYTES + 1 });
    fireEvent.change(fileInput, { target: { files: [hugeFile] } });

    expect(importProjectZip).not.toHaveBeenCalled();
    expect(toastMocks.error).toHaveBeenCalledWith("ZIP file exceeds the 100 MB limit");

    importProjectZip.mockRejectedValueOnce(
      Object.assign(new Error("quota"), { data: { code: PROJECT_ZIP_ERROR_CODES.QUOTA_EXCEEDED } }),
    );
    const okZip = new File([new Uint8Array([0x50, 0x4b])], "ok.zip", { type: "application/zip" });
    fireEvent.change(fileInput, { target: { files: [okZip] } });
    await waitFor(() =>
      expect(toastMocks.error).toHaveBeenCalledWith(
        "Browser storage quota exceeded while importing space",
        { id: "toast-id" },
      ),
    );

    importProjectZip.mockRejectedValueOnce(
      Object.assign(new Error("too big"), { data: { code: PROJECT_ZIP_ERROR_CODES.FILE_TOO_LARGE } }),
    );
    fireEvent.change(fileInput, { target: { files: [okZip] } });
    await waitFor(() =>
      expect(toastMocks.error).toHaveBeenCalledWith("ZIP file exceeds the 100 MB limit", { id: "toast-id" }),
    );

    importProjectZip.mockRejectedValueOnce(new Error("corrupt archive"));
    fireEvent.change(fileInput, { target: { files: [okZip] } });
    await waitFor(() =>
      expect(toastMocks.error).toHaveBeenCalledWith("Failed to import backup: corrupt archive", {
        id: "toast-id",
      }),
    );

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    await user.hover(await screen.findByRole("menuitem", { name: "Back Up Current Space" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Shareable Template Only" }));
    await waitFor(() =>
      expect(toastMocks.error).toHaveBeenCalledWith("Failed to back up space: OPFS read failed", {
        id: "toast-id",
      }),
    );
  });

  it("opens the backup submenu below on narrow coarse-pointer viewports, toggles via click, and exports template mode", async () => {
    const media = stubMatchMedia({ "(max-width: 767px)": true, "(pointer: coarse)": true });
    try {
      const user = userEvent.setup();
      const exportProjectZip = vi.fn(async () => ({ filename: "spherse空间备份-Alpha-template.zip" }));
      renderSwitcher("browser", { exportProjectZip });

      await user.click(screen.getByRole("button", { name: /Alpha/ }));
      const settingsTrigger = await screen.findByRole("menuitem", { name: "Settings" });
      await user.click(settingsTrigger);
      const welcomeItem = await screen.findByRole("menuitem", { name: "Home Page" });
      expect(welcomeItem.closest("[data-side]")).toHaveAttribute("data-side", "bottom");
      await user.click(settingsTrigger);

      const backupTrigger = await screen.findByRole("menuitem", { name: "Back Up Current Space" });
      await user.click(backupTrigger);
      const templateItem = await screen.findByRole("menuitem", { name: "Shareable Template Only" });
      expect(templateItem.closest("[data-side]")).toHaveAttribute("data-side", "bottom");
      await user.click(templateItem);

      await waitFor(() => expect(exportProjectZip).toHaveBeenCalledWith("p1", "template"));
    } finally {
      media.restore();
    }
  });

  it("disables backup controls and blocks concurrent re-entry while an export is in flight", async () => {
    const user = userEvent.setup();
    let resolveExport!: (value: { filename: string }) => void;
    const exportProjectZip = vi.fn(
      () =>
        new Promise<{ filename: string }>((resolve) => {
          resolveExport = resolve;
        }),
    );
    renderSwitcher("browser", { exportProjectZip });

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    await user.hover(await screen.findByRole("menuitem", { name: "Back Up Current Space" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Shareable Template Only" }));

    await waitFor(() => expect(exportProjectZip).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    const disabledTrigger = await screen.findByRole("menuitem", { name: "Back Up Current Space" });
    expect(disabledTrigger).toHaveAttribute("data-disabled");

    resolveExport({ filename: "spherse空间备份-Alpha-template.zip" });
    await waitFor(() =>
      expect(toastMocks.success).toHaveBeenCalledWith(
        "Shareable template backed up: spherse空间备份-Alpha-template.zip",
        { id: "toast-id" },
      ),
    );
    await waitFor(() => expect(disabledTrigger).not.toHaveAttribute("data-disabled"));
  });

  it("synchronously mounts and focuses the global search input when opened from the menu without menu returnFocus stealing focus", async () => {
    const user = userEvent.setup();
    function Harness() {
      const open = useAppUiStore((s) => s.globalSearchOpen);
      return (
        <>
          <ProjectSwitcher />
          <GlobalSearchDialog open={open} />
        </>
      );
    }
    renderWithProviders(<Harness />, {
      bridge: createMockHostBridge({ surface: "browser" }),
      queryClient: seedFullConnectionCapabilities(createTestQueryClient()),
      locale: "en",
    });

    const trigger = screen.getByRole("button", { name: /Alpha/ });
    await user.click(trigger);
    await screen.findByRole("menuitem", { name: "Search" });
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("menuitem", { name: "Search" })).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
    });

    await user.click(trigger);
    const searchItem = await screen.findByRole("menuitem", { name: "Search" });
    fireEvent.click(searchItem);

    const searchInput = document.querySelector<HTMLInputElement>("[data-global-search-input]");
    expect(searchInput).not.toBeNull();
    expect(document.activeElement).toBe(searchInput);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.activeElement).toBe(searchInput);
  });

  it("places Basic Info first in the Settings submenu and opens the Basic Info dialog", async () => {
    const user = userEvent.setup();
    renderSwitcher("desktop");

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    await user.hover(await screen.findByRole("menuitem", { name: "Settings" }));

    const basicInfoItem = await screen.findByRole("menuitem", { name: "Basic Info" });
    const homePageItem = await screen.findByRole("menuitem", { name: "Home Page" });
    expect(
      Boolean(basicInfoItem.compareDocumentPosition(homePageItem) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);

    fireEvent.click(basicInfoItem);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(await screen.findByLabelText("Space Name")).toHaveValue("Alpha");
  });

  it("opens Delete Space from More submenu on browser, requires full backup first, and deletes the space", async () => {
    const user = userEvent.setup();
    const exportProjectZip = vi.fn(async () => ({ filename: "spherse空间备份-Alpha.zip" }));
    const deleteProject = vi.fn(async () => ({}));
    renderSwitcher("browser", { exportProjectZip, deleteProject });

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    await user.hover(await screen.findByRole("menuitem", { name: "More" }));
    const deleteItem = await screen.findByRole("menuitem", { name: "Delete Space" });
    expect(deleteItem.closest("[data-side]")).toHaveAttribute("data-side", "right");
    fireEvent.click(deleteItem);

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toBeInTheDocument();
    const confirmDeleteBtn = screen.getByRole("button", { name: "Permanently Delete Space" });
    expect(confirmDeleteBtn).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Download Full Backup" }));
    await waitFor(() => expect(exportProjectZip).toHaveBeenCalledWith("p1", "full"));
    await screen.findByText("Download started: spherse空间备份-Alpha.zip");

    await user.click(screen.getByRole("checkbox"));
    await user.click(confirmDeleteBtn);

    await waitFor(() => expect(deleteProject).toHaveBeenCalledWith("p1"));
    expect(toastMocks.success).toHaveBeenCalledWith("Space \u201CAlpha\u201D deleted");
    expect(useAppStore.getState().projects.has("p1")).toBe(false);
  });

  it("opens More submenu below via click on narrow coarse-pointer viewports", async () => {
    const media = stubMatchMedia({ "(max-width: 767px)": true, "(pointer: coarse)": true });
    try {
      const user = userEvent.setup();
      renderSwitcher("browser");

      await user.click(screen.getByRole("button", { name: /Alpha/ }));
      await user.click(await screen.findByRole("menuitem", { name: "More" }));
      const deleteItem = await screen.findByRole("menuitem", { name: "Delete Space" });
      expect(deleteItem.closest("[data-side]")).toHaveAttribute("data-side", "bottom");
    } finally {
      media.restore();
    }
  });
});
