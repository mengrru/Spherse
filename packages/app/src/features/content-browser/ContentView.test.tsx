import { act, renderHook, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { RpcErrorCode } from "@spherse/contracts";
import { RpcCallError } from "@spherse/rpc";
import { toast } from "sonner";
import { createMockHostBridge } from "../../test/host-bridge";
import { renderWithProviders } from "../../test/render";
import { createMockProjectRpc, createMockResourceClient } from "../../test/rpc";
import { ContentView } from "./ContentView";
import { FindScopeRoot } from "./FindScopeRoot";
import { useContentViewState } from "./hooks/useContentViewState";

const statContent = vi.fn();
const mockProjectRpc = createMockProjectRpc({
  "content.stat": (params) => statContent(params),
});
const mockResources = createMockResourceClient({
  getPreviewUrl: (path: string) => `http://localhost:5173/api/projects/p1/preview/${path}`,
});

vi.mock("../../lib/use-connection", () => ({
  useProjectRpc: () => mockProjectRpc,
  useResourceClient: () => mockResources,
  useConnection: () => ({ baseUrl: "http://localhost:5173", accessToken: null }),
}));

function baseProps(overrides: Record<string, unknown> = {}) {
  return {
    filePath: "notes/todo.md",
    content: "# hello",
    binary: false,
    loading: false,
    error: null,
    isMarkdown: true,
    isHtml: false,
    isImage: false,
    isVideo: false,
    htmlView: "source" as const,
    isEditing: false,
    editedContent: "",
    onEditedContentChange: vi.fn(),
    refreshKey: 0,
    ...overrides,
  };
}

describe("ContentView find gating", () => {
  it("binds Cmd/Ctrl+F to open the find bar when enabled", async () => {
    const user = userEvent.setup();
    renderWithProviders(<ContentView {...baseProps()} />, { bridge: createMockHostBridge() });

    expect(screen.queryByPlaceholderText("查找")).not.toBeInTheDocument();

    await user.type(document.body, "{Control>}f{/Control}");
    expect(screen.getByPlaceholderText("查找")).toBeInTheDocument();
  });

  it("does not open find for non-searchable views (binary content)", async () => {
    const user = userEvent.setup();
    renderWithProviders(<ContentView {...baseProps({ binary: true, content: null })} />, { bridge: createMockHostBridge() });

    await user.type(document.body, "{Control>}f{/Control}");
    expect(screen.queryByPlaceholderText("查找")).not.toBeInTheDocument();
  });

  it("does not open find for html preview views", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <ContentView {...baseProps({ isMarkdown: false, isHtml: true, htmlView: "preview", content: "<p>x</p>" })} />,
      { bridge: createMockHostBridge() },
    );

    await user.type(document.body, "{Control>}f{/Control}");
    expect(screen.queryByPlaceholderText("查找")).not.toBeInTheDocument();
  });

  it("supports a parent-controlled findOpen and falls back to internal state", () => {
    const onFindOpenChange = vi.fn();
    renderWithProviders(
      <ContentView {...baseProps({ findOpen: true, onFindOpenChange })} />,
      { bridge: createMockHostBridge() },
    );
    expect(screen.getByPlaceholderText("查找")).toBeInTheDocument();
  });

  it("closes find when the view becomes non-searchable", async () => {
    const onFindOpenChange = vi.fn();
    const view = renderWithProviders(
      <ContentView {...baseProps({ findOpen: true, onFindOpenChange })} />,
      { bridge: createMockHostBridge() },
    );
    expect(screen.getByPlaceholderText("查找")).toBeInTheDocument();

    view.rerender(<ContentView {...baseProps({ findOpen: true, onFindOpenChange, binary: true, content: null })} />);
    await vi.waitFor(() => expect(onFindOpenChange).toHaveBeenCalledWith(false));
    expect(screen.queryByPlaceholderText("查找")).not.toBeInTheDocument();
  });
});

