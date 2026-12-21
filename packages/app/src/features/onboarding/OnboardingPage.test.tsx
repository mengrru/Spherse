import { fireEvent, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiClient, GlobalApiClient } from "../../lib/api";
import { createMockHostBridge } from "../../test/host-bridge";
import { seedFullConnectionCapabilities } from "../../test/capabilities";
import { createTestQueryClient, renderWithProviders } from "../../test/render";
import { useAppStore } from "../../stores/app-store";
import { OnboardingPage } from "./OnboardingPage";
import type { ProjectHostApi } from "../../lib/host-bridge";

const listMarketplaceProjects = vi.hoisted(() => vi.fn());

vi.mock("../../lib/use-connection", async () => {
  const { useAppStore } = await import("../../stores/app-store");
  const hasConnection = () => Boolean(useAppStore.getState().connection.baseUrl);
  return {
    useApiClient: (projectId: string | null | undefined) =>
      projectId && hasConnection() ? ({} as ApiClient) : null,
    useGlobalApiClient: () =>
      useAppStore.getState().connection.baseUrl
        ? ({ listMarketplaceProjects } as unknown as GlobalApiClient)
        : null,
  };
});

let openProject: ReturnType<typeof vi.fn>;
let refreshProjects: ReturnType<typeof vi.fn>;
let setActiveProject: ReturnType<typeof vi.fn>;

beforeAll(async () => {
  await import("../project-market/ProjectMarketDialog");
});

