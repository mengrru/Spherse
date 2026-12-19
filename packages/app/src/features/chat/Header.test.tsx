import { fireEvent, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { AgentSummary } from "../../lib/types";
import { renderWithProviders } from "../../test/render";
import { Header } from "./Header";

const agent = { id: "a1", name: "Writer" } as unknown as AgentSummary;

describe("Chat Header", () => {
  it("exposes the data-chat-header theme hook and the agent name", () => {
    renderWithProviders(<Header agent={agent} />);
    const header = document.querySelector("[data-chat-header]");
    expect(header).not.toBeNull();
    expect(screen.getByText("Writer")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "关闭" })).not.toBeInTheDocument();
  });

  it("renders the close button when onClose is provided", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderWithProviders(<Header agent={agent} onClose={onClose} />);

    await user.click(screen.getByRole("button", { name: "关闭" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renders quick link buttons with basename labels and theme hook", () => {
    renderWithProviders(
      <Header
        agent={agent}
        quickLinks={["notes/world.md", "chars/hero.md"]}
        onQuickLink={vi.fn()}
      />,
    );
    expect(document.querySelector("[data-chat-quick-links]")).not.toBeNull();
    expect(screen.getByRole("button", { name: "world" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "hero" })).toBeInTheDocument();
  });

  it("calls onQuickLink with the full path on click", async () => {
    const user = userEvent.setup();
    const onQuickLink = vi.fn();
    renderWithProviders(
      <Header agent={agent} quickLinks={["notes/world.md"]} onQuickLink={onQuickLink} />,
    );

    await user.click(screen.getByRole("button", { name: "world" }));
    expect(onQuickLink).toHaveBeenCalledWith("notes/world.md");
  });

  it("marks the active quick link button", () => {
    renderWithProviders(
      <Header
        agent={agent}
        quickLinks={["notes/world.md", "chars/hero.md"]}
        activeQuickLink="notes/world.md"
        onQuickLink={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "world" }).className).toContain("bg-secondary");
    expect(screen.getByRole("button", { name: "hero" }).className).not.toContain("bg-secondary");
  });

  it("renders no quick links container when the list is empty", () => {
    renderWithProviders(<Header agent={agent} quickLinks={[]} />);
    expect(document.querySelector("[data-chat-quick-links]")).toBeNull();
  });

  it("deduplicates repeated quick link paths", () => {
    renderWithProviders(
      <Header agent={agent} quickLinks={["notes/world.md", "notes/world.md"]} />,
    );
    expect(screen.getAllByRole("button", { name: "world" })).toHaveLength(1);
  });

  it("falls back to the full path when the basename is empty", () => {
    renderWithProviders(<Header agent={agent} quickLinks={["notes/"]} />);
    expect(screen.getByTitle("notes/")).toBeInTheDocument();
  });

  it("keeps extension-less and dotfile basenames intact", () => {
    renderWithProviders(<Header agent={agent} quickLinks={["Makefile", ".gitignore"]} />);
    expect(screen.getByRole("button", { name: "Makefile" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: ".gitignore" })).toBeInTheDocument();
  });

  it("calls onFloat when double-clicking the header or agent name and sets select-none", async () => {
    const user = userEvent.setup();
    const onFloat = vi.fn();
    renderWithProviders(<Header agent={agent} onFloat={onFloat} />);

    const header = document.querySelector("[data-chat-header]")!;
    expect(header.className).toContain("select-none");

    await user.dblClick(header);
    expect(onFloat).toHaveBeenCalledTimes(1);

    await user.dblClick(screen.getByText("Writer"));
    expect(onFloat).toHaveBeenCalledTimes(2);
  });

  it("calls onFloat when double-clicking empty space inside quick links container", async () => {
    const user = userEvent.setup();
    const onFloat = vi.fn();
    renderWithProviders(
      <Header agent={agent} quickLinks={["notes/world.md"]} onQuickLink={vi.fn()} onFloat={onFloat} />,
    );

    const quickLinksContainer = document.querySelector("[data-chat-quick-links]")!;
    await user.dblClick(quickLinksContainer);
    expect(onFloat).toHaveBeenCalledTimes(1);
  });

  it("ignores double-clicks on quick link buttons (including text nodes) and close button (including svg)", async () => {
    const user = userEvent.setup();
    const onFloat = vi.fn();
    const onQuickLink = vi.fn();
    const onClose = vi.fn();
    renderWithProviders(
      <Header
        agent={agent}
        quickLinks={["notes/world.md"]}
        onQuickLink={onQuickLink}
        onFloat={onFloat}
        onClose={onClose}
      />,
    );

    const quickLinkBtn = screen.getByRole("button", { name: "world" });
    await user.dblClick(quickLinkBtn);
    fireEvent.doubleClick(quickLinkBtn.firstChild!);

    const closeBtn = screen.getByRole("button", { name: "关闭" });
    await user.dblClick(closeBtn);
    const closeSvg = closeBtn.querySelector("svg")!;
    fireEvent.doubleClick(closeSvg);

    expect(onFloat).not.toHaveBeenCalled();
  });

  it("does not apply select-none or throw on double-click when onFloat is omitted", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Header agent={agent} />);
    const header = document.querySelector("[data-chat-header]")!;
    expect(header.className).not.toContain("select-none");
    await user.dblClick(header);
  });
});
