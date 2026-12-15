import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { stubMatchMedia, type MatchMediaController } from "../../test/match-media";
import { renderWithProviders } from "../../test/render";
import { Header, type HeaderEditing } from "./Header";

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

function baseProps(overrides: Record<string, unknown> = {}) {
  return {
    filePath: "notes/a.md",
    isHtml: false,
    htmlView: "preview" as const,
    findable: true,
    onClose: vi.fn(),
    onHtmlViewChange: vi.fn(),
    onRefresh: vi.fn(),
    onFindToggle: vi.fn(),
    ...overrides,
  };
}

function editing(overrides: Partial<HeaderEditing> = {}): HeaderEditing {
  return {
    isDirty: false,
    isEditing: false,
    isEditable: true,
    saving: false,
    onEnter: vi.fn(),
    onCancel: vi.fn(),
    onSave: vi.fn(),
    ...overrides,
  };
}

describe("content-browser Header", () => {
  it("omits back, split, unsplit and edit controls when not provided", () => {
    renderWithProviders(<Header {...baseProps()} />, { locale: "en" });
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Split" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Return to main window" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("renders back, split and edit controls when provided", async () => {
    const onSplit = vi.fn();
    renderWithProviders(
      <Header {...baseProps({ onBack: vi.fn(), onSplit, editing: editing() })} />,
      { locale: "en" },
    );
    expect(screen.getByRole("button", { name: "Back" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Split" }));
    expect(onSplit).toHaveBeenCalled();
  });

  it("places split before all text buttons for html files", () => {
    renderWithProviders(
      <Header {...baseProps({ isHtml: true, onSplit: vi.fn(), editing: editing() })} />,
      { locale: "en" },
    );
    const split = screen.getByRole("button", { name: "Split" });
    for (const name of ["Preview", "Source", "Edit"]) {
      const other = screen.getByRole("button", { name });
      expect(split.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("renders unsplit in the split button slot when provided", async () => {
    const onUnsplit = vi.fn();
    renderWithProviders(<Header {...baseProps({ onUnsplit })} />, { locale: "en" });
    expect(screen.queryByRole("button", { name: "Split" })).toBeNull();
    const unsplit = screen.getByRole("button", { name: "Return to main window" });
    const find = screen.getByRole("button", { name: "Find" });
    const close = screen.getByRole("button", { name: "Close" });
    expect(unsplit.compareDocumentPosition(find) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(unsplit.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.click(unsplit);
    expect(onUnsplit).toHaveBeenCalled();
  });

  it("hides split and close while editing", () => {
    renderWithProviders(
      <Header {...baseProps({ onSplit: vi.fn(), editing: editing({ isEditing: true, isDirty: true }) })} />,
      { locale: "en" },
    );
    expect(screen.queryByRole("button", { name: "Split" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("keeps find and edit buttons mounted but disabled while loading", () => {
    renderWithProviders(
      <Header
        {...baseProps({
          findable: true,
          findDisabled: true,
          editing: editing({ isEditable: true, disabled: true }),
        })}
      />,
      { locale: "en" },
    );
    expect(screen.getByRole("button", { name: "Find" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Edit" })).toBeDisabled();
  });
});

describe("content-browser Header (narrow viewport)", () => {
  let media: MatchMediaController | null = null;
  let originalClipboard: PropertyDescriptor | undefined;
  let clipboardOverridden = false;

  afterEach(() => {
    media?.restore();
    media = null;
    if (clipboardOverridden) {
      if (originalClipboard) {
        Object.defineProperty(navigator, "clipboard", originalClipboard);
      } else {
        delete (navigator as unknown as { clipboard?: unknown }).clipboard;
      }
      clipboardOverridden = false;
      originalClipboard = undefined;
    }
    vi.clearAllMocks();
  });

  function enableNarrow() {
    media = stubMatchMedia({ "(max-width: 767px)": true });
  }

  function stubClipboard(value: { writeText: (text: string) => Promise<void> } | undefined) {
    if (!clipboardOverridden) {
      originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
      clipboardOverridden = true;
    }
    Object.defineProperty(navigator, "clipboard", {
      value,
      writable: true,
      configurable: true,
    });
  }

  it("shows basename, removes back, keeps close outside, and tucks other actions into the menu", async () => {
    enableNarrow();
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard({ writeText });
    const onRefresh = vi.fn();
    const onFindToggle = vi.fn();
    const onClose = vi.fn();
    const editProps = editing();

    renderWithProviders(
      <Header
        {...baseProps({
          filePath: "docs/nested/guide.md",
          onBack: vi.fn(),
          onSplit: vi.fn(),
          onClose,
          onRefresh,
          onFindToggle,
          editing: editProps,
        })}
      />,
      { locale: "en" },
    );

    const title = screen.getByText("guide.md");
    expect(title).toHaveAttribute("title", "docs/nested/guide.md");
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Split" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Find" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy path" })).toBeNull();

    const moreButton = screen.getByRole("button", { name: "More actions" });
    const closeButton = screen.getByRole("button", { name: "Close" });
    expect(moreButton).toBeInTheDocument();
    expect(closeButton).toBeInTheDocument();

    await user.click(moreButton);
    await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
    expect(editProps.onEnter).toHaveBeenCalledTimes(1);

    await user.click(moreButton);
    await user.click(await screen.findByRole("menuitem", { name: "Find" }));
    expect(onFindToggle).toHaveBeenCalledTimes(1);

    await user.click(moreButton);
    await user.click(await screen.findByRole("menuitem", { name: "Refresh" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    await user.click(moreButton);
    await user.click(await screen.findByRole("menuitem", { name: "Copy path" }));
    expect(writeText).toHaveBeenCalledWith("docs/nested/guide.md");
    await vi.waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("Path copied");
    });

    await user.click(closeButton);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("omits edit and find menu items for non-editable, non-findable files", async () => {
    enableNarrow();
    const user = userEvent.setup();
    renderWithProviders(
      <Header
        {...baseProps({
          filePath: "assets/photo.png",
          findable: false,
          editing: editing({ isEditable: false }),
        })}
      />,
      { locale: "en" },
    );

    await user.click(screen.getByRole("button", { name: "More actions" }));
    expect(await screen.findByRole("menuitem", { name: "Refresh" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Find" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Copy path" })).toBeInTheDocument();
  });

  it("shows cancel and save and hides more/close while editing on narrow viewports", async () => {
    enableNarrow();
    const user = userEvent.setup();
    const editProps = editing({ isEditing: true, isDirty: true });
    renderWithProviders(
      <Header {...baseProps({ filePath: "docs/notes.md", onBack: vi.fn(), editing: editProps })} />,
      { locale: "en" },
    );

    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    expect(screen.getByText("●")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(editProps.onCancel).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(editProps.onSave).toHaveBeenCalledTimes(1);
  });

  it("handles clipboard rejection and missing clipboard gracefully without showing copied toast", async () => {
    enableNarrow();
    const user = userEvent.setup();
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    stubClipboard({ writeText });

    const { rerender } = renderWithProviders(
      <Header {...baseProps({ filePath: "docs/a.md" })} />,
      { locale: "en" },
    );

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Copy path" }));
    expect(writeText).toHaveBeenCalledWith("docs/a.md");
    await Promise.resolve();
    expect(toast.success).not.toHaveBeenCalled();

    stubClipboard(undefined);
    rerender(<Header {...baseProps({ filePath: "docs/b.md" })} />);
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Copy path" }));
    expect(toast.success).not.toHaveBeenCalled();
  });
});
