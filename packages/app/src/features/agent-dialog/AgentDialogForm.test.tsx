import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgentDialogForm } from "./AgentDialogForm";
import type { LoadedAgentData } from "./AgentDialog";
import type { CloudAuthState, Surface } from "../../lib/host-bridge";
import { renderWithProviders, createTestQueryClient } from "../../test/render";
import { seedFullConnectionCapabilities } from "../../test/capabilities";
import { createMockHostBridge } from "../../test/host-bridge";
import { createMockGlobalRpc, createMockProjectRpc } from "../../test/rpc";

const getSupportedProviders = vi.fn(async () => ({}));
const getModelSettings = vi.fn(async () => ({
  models: {
    text: { defaultModel: "", providers: {} },
    image: { defaultModel: "", providers: {} },
  },
  customProviders: [],
}));
const listMarketplacePrompts = vi.fn(async () => ({
  schemaVersion: 1,
  generatedAt: "2026-10-11T00:00:00Z",
  language: "zh-cn",
  prompts: [],
}));

const mockProjectRpc = createMockProjectRpc({
  "content.fileTree": vi.fn(async () => []),
});

const mockGlobalRpc = createMockGlobalRpc({
  "settings.supportedProviders": () => getSupportedProviders(),
  "settings.getModels": () => getModelSettings(),
  "marketplace.prompts": () => listMarketplacePrompts(),
});

vi.mock("../../lib/use-connection", () => ({
  useProjectRpc: () => mockProjectRpc,
  useGlobalRpc: () => mockGlobalRpc,
}));

const initial: LoadedAgentData = { raw: "---\nname: Test\n---\n\nprompt", theme: "" };

function renderForm(
  surface: Surface = "desktop",
  opts: { initial?: LoadedAgentData; mode?: "create" | "edit"; onSubmit?: (slug: string, content: string, theme: string) => Promise<void> } = {},
) {
  return renderWithProviders(
    <AgentDialogForm
      initial={opts.initial ?? initial}
      mode={opts.mode ?? "create"}
      onSubmit={opts.onSubmit ?? vi.fn(async () => {})}
      onCancel={vi.fn()}
    />,
    {
      bridge: createMockHostBridge({ surface }),
      queryClient: seedFullConnectionCapabilities(createTestQueryClient()),
    },
  );
}

