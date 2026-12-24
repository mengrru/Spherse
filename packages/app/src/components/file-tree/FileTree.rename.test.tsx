import { useState } from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FileTree } from "./index";
import { InlineNameInput } from "./InlineNameInput";
import { invalidateProjectFileQueries } from "../../queries/content";
import { renderWithProviders } from "../../test/render";
import { createMockProjectRpc, createMockResourceClient } from "../../test/rpc";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

const renameMock = vi.fn<(params: { path: string; to: string }) => Promise<{ ok: boolean }>>();
const touchMock = vi.fn<(params: { path: string }) => Promise<{ ok: boolean }>>();
const mkdirMock = vi.fn<(params: { path: string }) => Promise<{ ok: boolean }>>();
const deleteMock = vi.fn<(params: { path: string }) => Promise<{ ok: boolean }>>();

const fakeRpc = createMockProjectRpc({
  "content.rename": (params) => renameMock(params),
  "content.touch": (params) => touchMock(params),
  "content.mkdir": (params) => mkdirMock(params),
  "content.delete": (params) => deleteMock(params),
});
const fakeResources = createMockResourceClient();

vi.mock("../../lib/use-connection", () => ({
  useProjectRpc: () => fakeRpc,
  useResourceClient: () => fakeResources,
}));

const dirMap: Record<string, Array<{ name: string; type: "file" | "directory" }>> = {
  "": [
    { name: "docs", type: "directory" },
    { name: "a.md", type: "file" },
    { name: "b.md", type: "file" },
  ],
  docs: [{ name: "guide.md", type: "file" }],
};

vi.mock("../../queries/content", () => ({
  useProjectDirectory: (_projectId: string, _rpc: unknown, dirPath: string) => ({
    data: dirMap[dirPath] ?? [],
    isPending: false,
  }),
  useProjectFileTree: () => ({ data: [] }),
  invalidateProjectFileQueries: vi.fn(async () => {}),
}));

async function flushFrames(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
}

