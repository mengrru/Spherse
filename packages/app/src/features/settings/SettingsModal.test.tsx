import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Surface } from "../../lib/host-bridge";
import { useSettingsStore } from "../../stores/settings-store";
import { createMockHostBridge } from "../../test/host-bridge";
import { createTestQueryClient, renderWithProviders } from "../../test/render";
import { SettingsModal } from "./index";

afterEach(() => {
  useSettingsStore.setState({
    loaded: false,
    locale: "zh-CN",
    theme: "system",
    tabsEnabled: true,
    debugToolsEnabled: false,
    closeToTray: true,
  });
});

describe("SettingsModal model tabs layout", () => {
  it("keeps the models tab scrollable when advanced settings expand and enforces a minimum height on the provider list", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SettingsModal onClose={vi.fn()} />, {
      bridge: createMockHostBridge({ surface: "desktop" }),
      queryClient: createTestQueryClient(),
    });

    const modelsPanel = document.querySelector<HTMLElement>('[data-slot="tabs-content"]:not([hidden])');
    expect(modelsPanel).toHaveClass("flex", "flex-col", "min-h-0", "overflow-y-auto");

    await user.click(screen.getByRole("button", { name: "高级设置" }));
    expect(screen.getByRole("spinbutton", { name: "Temperature" })).toBeVisible();

    const addCustomBtn = screen.getByRole("button", { name: "添加自定义供应商" });
    const providerList = addCustomBtn.previousElementSibling;
    expect(providerList).toHaveClass("min-h-52", "flex-1", "overflow-y-auto");

    await user.click(screen.getByRole("tab", { name: "生图模型" }));
    const imagePanel = document.querySelector<HTMLElement>('[data-slot="tabs-content"]:not([hidden])');
    expect(imagePanel).toHaveClass("flex", "flex-col", "min-h-0", "overflow-y-auto");
  });

  it.each<Surface>(["desktop", "browser", "web"])(
    "shows appearance selector in General tab on %s and persists changes via bridge.prefs",
    async (surface) => {
      const user = userEvent.setup();
      const savePrefs = vi.fn(async () => true);
      const bridge = createMockHostBridge({
        surface,
        prefs: {
          getPrefs: vi.fn(async () => ({ locale: "zh-CN", tabsEnabled: true, theme: "system" as const })),
          savePrefs,
        },
      });
      renderWithProviders(<SettingsModal onClose={vi.fn()} />, {
        bridge,
        queryClient: createTestQueryClient(),
      });

      await user.click(screen.getByRole("tab", { name: "通用" }));
      const selects = screen.getAllByRole("combobox");
      const appearanceSelect = selects.find((el) =>
        Array.from((el as HTMLSelectElement).options).some((o) => o.value === "dark"),
      ) as HTMLSelectElement | undefined;
      expect(appearanceSelect).toBeDefined();
      expect(appearanceSelect).toBeVisible();
      expect(appearanceSelect?.value).toBe("system");

      await user.selectOptions(appearanceSelect!, "dark");
      expect(useSettingsStore.getState().theme).toBe("dark");
      expect(savePrefs).toHaveBeenCalledWith({
        locale: "zh-CN",
        tabsEnabled: true,
        theme: "dark",
      });
    },
  );
});
