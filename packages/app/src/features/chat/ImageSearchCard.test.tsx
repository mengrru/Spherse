import { fireEvent, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ImageSearchCardItem } from "@spherse/core";
import { renderWithProviders } from "../../test/render";
import { createMockHostBridge } from "../../test/host-bridge";
import { ImageSearchCardRenderer } from "./ImageSearchCard";
import type { ImageSearchCard } from "./types";

function makeItem(i: number, overrides: Partial<ImageSearchCardItem> = {}): ImageSearchCardItem {
  return {
    title: `Result ${i}`,
    pageUrl: `https://example.com/page-${i}`,
    thumbnailUrl: `https://cdn.deepseek.com/thumb-${i}.jpg`,
    imageUrl: `https://cdn.deepseek.com/full-${i}.jpg`,
    originUrl: `https://origin.example.com/img-${i}.jpg`,
    imageAlt: `Alt ${i}`,
    snippet: `Snippet for item ${i}`,
    siteName: `Site ${i}`,
    ...overrides,
  };
}

function renderCard(card: ImageSearchCard, openExternal = vi.fn().mockResolvedValue(undefined)) {
  const bridge = createMockHostBridge({ openExternal });
  return {
    openExternal,
    ...renderWithProviders(<ImageSearchCardRenderer card={card} />, { bridge }),
  };
}

describe("ImageSearchCardRenderer", () => {
  it("renders nothing when items is empty", () => {
    const { container } = renderCard({ type: "image_search", mode: "text", query: "empty", items: [] });
    expect(container.firstChild).toBeNull();
  });

  it("caps initial visible thumbnails at 8 and toggles expand/collapse", async () => {
    const user = userEvent.setup();
    const items = Array.from({ length: 10 }, (_, idx) => makeItem(idx + 1));
    renderCard({ type: "image_search", mode: "text", query: "cats", items });

    expect(screen.getByText("cats")).toBeInTheDocument();
    expect(screen.getAllByRole("img")).toHaveLength(8);

    await user.click(screen.getByRole("button", { name: /10/ }));
    expect(screen.getAllByRole("img")).toHaveLength(10);

    await user.click(screen.getByRole("button", { name: /收起|Show less/ }));
    expect(screen.getAllByRole("img")).toHaveLength(8);
  });

  it("falls back through thumbnailUrl -> imageUrl -> originUrl -> placeholder on error", () => {
    renderCard({
      type: "image_search",
      mode: "text",
      query: "fallback",
      items: [makeItem(1)],
    });

    const img = screen.getByAltText("Alt 1") as HTMLImageElement;
    expect(img.src).toBe("https://cdn.deepseek.com/thumb-1.jpg");

    fireEvent.error(img);
    expect((screen.getByAltText("Alt 1") as HTMLImageElement).src).toBe(
      "https://cdn.deepseek.com/full-1.jpg",
    );

    fireEvent.error(screen.getByAltText("Alt 1"));
    expect((screen.getByAltText("Alt 1") as HTMLImageElement).src).toBe(
      "https://origin.example.com/img-1.jpg",
    );

    fireEvent.error(screen.getByAltText("Alt 1"));
    expect(screen.getByText(/图片暂不可用|Image unavailable/)).toBeInTheDocument();
  });

  it("opens preview dialog on thumbnail click and opens source URL safely", async () => {
    const user = userEvent.setup();
    const openExternal = vi.fn().mockResolvedValue(undefined);
    renderCard(
      {
        type: "image_search",
        mode: "image",
        items: [makeItem(1)],
      },
      openExternal,
    );

    await user.click(screen.getByRole("button", { name: /Result 1/ }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Snippet for item 1")).toBeInTheDocument();

    const openButtons = screen.getAllByRole("button", { name: /打开来源页|Open source/ });
    await user.click(openButtons[openButtons.length - 1]);
    expect(openExternal).toHaveBeenCalledWith("https://example.com/page-1");

    const dialogImgs = screen.getAllByAltText("Alt 1") as HTMLImageElement[];
    const dialogImg = dialogImgs[dialogImgs.length - 1];
    expect(dialogImg.src).toBe("https://cdn.deepseek.com/full-1.jpg");
    fireEvent.error(dialogImg);
    expect((screen.getAllByAltText("Alt 1").at(-1) as HTMLImageElement).src).toBe(
      "https://origin.example.com/img-1.jpg",
    );
  });

  it("opens source from tile button and hides external link when pageUrl is empty", async () => {
    const user = userEvent.setup();
    const openExternal = vi.fn().mockResolvedValue(undefined);
    renderCard(
      {
        type: "image_search",
        mode: "text",
        query: "links",
        items: [makeItem(1), makeItem(2, { pageUrl: "" })],
      },
      openExternal,
    );

    const sourceButtons = screen.getAllByRole("button", { name: /打开来源页|Open source/ });
    expect(sourceButtons).toHaveLength(1);
    await user.click(sourceButtons[0]);
    expect(openExternal).toHaveBeenCalledWith("https://example.com/page-1");
  });
});