describe("FileTree inline rename and context menu focus management", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    renameMock.mockResolvedValue({ ok: true });
    touchMock.mockResolvedValue({ ok: true });
    mkdirMock.mockResolvedValue({ ok: true });
    deleteMock.mockResolvedValue({ ok: true });
  });

  it("keeps rename input mounted and focused when another element was focused before right-click", async () => {
    const user = userEvent.setup();
    const onRenamed = vi.fn();
    renderWithProviders(
      <div>
        <button type="button">external focus</button>
        <FileTree onSelectFile={() => {}} onRenamed={onRenamed} />
      </div>,
      { locale: "en" },
    );

    const externalBtn = screen.getByRole("button", { name: "external focus" });
    await user.click(externalBtn);
    expect(externalBtn).toHaveFocus();

    fireEvent.contextMenu(screen.getByText("a.md"));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    await flushFrames();

    const input = screen.getByDisplayValue("a.md");
    expect(input).toHaveFocus();

    await user.clear(input);
    await user.type(input, "renamed.md{Enter}");

    await waitFor(() => {
      expect(renameMock).toHaveBeenCalledWith({ path: "a.md", to: "renamed.md" });
    });
    expect(onRenamed).toHaveBeenCalledWith("a.md", "renamed.md");
    expect(invalidateProjectFileQueries).toHaveBeenCalledWith("p1", "a.md");
    expect(invalidateProjectFileQueries).toHaveBeenCalledWith("p1", "renamed.md");
  });

  it("keeps rename input mounted when previouslyFocusedElements holds an earlier connected element", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <div>
        <button type="button">external focus</button>
        <FileTree onSelectFile={() => {}} />
      </div>,
      { locale: "en" },
    );

    await user.click(screen.getByRole("button", { name: "external focus" }));
    fireEvent.contextMenu(screen.getByText("b.md"));
    await screen.findByRole("menuitem", { name: "Rename" });
    await user.keyboard("{Escape}");

    await user.click(screen.getByText("a.md"));
    fireEvent.contextMenu(screen.getByText("a.md"));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    await flushFrames();

    const input = screen.getByDisplayValue("a.md");
    expect(input).toHaveFocus();
  });

  it("renames an expanded directory while keeping focus on the inline input", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <div>
        <button type="button">external focus</button>
        <FileTree onSelectFile={() => {}} />
      </div>,
      { locale: "en" },
    );

    await user.click(screen.getByRole("button", { name: "docs" }));
    expect(screen.getByText("guide.md")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "external focus" }));

    fireEvent.contextMenu(screen.getByText("docs"));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    await flushFrames();

    const input = screen.getByDisplayValue("docs");
    expect(input).toHaveFocus();

    await user.clear(input);
    await user.type(input, "handbook{Enter}");

    await waitFor(() => {
      expect(renameMock).toHaveBeenCalledWith({ path: "docs", to: "handbook" });
    });
  });

  it("supports keyboard activation of Rename and New File without leaking Enter or losing focus", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <div>
        <button type="button">external focus</button>
        <FileTree onSelectFile={() => {}} />
      </div>,
      { locale: "en" },
    );

    await user.click(screen.getByRole("button", { name: "external focus" }));
    fireEvent.contextMenu(screen.getByText("a.md"));
    await screen.findByRole("menuitem", { name: "Rename" });
    await flushFrames();
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{Enter}");
    await flushFrames();

    expect(renameMock).not.toHaveBeenCalled();
    const renameInput = screen.getByDisplayValue("a.md");
    expect(renameInput).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "external focus" }));
    fireEvent.contextMenu(screen.getByText("a.md"));
    await screen.findByRole("menuitem", { name: "New File" });
    await flushFrames();
    await user.keyboard("{ArrowDown}{Enter}");
    await flushFrames();

    expect(touchMock).not.toHaveBeenCalled();
    const createInput = screen.getByRole("textbox");
    expect(createInput).toHaveFocus();
    await user.type(createInput, "kb.md{Enter}");
    await waitFor(() => {
      expect(touchMock).toHaveBeenCalledWith({ path: "kb.md" });
    });
  });

  it("keeps New File and New Folder inputs focused when external focus exists and restores focus on subsequent menu Escape", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <div>
        <button type="button">external focus</button>
        <FileTree onSelectFile={() => {}} />
      </div>,
      { locale: "en" },
    );

    const externalBtn = screen.getByRole("button", { name: "external focus" });
    await user.click(externalBtn);
    fireEvent.contextMenu(screen.getByText("a.md"));
    await user.click(await screen.findByRole("menuitem", { name: "New File" }));
    await flushFrames();

    const fileInput = screen.getByRole("textbox");
    expect(fileInput).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

    await user.click(externalBtn);
    fireEvent.contextMenu(screen.getByText("a.md"));
    await screen.findByRole("menuitem", { name: "Rename" });
    await user.keyboard("{Escape}");
    await flushFrames();
    expect(externalBtn).toHaveFocus();

    fireEvent.contextMenu(screen.getByText("docs"));
    await user.click(await screen.findByRole("menuitem", { name: "New Folder" }));
    await flushFrames();

    const folderInput = screen.getByRole("textbox");
    expect(folderInput).toHaveFocus();
    await user.type(folderInput, "sub{Enter}");
    await waitFor(() => {
      expect(mkdirMock).toHaveBeenCalledWith({ path: "docs/sub" });
    });
  });

  it("does not steal focus out of DeleteConfirmDialog, from outside clicks, or from externally focused action targets", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [splitOpen, setSplitOpen] = useState(false);
      return (
        <div>
          <button type="button">external focus</button>
          <input aria-label="outside input" />
          {splitOpen && <input aria-label="split target input" autoFocus />}
          <FileTree onSelectFile={() => {}} onSplitFile={() => setSplitOpen(true)} />
        </div>
      );
    }
    renderWithProviders(<Harness />, { locale: "en" });

    const externalBtn = screen.getByRole("button", { name: "external focus" });
    const outsideInput = screen.getByLabelText("outside input");

    await user.click(externalBtn);
    expect(externalBtn).toHaveFocus();

    fireEvent.contextMenu(screen.getByText("a.md"));
    await screen.findByRole("menuitem", { name: "Delete" });
    await user.click(outsideInput);
    await flushFrames();
    expect(outsideInput).toHaveFocus();

    await user.click(externalBtn);
    fireEvent.contextMenu(screen.getByText("a.md"));
    await user.click(await screen.findByRole("menuitem", { name: "Split" }));
    await flushFrames();
    expect(screen.getByLabelText("split target input")).toHaveFocus();

    await user.click(externalBtn);
    fireEvent.contextMenu(screen.getByText("a.md"));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("alertdialog");
    await flushFrames();
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("keeps rename input open when RPC fails and ignores mid-flight blur", async () => {
    const user = userEvent.setup();
    let rejectRename!: (err: Error) => void;
    renameMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectRename = reject;
        }),
    );

    renderWithProviders(
      <div>
        <button type="button">external focus</button>
        <FileTree onSelectFile={() => {}} />
      </div>,
      { locale: "en" },
    );

    await user.click(screen.getByRole("button", { name: "external focus" }));
    fireEvent.contextMenu(screen.getByText("a.md"));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    await flushFrames();

    const input = screen.getByDisplayValue("a.md");
    await user.clear(input);
    await user.type(input, "conflict.md{Enter}");
    expect(renameMock).toHaveBeenCalledTimes(1);

    fireEvent.blur(input);
    expect(screen.getByDisplayValue("conflict.md")).toBeInTheDocument();

    await act(async () => {
      rejectRename(new Error("Entry already exists"));
    });
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalled();
    });
    expect(screen.getByDisplayValue("conflict.md")).toBeInTheDocument();
  });
});