describe("ContentView find scope", () => {
  function TwoViews() {
    return (
      <>
        <FindScopeRoot data-testid="left">
          <button type="button">left-header</button>
          <ContentView {...baseProps({ filePath: "left.md", content: "left" })} />
        </FindScopeRoot>
        <FindScopeRoot data-testid="right">
          <button type="button">right-header</button>
          <ContentView {...baseProps({ filePath: "right.md", content: "right" })} />
        </FindScopeRoot>
      </>
    );
  }

  it("opens find only in the most recently interacted scope", async () => {
    const user = userEvent.setup();
    renderWithProviders(<TwoViews />, { bridge: createMockHostBridge() });

    await user.click(screen.getByRole("button", { name: "left-header" }));
    await user.keyboard("{Control>}f{/Control}");
    expect(screen.getAllByPlaceholderText("查找")).toHaveLength(1);
    expect(screen.getByTestId("left")).toContainElement(screen.getByPlaceholderText("查找"));
  });

  it("falls back to the latest mounted scope before any interaction", async () => {
    const user = userEvent.setup();
    renderWithProviders(<TwoViews />, { bridge: createMockHostBridge() });

    await user.keyboard("{Control>}f{/Control}");
    expect(screen.getAllByPlaceholderText("查找")).toHaveLength(1);
    expect(screen.getByTestId("right")).toContainElement(screen.getByPlaceholderText("查找"));
  });

  it("does not open find after interacting outside every scope", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <>
        <TwoViews />
        <textarea aria-label="composer" />
      </>,
      { bridge: createMockHostBridge() },
    );

    await user.click(screen.getByRole("button", { name: "right-header" }));
    await user.click(screen.getByRole("textbox", { name: "composer" }));
    await user.keyboard("{Control>}f{/Control}");
    expect(screen.queryByPlaceholderText("查找")).toBeNull();
  });

  it("falls back to a remaining scope after the active one unmounts", async () => {
    const user = userEvent.setup();
    const view = renderWithProviders(<TwoViews />, { bridge: createMockHostBridge() });
    await user.click(screen.getByRole("button", { name: "right-header" }));

    view.rerender(
      <FindScopeRoot data-testid="left">
        <ContentView {...baseProps({ filePath: "left.md", content: "left" })} />
      </FindScopeRoot>,
    );
    await user.keyboard("{Control>}f{/Control}");
    expect(screen.getByTestId("left")).toContainElement(screen.getByPlaceholderText("查找"));
  });
});

