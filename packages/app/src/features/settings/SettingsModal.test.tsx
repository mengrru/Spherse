import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createMockHostBridge } from "../../test/host-bridge";
import { createTestQueryClient, renderWithProviders } from "../../test/render";
import { SettingsModal } from "./index";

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
});