describe("InlineNameInput focus, blur, and IME guards", () => {
  it("ignores pre-rAF blur, cancels on post-rAF blur, and does not overwrite fast typing before first rAF", async () => {
    const queued: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      queued.push(cb);
      return queued.length;
    });
    const cancelSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    const flushNextRaf = () => {
      const batch = queued.splice(0, queued.length);
      for (const cb of batch) cb(performance.now());
    };

    try {
      const onCancel = vi.fn();
      const onSubmit = vi.fn();
      const { unmount } = renderWithProviders(
        <InlineNameInput depth={0} defaultValue="old.md" onSubmit={onSubmit} onCancel={onCancel} />,
        { locale: "en" },
      );

      const input = screen.getByDisplayValue<HTMLInputElement>("old.md");
      fireEvent.blur(input);
      expect(onCancel).not.toHaveBeenCalled();

      flushNextRaf();
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe("old.md".length);
      fireEvent.blur(input);
      expect(onCancel).not.toHaveBeenCalled();

      flushNextRaf();
      fireEvent.blur(input);
      expect(onCancel).toHaveBeenCalledTimes(1);

      unmount();
      queued.length = 0;

      renderWithProviders(
        <InlineNameInput depth={0} defaultValue="old.md" onSubmit={onSubmit} onCancel={onCancel} />,
        { locale: "en" },
      );
      const fastInput = screen.getByDisplayValue<HTMLInputElement>("old.md");
      fireEvent.change(fastInput, { target: { value: "Fast" } });
      fastInput.setSelectionRange(4, 4);
      flushNextRaf();
      expect(fastInput).toHaveValue("Fast");
      expect(fastInput.selectionStart).toBe(4);
      expect(fastInput.selectionEnd).toBe(4);
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });

  it("does not submit on Enter during IME composition via isComposing or composition events", () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    renderWithProviders(
      <InlineNameInput depth={0} defaultValue="笔记.md" onSubmit={onSubmit} onCancel={onCancel} />,
      { locale: "en" },
    );

    const input = screen.getByDisplayValue("笔记.md");
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter", isComposing: false });
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: "Enter", isComposing: false });
    expect(onSubmit).toHaveBeenCalledWith("笔记.md");
  });
});
