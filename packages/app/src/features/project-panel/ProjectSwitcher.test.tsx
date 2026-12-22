import { fireEvent, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_PROJECT_ZIP_BYTES, PROJECT_ZIP_ERROR_CODES } from "@spherse/contracts";
import type { BrowserProjectHostApi, ProjectSessionHostApi, Surface } from "../../lib/host-bridge";
import { useAppStore } from "../../stores/app-store";
import { createMockHostBridge } from "../../test/host-bridge";
import { stubMatchMedia } from "../../test/match-media";
import { seedFullConnectionCapabilities } from "../../test/capabilities";
import { createTestQueryClient, renderWithProviders } from "../../test/render";
import { createMockGlobalRpc, createMockProjectRpc } from "../../test/rpc";
import { ProjectSwitcher } from "./ProjectSwitcher";

const toastMocks = vi.hoisted(() => ({
  loading: vi.fn(() => "toast-id"),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: toastMocks,
}));

const mockProjectRpc = createMockProjectRpc({
  "settings.getSidePanel": vi.fn(async () => ({ ok: true as const, path: null })),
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
  },
) {
  const project: ProjectSessionHostApi = {
    restoreProjects: overrides?.restoreProjects ?? vi.fn(async () => []),
    setLastActiveProject: vi.fn(async () => {}),
    getLastActiveProject: vi.fn(async () => null),
  };
  const browserProject: BrowserProjectHostApi | undefined =
    surface === "browser"
      ? {
          createProject: vi.fn(async (name: string) => ({ projectId: `p-${name}` })),
          createQuickStartProject: vi.fn(async () => ({ projectId: "p-quickstart" })),
          importProjectZip: overrides?.importProjectZip ?? vi.fn(async () => ({ projectId: "p-imported" })),
          exportProjectZip: overrides?.exportProjectZip ?? vi.fn(async () => ({ filename: "backup.zip" })),
        }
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
  toastMocks.error.mockClear();
  useAppStore.setState({
    projects: new Map([
      ["p1", { id: "p1", path: "/tmp/p1", name: "Alpha", lastOpened: "2026-01-01T00:00:00.000Z" }],
    ]),
    activeProjectId: "p1",
  } as never);
});

afterEach(() => {
  useAppStore.setState({ projects: new Map(), activeProjectId: null } as never);
});