beforeEach(() => {
  openProject = vi.fn();
  refreshProjects = vi.fn(async () => {});
  setActiveProject = vi.fn(async () => {});
  useAppStore.setState({
    openProject,
    refreshProjects,
    setActiveProject,
    connection: { baseUrl: "http://localhost:4567", accessToken: null },
  } as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderOnboarding() {
  renderWithProviders(<OnboardingPage />, {
    bridge: createMockHostBridge(),
    queryClient: seedFullConnectionCapabilities(createTestQueryClient()),
  });
}

function renderBrowserOnboarding(options?: { withQuickStart?: boolean }) {
  const withQuickStart = options?.withQuickStart ?? true;
  const openProjectRpc = vi.fn(async (name: string) => ({ projectId: `p-${name}` }));
  const createQuickStartProject = vi.fn(
    async (_opts: { name: string; locale: string }) => ({ projectId: "p-quickstart" }),
  );
  const importProjectZip = vi.fn(async () => ({ projectId: "p-imported" }));
  const project: ProjectHostApi = {
    openMode: "create-name",
    selectDirectory: vi.fn(async () => null),
    selectSkillZip: vi.fn(async () => null),
    openProject: openProjectRpc,
    ...(withQuickStart ? { createQuickStartProject } : {}),
    importProjectZip,
    restoreProjects: vi.fn(async () => []),
    addOpenProject: vi.fn(async () => {}),
    closeProject: vi.fn(async () => {}),
    openProjectFolder: vi.fn(async () => {}),
    openFileExternal: vi.fn(async () => {}),
    setLastActiveProject: vi.fn(async () => {}),
    getLastActiveProject: vi.fn(async () => null),
  };
  renderWithProviders(<OnboardingPage />, {
    bridge: createMockHostBridge({ surface: "browser", project }),
    queryClient: seedFullConnectionCapabilities(createTestQueryClient()),
  });
  return { openProjectRpc, createQuickStartProject, importProjectZip };
}

describe("OnboardingPage re-entry guard", () => {
  it("guards open-or-create against rapid re-entry while busy", async () => {
    let release!: (value: string | null) => void;
    openProject.mockImplementation(
      () => new Promise((resolve) => (release = resolve)),
    );
    const user = userEvent.setup();
    renderOnboarding();

    const card = screen.getByRole("button", { name: /打开或创建项目/ });
    await user.click(card);
    await user.click(card);
    await user.click(card);
    expect(openProject).toHaveBeenCalledTimes(1);

    release("p-new");
    await user.click(card);
    expect(openProject).toHaveBeenCalledTimes(2);
  });

  it("recovers the guard after a failed open", async () => {
    openProject.mockRejectedValue(new Error("boom"));
    const user = userEvent.setup();
    renderOnboarding();

    const card = screen.getByRole("button", { name: /打开或创建项目/ });
    await user.click(card);
    await vi.waitFor(() => expect(openProject).toHaveBeenCalledTimes(1));

    await user.click(card);
    expect(openProject).toHaveBeenCalledTimes(2);
  });
});

describe("OnboardingPage project market", () => {
  it("opens the project market dialog from the market card", async () => {
    listMarketplaceProjects.mockResolvedValue({
      schemaVersion: 1,
      generatedAt: "2026-01-01T00:00:00.000Z",
      projects: [
        {
          name: "harry-potter",
          description: "A sample world",
          version: "1.0.0",
          category: "示例",
          zipUrl: "https://example.com/harry-potter.zip",
          size: 1024,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    const user = userEvent.setup();
    renderOnboarding();

    expect(screen.queryByText("项目市场")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /逛逛项目市场/ }));
    expect(await screen.findByText("harry-potter")).toBeInTheDocument();
  });

  it("does not render an explore-more link", () => {
    renderOnboarding();
    expect(screen.queryByText(/探索更多/)).not.toBeInTheDocument();
  });

  it("hides the browser-only quick-start, create-empty, and import-backup cards on desktop", () => {
    renderOnboarding();
    expect(screen.queryByRole("button", { name: /快速开始/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /创建空项目/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /导入备份/ })).not.toBeInTheDocument();
    expect(screen.getByText("填写模型 API 密钥")).toBeInTheDocument();
  });

  it("hides the market card when there is no server connection", () => {
    useAppStore.setState({
      connection: { baseUrl: "", accessToken: null },
    } as never);
    renderOnboarding();
    expect(screen.queryByRole("button", { name: /逛逛项目市场/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /打开或创建项目/ })).toBeInTheDocument();
  });
});

describe("OnboardingPage project switcher", () => {
  beforeEach(() => {
    useAppStore.setState({
      projects: new Map([
        ["p1", { id: "p1", path: "/tmp/p1", name: "My World", lastOpened: "2026-01-01T00:00:00.000Z" }],
      ]),
      activeProjectId: "p1",
    } as never);
  });

  afterEach(() => {
    useAppStore.setState({ projects: new Map(), activeProjectId: null } as never);
  });

  it("renders the corner project switcher when a project is already open", () => {
    renderOnboarding();

    expect(screen.getByRole("button", { name: /My World/ })).toBeInTheDocument();
  });

  it("omits the corner project switcher when no project is open", () => {
    useAppStore.setState({ projects: new Map(), activeProjectId: null } as never);
    renderOnboarding();

    expect(document.querySelector("[data-project-switcher]")).toBeNull();
  });
});

describe("OnboardingPage browser host", () => {
  it("renders quick-start, market, and import-backup cards and hides open-or-create and create-empty on the browser host", () => {
    renderBrowserOnboarding();
    expect(screen.queryByRole("button", { name: /打开或创建项目/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /创建空项目/ })).not.toBeInTheDocument();
    expect(screen.getByText("登录或填写模型 API 密钥")).toBeInTheDocument();
    const quickStartCard = screen.getByRole("button", { name: /快速开始/ });
    const marketCard = screen.getByRole("button", { name: /逛逛项目市场/ });
    const importCard = screen.getByRole("button", { name: /导入备份/ });
    expect(quickStartCard).toBeInTheDocument();
    expect(marketCard).toBeInTheDocument();
    expect(importCard).toBeInTheDocument();
    expect(quickStartCard.compareDocumentPosition(marketCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(marketCard.compareDocumentPosition(importCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("creates a quick-start project in one click without a naming dialog and guards against rapid re-entry", async () => {
    const { createQuickStartProject } = renderBrowserOnboarding();
    refreshProjects.mockImplementationOnce(async () => {
      useAppStore.setState({
        projects: new Map([
          [
            "p-quickstart",
            {
              id: "p-quickstart",
              name: "你好，世界",
              path: "/p-quickstart",
              lastOpened: "2026-12-20T00:00:00.000Z",
            },
          ],
        ]),
      });
    });
    let release!: (value: { projectId: string }) => void;
    createQuickStartProject.mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    );
    const user = userEvent.setup();

    const quickStartCard = screen.getByRole("button", { name: /快速开始/ });
    await user.click(quickStartCard);
    expect(screen.queryByLabelText("项目名称")).not.toBeInTheDocument();
    expect(quickStartCard).toBeDisabled();
    await user.click(quickStartCard);
    expect(createQuickStartProject).toHaveBeenCalledTimes(1);
    expect(createQuickStartProject).toHaveBeenCalledWith({
      name: "你好，世界",
      locale: "zh-CN",
    });

    release({ projectId: "p-quickstart" });
    await vi.waitFor(() => {
      expect(refreshProjects).toHaveBeenCalledTimes(1);
      expect(quickStartCard).not.toBeDisabled();
    });
    expect(setActiveProject).not.toHaveBeenCalled();
  });

  it("recovers quick-start button state after a creation failure", async () => {
    const { createQuickStartProject } = renderBrowserOnboarding();
    createQuickStartProject.mockRejectedValueOnce(new Error("boom"));
    const user = userEvent.setup();

    const quickStartCard = screen.getByRole("button", { name: /快速开始/ });
    await user.click(quickStartCard);
    await vi.waitFor(() => expect(quickStartCard).not.toBeDisabled());

    await user.click(quickStartCard);
    await vi.waitFor(() => expect(createQuickStartProject).toHaveBeenCalledTimes(2));
  });

  it("falls back to create-empty dialog when createQuickStartProject is unavailable", async () => {
    const { openProjectRpc } = renderBrowserOnboarding({ withQuickStart: false });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: /创建空项目/ }));
    await user.type(screen.getByLabelText("项目名称"), "我的世界");
    await user.click(screen.getByRole("button", { name: "创建" }));

    await vi.waitFor(() => expect(openProjectRpc).toHaveBeenCalledWith("我的世界"));
    expect(refreshProjects).toHaveBeenCalledTimes(1);
  });

  it("resets the project name draft when the fallback create dialog is cancelled and reopened", async () => {
    renderBrowserOnboarding({ withQuickStart: false });
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: /创建空项目/ }));
    await user.type(screen.getByLabelText("项目名称"), "临时草稿");
    await user.click(screen.getByRole("button", { name: "取消" }));

    await user.click(screen.getByRole("button", { name: /创建空项目/ }));
    expect(screen.getByLabelText("项目名称")).toHaveValue("");
  });

  it("imports a project from a selected zip file on the browser host", async () => {
    const { importProjectZip } = renderBrowserOnboarding();
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).not.toBeNull();
    const zipFile = new File([new Uint8Array([0x50, 0x4b])], "world.zip", { type: "application/zip" });

    fireEvent.change(fileInput, { target: { files: [zipFile] } });

    await vi.waitFor(() => expect(importProjectZip).toHaveBeenCalledWith(zipFile));
    expect(refreshProjects).toHaveBeenCalledTimes(1);
  });

  it("shows waiting state instead of create-empty fallback when browser runtime capabilities have not loaded", () => {
    const project: ProjectHostApi = {
      openMode: "create-name",
      selectDirectory: vi.fn(async () => null),
      selectSkillZip: vi.fn(async () => null),
      openProject: vi.fn(async () => null),
      createQuickStartProject: vi.fn(async () => ({ projectId: "p-q" })),
      importProjectZip: vi.fn(async () => ({ projectId: "p-i" })),
      restoreProjects: vi.fn(async () => []),
      addOpenProject: vi.fn(async () => {}),
      closeProject: vi.fn(async () => {}),
      openProjectFolder: vi.fn(async () => {}),
      openFileExternal: vi.fn(async () => {}),
      setLastActiveProject: vi.fn(async () => {}),
      getLastActiveProject: vi.fn(async () => null),
    };
    renderWithProviders(<OnboardingPage />, {
      bridge: createMockHostBridge({ surface: "browser", project }),
      queryClient: createTestQueryClient(),
    });

    expect(screen.getByRole("status")).toHaveTextContent("正在准备本地运行环境…");
    expect(screen.queryByRole("button", { name: /创建空项目/ })).not.toBeInTheDocument();
  });
});
