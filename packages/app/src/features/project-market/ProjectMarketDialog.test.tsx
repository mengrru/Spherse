import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GlobalApiClient } from "../../lib/api";
import type { BrowserProjectHostApi, DesktopProjectHostApi } from "../../lib/host-bridge";
import { useAppStore } from "../../stores/app-store";
import { createMockHostBridge } from "../../test/host-bridge";
import { createTestQueryClient, renderWithProviders } from "../../test/render";
import { ProjectMarketDialog } from "./ProjectMarketDialog";

const navigate = vi.fn();
const toastError = vi.fn();

vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return { ...actual, useNavigate: () => navigate };
});

vi.mock("sonner", () => ({
  toast: {
    error: (...args: unknown[]) => toastError(...args),
    success: vi.fn(),
  },
}));

const MANIFEST = {
  schemaVersion: 1,
  generatedAt: "2026-12-06T00:00:00Z",
  projects: [
    {
      name: "personal-space",
      description: "Life workspace",
      version: "1.0.0",
      category: "Life",
      zipUrl: "https://cdn.example.com/personal-space.zip",
      size: 1024,
      updatedAt: "2026-12-06T00:00:00Z",
    },
    {
      name: "virtual-phone",
      description: "Phone workspace",
      version: "1.0.0",
      category: "Sim",
      zipUrl: "https://cdn.example.com/virtual-phone.zip",
      size: 2048,
      updatedAt: "2026-12-06T00:00:00Z",
    },
  ],
};

function makeDesktopProjectApi(
  overrides: Partial<DesktopProjectHostApi> = {},
): DesktopProjectHostApi {
  return {
    selectDirectory: vi.fn(async () => null),
    selectSkillZip: vi.fn(async () => null),
    openProject: vi.fn(async () => null),
    addOpenProject: vi.fn(async () => {}),
    closeProject: vi.fn(async () => {}),
    openProjectFolder: vi.fn(async () => {}),
    openFileExternal: vi.fn(async () => {}),
    downloadFile: vi.fn(async () => {}),
    ...overrides,
  };
}

function makeBrowserProjectApi(): BrowserProjectHostApi {
  return {
    createProject: vi.fn(async (name: string) => ({ projectId: `p-${name}` })),
    createQuickStartProject: vi.fn(async () => ({ projectId: "p-quickstart" })),
    importProjectZip: vi.fn(async () => ({ projectId: "p-imported" })),
    exportProjectZip: vi.fn(async () => ({ filename: "backup.zip" })),
  };
}

function createClient(
  installMarketplaceProject: GlobalApiClient["installMarketplaceProject"],
): GlobalApiClient {
  return {
    listMarketplaceProjects: vi.fn(async () => MANIFEST),
    installMarketplaceProject,
    getSupportedProviders: vi.fn(),
    getImageProviders: vi.fn(),
    getModelSettings: vi.fn(),
    getConnectionInfo: vi.fn(),
    updateModelSettings: vi.fn(),
    listMarketplacePrompts: vi.fn(),
  } as unknown as GlobalApiClient;
}