describe("ProjectSwitcher surface gating", () => {
  it("shows Close Project, Open Project Folder, and Open or Create Locally on desktop, and hides backup export/import", async () => {
    const user = userEvent.setup();
    renderSwitcher("desktop");

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    expect(await screen.findByRole("menuitem", { name: "Close Project" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Open Project Folder" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Open or Create Locally" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Create Locally" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Back Up Current Project" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Import from Backup" })).not.toBeInTheDocument();
  });

  it("shows Back Up Current Project below Settings and Create Locally / Import from Backup inside Add Project on browser", async () => {
    const user = userEvent.setup();
    renderSwitcher("browser");

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    const items = await screen.findAllByRole("menuitem");
    const labels = items.map((item) => item.textContent?.trim());

    expect(labels).toContain("Back Up Current Project");
    expect(labels).toContain("Import from Backup");
    expect(labels).toContain("Market");
    expect(labels).toContain("Create Locally");
    expect(labels).not.toContain("Open or Create Locally");
    expect(labels.indexOf("Back Up Current Project")).toBe(labels.indexOf("Settings") + 1);
    expect(labels.indexOf("Import from Backup")).toBeGreaterThan(labels.indexOf("Create Locally"));
    expect(screen.queryByRole("menuitem", { name: "Close Project" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Open Project Folder" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("menuitem", { name: "Create Locally" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText("Project name")).toBeInTheDocument();
  });

  it("hides Close Project, Add Project, and backup export/import on web", async () => {
    const user = userEvent.setup();
    renderSwitcher("web");

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    expect(await screen.findByRole("menuitem", { name: "Settings" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Close Project" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Open or Create Locally" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Create Locally" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Back Up Current Project" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Import from Backup" })).not.toBeInTheDocument();
  });

  it("backs up the active project in full (after confirmation) and template modes, and imports a local backup zip via HostBridge on browser", async () => {
    const user = userEvent.setup();
    const exportProjectZip = vi.fn(async (_projectId: string, mode?: "full" | "template") => ({
      filename:
        mode === "template"
          ? "spherse项目备份-Alpha-template.zip"
          : "spherse项目备份-Alpha.zip",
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
    await user.hover(await screen.findByRole("menuitem", { name: "Back Up Current Project" }));
    const fullBackupItem = await screen.findByRole("menuitem", { name: "Full Backup" });
    expect(fullBackupItem.closest("[data-side]")).toHaveAttribute("data-side", "right");
    fireEvent.click(fullBackupItem);

    expect(exportProjectZip).not.toHaveBeenCalled();
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(screen.getByText("Confirm Full Backup")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(exportProjectZip).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    await user.hover(await screen.findByRole("menuitem", { name: "Back Up Current Project" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Full Backup" }));
    await user.click(await screen.findByRole("button", { name: "Back Up Full Project" }));

    expect(toastMocks.loading).toHaveBeenCalledWith("Backing up current project…");
    await waitFor(() => expect(exportProjectZip).toHaveBeenCalledWith("p1", "full"));
    expect(toastMocks.success).toHaveBeenCalledWith(
      "Project backed up: spherse项目备份-Alpha.zip",
      { id: "toast-id" },
    );

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    await user.hover(await screen.findByRole("menuitem", { name: "Back Up Current Project" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Shareable Template Only" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(toastMocks.loading).toHaveBeenCalledWith("Backing up shareable template…");
    await waitFor(() => expect(exportProjectZip).toHaveBeenCalledWith("p1", "template"));
    expect(toastMocks.success).toHaveBeenCalledWith(
      "Shareable template backed up: spherse项目备份-Alpha-template.zip",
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
        "ZIP archive is missing .spherse/project.yaml and is not a valid Spherse project",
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
        "Browser storage quota exceeded while importing project",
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
    await user.hover(await screen.findByRole("menuitem", { name: "Back Up Current Project" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Shareable Template Only" }));
    await waitFor(() =>
      expect(toastMocks.error).toHaveBeenCalledWith("Failed to back up project: OPFS read failed", {
        id: "toast-id",
      }),
    );
  });

  it("opens the backup submenu below on narrow coarse-pointer viewports, toggles via click, and exports template mode", async () => {
    const media = stubMatchMedia({ "(max-width: 767px)": true, "(pointer: coarse)": true });
    try {
      const user = userEvent.setup();
      const exportProjectZip = vi.fn(async () => ({ filename: "spherse项目备份-Alpha-template.zip" }));
      renderSwitcher("browser", { exportProjectZip });

      await user.click(screen.getByRole("button", { name: /Alpha/ }));
      const settingsTrigger = await screen.findByRole("menuitem", { name: "Settings" });
      await user.click(settingsTrigger);
      const welcomeItem = await screen.findByRole("menuitem", { name: "Home Page" });
      expect(welcomeItem.closest("[data-side]")).toHaveAttribute("data-side", "bottom");
      await user.click(settingsTrigger);

      const backupTrigger = await screen.findByRole("menuitem", { name: "Back Up Current Project" });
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
    await user.hover(await screen.findByRole("menuitem", { name: "Back Up Current Project" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Shareable Template Only" }));

    await waitFor(() => expect(exportProjectZip).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    const disabledTrigger = await screen.findByRole("menuitem", { name: "Back Up Current Project" });
    expect(disabledTrigger).toHaveAttribute("data-disabled");

    resolveExport({ filename: "spherse项目备份-Alpha-template.zip" });
    await waitFor(() =>
      expect(toastMocks.success).toHaveBeenCalledWith(
        "Shareable template backed up: spherse项目备份-Alpha-template.zip",
        { id: "toast-id" },
      ),
    );
    await waitFor(() => expect(disabledTrigger).not.toHaveAttribute("data-disabled"));
  });
});