describe("ContentView internal links", () => {
  it("delegates internal links to onOpenFile via content.stat when provided", async () => {
    const user = userEvent.setup();
    const onOpenFile = vi.fn();
    statContent.mockResolvedValue({ size: 128, mtime: 1, isDirectory: false });
    renderWithProviders(
      <ContentView {...baseProps({ content: "[other](other.md)", onOpenFile })} />,
      { bridge: createMockHostBridge(), route: "/project/p1/content?path=notes%2Ftodo.md" },
    );

    await user.click(screen.getByRole("link", { name: "other" }));
    await vi.waitFor(() => expect(onOpenFile).toHaveBeenCalledWith("notes/other.md"));
  });

  it("shows loadError toast when an internal link points to a directory", async () => {
    const user = userEvent.setup();
    const onOpenFile = vi.fn();
    const errorSpy = vi.spyOn(toast, "error").mockImplementation(() => "");
    statContent.mockResolvedValueOnce({ size: 0, mtime: 1, isDirectory: true });

    renderWithProviders(
      <ContentView {...baseProps({ content: "[dir](subdir)", onOpenFile })} />,
      { bridge: createMockHostBridge(), route: "/project/p1/content?path=notes%2Ftodo.md" },
    );

    await user.click(screen.getByRole("link", { name: "dir" }));
    await vi.waitFor(() => expect(errorSpy).toHaveBeenCalledTimes(1));
    expect(onOpenFile).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("shows linkNotFound toast on AppNotFound and generic loadError toast on unexpected errors", async () => {
    const user = userEvent.setup();
    const onOpenFile = vi.fn();
    const errorSpy = vi.spyOn(toast, "error").mockImplementation(() => "");

    statContent.mockRejectedValueOnce(new RpcCallError("not found", RpcErrorCode.AppNotFound));
    renderWithProviders(
      <ContentView {...baseProps({ content: "[missing](missing.md)", onOpenFile })} />,
      { bridge: createMockHostBridge(), route: "/project/p1/content?path=notes%2Ftodo.md" },
    );

    await user.click(screen.getByRole("link", { name: "missing" }));
    await vi.waitFor(() => expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("notes/missing.md")));
    expect(onOpenFile).not.toHaveBeenCalled();

    errorSpy.mockClear();
    statContent.mockRejectedValueOnce(new RpcCallError("offline", RpcErrorCode.InternalError));
    await user.click(screen.getByRole("link", { name: "missing" }));
    await vi.waitFor(() => expect(errorSpy).toHaveBeenCalledTimes(1));
    expect(errorSpy.mock.calls[0][0]).not.toContain("notes/missing.md");
    expect(onOpenFile).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe("ContentView video rendering", () => {
  it("renders video preview after metadata finishes loading and disables find", async () => {
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const loadSpy = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    const user = userEvent.setup();
    try {
      const view = renderWithProviders(
        <ContentView
          {...baseProps({
            filePath: "clips/demo.webm",
            isMarkdown: false,
            isVideo: true,
            binary: true,
            loading: true,
            content: null,
          })}
        />,
        { bridge: createMockHostBridge() },
      );

      expect(screen.queryByLabelText("demo.webm")).not.toBeInTheDocument();

      view.rerender(
        <ContentView
          {...baseProps({
            filePath: "clips/demo.webm",
            isMarkdown: false,
            isVideo: true,
            binary: true,
            loading: false,
            content: "",
          })}
        />,
      );

      const video = screen.getByLabelText("demo.webm");
      expect(video.tagName).toBe("VIDEO");

      await user.type(document.body, "{Control>}f{/Control}");
      expect(screen.queryByPlaceholderText("查找")).not.toBeInTheDocument();
      view.unmount();
    } finally {
      pauseSpy.mockRestore();
      loadSpy.mockRestore();
    }
  });
});

describe("ContentView loading stability", () => {
  it("mounts html preview and image views immediately while file metadata is loading", () => {
    const htmlView = renderWithProviders(
      <ContentView
        {...baseProps({
          filePath: "demo.html",
          isMarkdown: false,
          isHtml: true,
          htmlView: "preview",
          loading: true,
          content: null,
        })}
      />,
      { bridge: createMockHostBridge() },
    );
    expect(screen.getByTitle("HTML Preview")).toBeInTheDocument();
    expect(screen.queryByText("加载中...")).not.toBeInTheDocument();
    htmlView.unmount();

    renderWithProviders(
      <ContentView
        {...baseProps({
          filePath: "pic.png",
          isMarkdown: false,
          isImage: true,
          loading: true,
          content: null,
        })}
      />,
      { bridge: createMockHostBridge() },
    );
    expect(screen.getByAltText("pic.png")).toBeInTheDocument();
    expect(screen.queryByText("加载中...")).not.toBeInTheDocument();
  });

  it("delays the loading label for text views so fast reads do not flash", () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderWithProviders(
        <ContentView {...baseProps({ loading: true, content: null })} />,
        { bridge: createMockHostBridge() },
      );
      expect(screen.queryByText("加载中...")).not.toBeInTheDocument();

      act(() => vi.advanceTimersByTime(150));
      expect(screen.getByText("加载中...")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not bump refreshKey on initial load and only bumps on subsequent data updates", () => {
    const { result, rerender } = renderHook(
      ({ dataUpdatedAt }) =>
        useContentViewState({
          filePath: "demo.html",
          binary: false,
          loading: dataUpdatedAt === 0,
          error: null,
          dataUpdatedAt,
          reload: vi.fn(),
        }),
      { initialProps: { dataUpdatedAt: 0 } },
    );

    expect(result.current.refreshKey).toBe(0);

    rerender({ dataUpdatedAt: 1000 });
    expect(result.current.refreshKey).toBe(0);

    rerender({ dataUpdatedAt: 2000 });
    expect(result.current.refreshKey).toBe(1);
  });
});