describe("AgentDialogForm", () => {
  beforeEach(() => {
    getSupportedProviders.mockClear();
    getModelSettings.mockClear();
  });

  it("renders model and thinking level config on desktop surface", () => {
    renderForm("desktop");

    expect(screen.getByText("模型")).toBeVisible();
    expect(screen.getByText("思考强度")).toBeVisible();
    expect(document.querySelector("[data-prompt-templates-entry]")).not.toBeNull();
  });

  it("renders model config on web surface and fetches provider state from the server", () => {
    renderForm("web");

    expect(screen.getByText("模型")).toBeVisible();
    expect(screen.getByText("思考强度")).toBeVisible();
    expect(document.querySelector("[data-prompt-templates-entry]")).not.toBeNull();
  });

  it("shows prompt templates while hiding run_command tool on browser surface", async () => {
    const user = userEvent.setup();
    renderForm("browser");

    expect(document.querySelector("[data-prompt-templates-entry]")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: /高级操作/ }));
    expect(screen.queryByRole("button", { name: "运行命令" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "管理空间" })).toBeInTheDocument();
  });

  it("hides isolated YOLO switch while preserving yolo: true when editing a run_command agent on browser", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn<(slug: string, content: string, theme: string) => Promise<void>>(async () => {});
    const legacyRaw = "---\nname: Runner\ntools:\n  - read_file\n  - run_command\nyolo: true\n---\n\nprompt";
    renderForm("browser", { initial: { raw: legacyRaw, theme: "" }, mode: "edit", onSubmit });

    expect(screen.queryByText("自动执行")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const [, savedContent] = onSubmit.mock.calls[0];
    expect(savedContent).toContain("run_command");
    expect(savedContent).toContain("yolo: true");
  });

  it("refreshes model settings when cloud auth state changes on browser surface", async () => {
    const authListeners = new Set<(state: CloudAuthState) => void>();
    const unsubscribe = vi.fn();
    const { unmount } = renderWithProviders(
      <AgentDialogForm
        initial={initial}
        mode="create"
        onSubmit={vi.fn(async () => {})}
        onCancel={vi.fn()}
      />,
      {
        bridge: createMockHostBridge({
          surface: "browser",
          auth: {
            providers: ["github"],
            getAuthState: vi.fn(async () => ({ status: "signed-out" as const })),
            refreshAuthState: vi.fn(async () => ({ status: "signed-out" as const })),
            onAuthStateChange: (cb) => {
              authListeners.add(cb);
              return () => {
                authListeners.delete(cb);
                unsubscribe();
              };
            },
            signInWithOAuth: vi.fn(),
            signOut: vi.fn(async () => {}),
            consumeCallbackNotice: () => null,
          },
        }),
        queryClient: seedFullConnectionCapabilities(createTestQueryClient()),
      },
    );

    await waitFor(() => expect(getModelSettings).toHaveBeenCalledTimes(1));

    for (const cb of authListeners) {
      cb({
        status: "signed-in",
        user: { id: "u-1", email: null, displayName: "Ada", avatarUrl: null, provider: "github" },
      });
    }

    await waitFor(() => expect(getModelSettings).toHaveBeenCalledTimes(2));

    expect(authListeners.size).toBe(1);
    unmount();
    expect(authListeners.size).toBe(0);
    expect(unsubscribe).toHaveBeenCalled();
  });

  it("ignores stale initial getModelSettings response when a newer auth change settles first", async () => {
    const authListeners = new Set<(state: CloudAuthState) => void>();
    let resolveInitialSettings!: (value: Awaited<ReturnType<typeof getModelSettings>>) => void;
    let callIdx = 0;

    getSupportedProviders.mockResolvedValueOnce({
      spherse: {
        id: "spherse",
        name: "Spherse",
        auth: { type: "cloud", envKeys: [] },
        models: [
          {
            id: "deepseek-flash",
            name: "DeepSeek Flash",
            provider: "spherse",
            api: "openai-completions",
            reasoning: false,
            input: ["text"],
            contextWindow: 128000,
            maxTokens: 8192,
          },
        ],
      },
    } as never);
    getModelSettings
      .mockImplementationOnce(() => {
        callIdx += 1;
        return new Promise((resolve) => {
          resolveInitialSettings = resolve;
        });
      })
      .mockImplementationOnce(() => {
        callIdx += 1;
        return Promise.resolve({
          models: {
            text: { defaultModel: "spherse/deepseek-flash", providers: { spherse: { configured: true } } },
            image: { defaultModel: "", providers: {} },
          },
          customProviders: [],
        });
      });

    const user = userEvent.setup();
    renderWithProviders(
      <AgentDialogForm
        initial={initial}
        mode="create"
        onSubmit={vi.fn(async () => {})}
        onCancel={vi.fn()}
      />,
      {
        bridge: createMockHostBridge({
          surface: "browser",
          auth: {
            providers: ["github"],
            getAuthState: vi.fn(async () => ({ status: "signed-out" as const })),
            refreshAuthState: vi.fn(async () => ({ status: "signed-out" as const })),
            onAuthStateChange: (cb) => {
              authListeners.add(cb);
              return () => authListeners.delete(cb);
            },
            signInWithOAuth: vi.fn(),
            signOut: vi.fn(async () => {}),
            consumeCallbackNotice: () => null,
          },
        }),
        queryClient: seedFullConnectionCapabilities(createTestQueryClient()),
      },
    );

    await waitFor(() => expect(callIdx).toBe(1));

    for (const cb of authListeners) {
      cb({
        status: "signed-in",
        user: { id: "u-1", email: null, displayName: "Ada", avatarUrl: null, provider: "github" },
      });
    }
    await waitFor(() => expect(callIdx).toBe(2));

    resolveInitialSettings({
      models: {
        text: { defaultModel: "", providers: { spherse: { configured: false } } },
        image: { defaultModel: "", providers: {} },
      },
      customProviders: [],
    });

    const trigger = document.querySelector<HTMLElement>('[data-slot="combobox-trigger"]');
    expect(trigger).not.toBeNull();
    await user.click(trigger!);
    expect(await screen.findByText("DeepSeek Flash")).toBeVisible();
  });

  it("preserves unknown or legacy tool ids when editing and saving an existing agent", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn<(slug: string, content: string, theme: string) => Promise<void>>(async () => {});
    const legacyRaw = "---\nname: Legacy\ntools:\n  - read_file\n  - append_changelog\n---\n\nprompt";
    renderForm("desktop", { initial: { raw: legacyRaw, theme: "" }, mode: "edit", onSubmit });

    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    const [, savedContent] = onSubmit.mock.calls[0];
    expect(savedContent).toContain("read_file");
    expect(savedContent).toContain("append_changelog");
  });

  it("aligns tabs and content edges without extra mx-4 or px-4 inset", async () => {
    const user = userEvent.setup();
    renderForm("desktop");

    const tabsList = document.querySelector<HTMLElement>('[data-slot="tabs-list"]');
    const basicPanel = document.querySelector<HTMLElement>('[data-slot="tabs-content"]');
    expect(tabsList).not.toHaveClass("mx-4");
    expect(basicPanel).not.toHaveClass("px-4");

    await user.click(screen.getByRole("tab", { name: "个性化" }));
    const personalizationPanel = document.querySelector<HTMLElement>(
      '[data-slot="tabs-content"]:not([hidden])',
    );
    const themeFieldGroup = personalizationPanel?.querySelector<HTMLElement>('[data-slot="field-group"]');
    const themeTextarea = personalizationPanel?.querySelector<HTMLElement>('[data-slot="textarea"]');
    expect(personalizationPanel).not.toHaveClass("px-4");
    expect(personalizationPanel).toHaveClass("overflow-y-auto");
    expect(themeFieldGroup).not.toHaveClass("min-h-0");
    expect(themeTextarea).toHaveClass("field-sizing-fixed");
  });
});