describe("ProjectMarketDialog", () => {
  const originalRefresh = useAppStore.getState().refreshProjects;
  const originalOpenAtPath = useAppStore.getState().openProjectAtPath;
  const originalSetActive = useAppStore.getState().setActiveProject;

  beforeEach(() => {
    navigate.mockReset();
    toastError.mockReset();
    useAppStore.setState({
      projects: new Map([
        ["existing", { id: "existing", path: "/projects/existing", name: "Existing", lastOpened: "2026-01-01T00:00:00Z" }],
      ]),
      activeProjectId: "existing",
    } as never);
  });

  afterEach(() => {
    useAppStore.setState({
      projects: new Map(),
      activeProjectId: null,
      refreshProjects: originalRefresh,
      openProjectAtPath: originalOpenAtPath,
      setActiveProject: originalSetActive,
    } as never);
  });

  it("uses selectDirectory + openProjectAtPath in directory openMode (desktop)", async () => {
    const order: string[] = [];
    const onOpenChange = vi.fn(() => order.push("close"));
    navigate.mockImplementation(() => order.push("navigate"));
    const selectDirectory = vi.fn(async () => "/Users/me/Projects");
    const openProjectAtPath = vi.fn(async () => {
      useAppStore.setState({
        projects: new Map([
          ["p-new", { id: "p-new", path: "/Users/me/Projects/personal-space", name: "personal-space", lastOpened: "2026-12-06T00:00:00Z" }],
        ]),
        activeProjectId: "p-new",
      } as never);
      return "p-new";
    });
    useAppStore.setState({ openProjectAtPath } as never);

    const installMarketplaceProject = vi.fn(async () => ({ projectRoot: "/Users/me/Projects/personal-space" }));
    const bridge = createMockHostBridge({
      surface: "desktop",
      desktopProject: makeDesktopProjectApi({ selectDirectory }),
    });

    const user = userEvent.setup();
    renderWithProviders(
      <ProjectMarketDialog open={true} onOpenChange={onOpenChange} client={createClient(installMarketplaceProject)} />,
      { bridge, queryClient: createTestQueryClient(), locale: "en" },
    );

    const card = await screen.findByText("personal-space");
    const button = card.closest("[data-market-project]")!.querySelector("button")!;
    await user.click(button);

    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith("/project/p-new"));
    expect(selectDirectory).toHaveBeenCalledTimes(1);
    expect(installMarketplaceProject).toHaveBeenCalledWith({
      name: "personal-space",
      version: "1.0.0",
      destDir: "/Users/me/Projects",
    });
    expect(openProjectAtPath).toHaveBeenCalledWith(bridge, "/Users/me/Projects/personal-space");
    expect(order).toEqual(["close", "navigate"]);
  });

  it("skips selectDirectory and installs in one click in create-name openMode (browser)", async () => {
    const order: string[] = [];
    const onOpenChange = vi.fn(() => order.push("close"));
    navigate.mockImplementation(() => order.push("navigate"));
    const selectDirectory = vi.fn(async () => "/should-not-be-called");
    const setActiveProject = vi.fn(async () => {});
    const refreshProjects = vi.fn(async () => {
      useAppStore.setState({
        projects: new Map([
          ["existing", { id: "existing", path: "/projects/existing", name: "Existing", lastOpened: "2026-01-01T00:00:00Z" }],
          ["p-browser", { id: "p-browser", path: "/projects/personal-space", name: "personal-space", lastOpened: "2026-12-06T00:00:00Z" }],
        ]),
      } as never);
    });
    useAppStore.setState({ refreshProjects, setActiveProject } as never);

    const installMarketplaceProject = vi.fn(async () => ({
      projectRoot: "/projects/personal-space",
      projectId: "p-browser",
    }));
    const bridge = createMockHostBridge({
      surface: "browser",
      browserProject: makeBrowserProjectApi(),
      desktopProject: makeDesktopProjectApi({ selectDirectory }),
    });

    const user = userEvent.setup();
    renderWithProviders(
      <ProjectMarketDialog open={true} onOpenChange={onOpenChange} client={createClient(installMarketplaceProject)} />,
      { bridge, queryClient: createTestQueryClient(), locale: "en" },
    );

    const card = await screen.findByText("personal-space");
    const button = card.closest("[data-market-project]")!.querySelector("button")!;
    await user.click(button);

    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith("/project/p-browser"));
    expect(selectDirectory).not.toHaveBeenCalled();
    expect(installMarketplaceProject).toHaveBeenCalledWith({
      name: "personal-space",
      version: "1.0.0",
    });
    expect(refreshProjects).toHaveBeenCalledWith(bridge);
    expect(setActiveProject).toHaveBeenCalledWith(bridge, "p-browser");
    expect(order).toEqual(["close", "navigate"]);
  });

  it("keeps existing activeProjectId and shows toast when refreshProjects omits the newly installed project", async () => {
    const setActiveProject = vi.fn(async () => {});
    const refreshProjects = vi.fn(async () => {});
    useAppStore.setState({ refreshProjects, setActiveProject } as never);

    const installMarketplaceProject = vi.fn(async () => ({
      projectRoot: "/projects/personal-space",
      projectId: "p-missing",
    }));
    const bridge = createMockHostBridge({
      surface: "browser",
      browserProject: makeBrowserProjectApi(),
    });

    const user = userEvent.setup();
    renderWithProviders(
      <ProjectMarketDialog open={true} onOpenChange={vi.fn()} client={createClient(installMarketplaceProject)} />,
      { bridge, queryClient: createTestQueryClient(), locale: "en" },
    );

    const card = await screen.findByText("personal-space");
    await user.click(card.closest("[data-market-project]")!.querySelector("button")!);

    await vi.waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(setActiveProject).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(useAppStore.getState().activeProjectId).toBe("existing");
  });

  it("does not hijack navigation when the dialog is closed before one-click install resolves", async () => {
    let releaseInstall!: (res: { projectRoot: string; projectId: string }) => void;
    const installMarketplaceProject = vi.fn(
      () =>
        new Promise<{ projectRoot: string; projectId: string }>((resolve) => {
          releaseInstall = resolve;
        }),
    );
    const setActiveProject = vi.fn(async () => {});
    const refreshProjects = vi.fn(async () => {
      useAppStore.setState({
        projects: new Map([
          ["p-late", { id: "p-late", path: "/projects/personal-space", name: "personal-space", lastOpened: "2026-12-06T00:00:00Z" }],
        ]),
      } as never);
    });
    useAppStore.setState({ refreshProjects, setActiveProject } as never);

    const bridge = createMockHostBridge({
      surface: "browser",
      browserProject: makeBrowserProjectApi(),
    });
    const client = createClient(installMarketplaceProject);
    const queryClient = createTestQueryClient();
    const onOpenChange = vi.fn();

    const user = userEvent.setup();
    const { rerender } = renderWithProviders(
      <ProjectMarketDialog open={true} onOpenChange={onOpenChange} client={client} />,
      { bridge, queryClient, locale: "en" },
    );

    const card = await screen.findByText("personal-space");
    await user.click(card.closest("[data-market-project]")!.querySelector("button")!);
    await vi.waitFor(() => expect(installMarketplaceProject).toHaveBeenCalledTimes(1));

    rerender(<ProjectMarketDialog open={false} onOpenChange={onOpenChange} client={client} />);
    releaseInstall({ projectRoot: "/projects/personal-space", projectId: "p-late" });

    await vi.waitFor(() => expect(refreshProjects).toHaveBeenCalledTimes(1));
    expect(setActiveProject).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("disables sibling cards while installing and ignores stale navigation after close-then-reopen", async () => {
    let releaseInstall!: (res: { projectRoot: string; projectId: string }) => void;
    const installMarketplaceProject = vi.fn(
      () =>
        new Promise<{ projectRoot: string; projectId: string }>((resolve) => {
          releaseInstall = resolve;
        }),
    );
    const setActiveProject = vi.fn(async () => {});
    const refreshProjects = vi.fn(async () => {
      useAppStore.setState({
        projects: new Map([
          ["p-stale", { id: "p-stale", path: "/projects/personal-space", name: "personal-space", lastOpened: "2026-12-06T00:00:00Z" }],
        ]),
      } as never);
    });
    useAppStore.setState({ refreshProjects, setActiveProject } as never);

    const bridge = createMockHostBridge({
      surface: "browser",
      browserProject: makeBrowserProjectApi(),
    });
    const client = createClient(installMarketplaceProject);
    const queryClient = createTestQueryClient();
    const onOpenChange = vi.fn();

    const user = userEvent.setup();
    const { rerender } = renderWithProviders(
      <ProjectMarketDialog open={true} onOpenChange={onOpenChange} client={client} />,
      { bridge, queryClient, locale: "en" },
    );

    const firstCard = (await screen.findByText("personal-space")).closest("[data-market-project]")!;
    const secondCard = screen.getByText("virtual-phone").closest("[data-market-project]")!;
    await user.click(firstCard.querySelector("button")!);
    await vi.waitFor(() => expect(secondCard.querySelector("button")).toBeDisabled());

    rerender(<ProjectMarketDialog open={false} onOpenChange={onOpenChange} client={client} />);
    rerender(<ProjectMarketDialog open={true} onOpenChange={onOpenChange} client={client} />);

    const reopenedSecond = (await screen.findByText("virtual-phone")).closest("[data-market-project]")!;
    expect(reopenedSecond.querySelector("button")).toBeDisabled();

    releaseInstall({ projectRoot: "/projects/personal-space", projectId: "p-stale" });
    await vi.waitFor(() => expect(refreshProjects).toHaveBeenCalledTimes(1));
    expect(setActiveProject).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });
});
