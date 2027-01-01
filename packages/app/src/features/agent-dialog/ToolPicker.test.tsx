import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../../test/render";
import { createMockHostBridge } from "../../test/host-bridge";
import { ToolPicker } from "./ToolPicker";

describe("ToolPicker", () => {
  it("shows aria-pressed=mixed and partial count for legacy agents with only web_search", async () => {
    const user = userEvent.setup();
    const onToggleGroup = vi.fn();

    renderWithProviders(
      <ToolPicker selectedTools={["web_search"]} onToggleGroup={onToggleGroup} />,
      { bridge: createMockHostBridge() },
    );

    const webToolsBtn = screen.getByRole("button", { name: /联网搜索与抓取|Web Search & Fetch/ });
    expect(webToolsBtn).toHaveAttribute("aria-pressed", "mixed");
    expect(webToolsBtn).toHaveTextContent("1/3");

    const ocrBtn = screen.getByRole("button", { name: /文档 OCR 识别|Document OCR/ });
    expect(ocrBtn).toHaveAttribute("aria-pressed", "false");

    await user.click(webToolsBtn);
    expect(onToggleGroup).toHaveBeenCalledWith(["web_search", "image_search", "fetch_url"]);
  });

  it("marks web tools group as pressed when all three tools are enabled", () => {
    renderWithProviders(
      <ToolPicker
        selectedTools={["web_search", "image_search", "fetch_url", "ocr_document"]}
        onToggleGroup={vi.fn()}
      />,
      { bridge: createMockHostBridge() },
    );

    const webToolsBtn = screen.getByRole("button", { name: /联网搜索与抓取|Web Search & Fetch/ });
    expect(webToolsBtn).toHaveAttribute("aria-pressed", "true");
    expect(webToolsBtn).not.toHaveTextContent("3/3");

    const ocrBtn = screen.getByRole("button", { name: /文档 OCR 识别|Document OCR/ });
    expect(ocrBtn).toHaveAttribute("aria-pressed", "true");
  });
});
