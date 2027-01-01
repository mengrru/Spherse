import { act, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "../../stores/settings-store";
import { createMockHostBridge } from "../../test/host-bridge";
import { stubMatchMedia, type MatchMediaController } from "../../test/match-media";
import { createTestQueryClient, renderWithProviders } from "../../test/render";
import { createMockProjectRpc, createMockResourceClient } from "../../test/rpc";
import { ContentBrowser } from "./index";

const readContent = vi.fn();
const statContent = vi.fn();
const mockProjectRpc = createMockProjectRpc({
  "content.read": (params) => readContent(params),
  "content.stat": (params) => statContent(params),
  "content.save": vi.fn(),
});
const mockResources = createMockResourceClient({
  getPreviewUrl: (path: string) => `http://localhost:5173/api/projects/p1/preview/${path}`,
});

vi.mock("../../lib/use-connection", () => ({
  useProjectRpc: () => mockProjectRpc,
  useResourceClient: () => mockResources,
  useConnection: () => ({ baseUrl: "http://localhost:5173", accessToken: null }),
}));

vi.mock("./hooks/useLeaveGuard", () => ({
  useLeaveGuard: () => ({
    open: false,
    onOpenChange: vi.fn(),
    confirm: vi.fn(),
  }),
}));

describe("ContentBrowser responsive header and html floating close", () => {
  let media: MatchMediaController | null = null;

  beforeEach(() => {
    readContent.mockReset();
    statContent.mockReset();
    useSettingsStore.setState({ loaded: true, tabsEnabled: true });
  });

  afterEach(() => {
    media?.restore();
    media = null;
    vi.clearAllMocks();
  });

  function renderBrowser(filePath: string, onClose = vi.fn()) {
    const queryClient = createTestQueryClient();
    const view = renderWithProviders(
      <ContentBrowser filePath={filePath} onBack={vi.fn()} onClose={onClose} />,
      {
        bridge: createMockHostBridge(),
        queryClient,
        locale: "en",
        route: `/project/p1/content?path=${encodeURIComponent(filePath)}`,
      },
    );
    return { ...view, onClose };
  }

  it("hides header and does not show floating close on narrow HTML when tabs are enabled", async () => {
    media = stubMatchMedia({ "(max-width: 767px)": true });
    readContent.mockResolvedValue({ path: "page.html", content: "<h1>Hi</h1>", binary: false });

    renderBrowser("page.html");

    await waitFor(() => {
      expect(screen.getByTitle("HTML Preview")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    expect(document.querySelector("[data-content-browser-float-close]")).toBeNull();
  });

  it("does not flash floating close on narrow HTML before settings finish loading", async () => {
    media = stubMatchMedia({ "(max-width: 767px)": true });
    useSettingsStore.setState({ loaded: false, tabsEnabled: true });
    readContent.mockResolvedValue({ path: "page.html", content: "<h1>Hi</h1>", binary: false });

    renderBrowser("page.html");

    await waitFor(() => {
      expect(screen.getByTitle("HTML Preview")).toBeInTheDocument();
    });
    expect(document.querySelector("[data-content-browser-float-close]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  });

  it("hides header and renders only floating close on narrow HTML when tabs are disabled", async () => {
    media = stubMatchMedia({ "(max-width: 767px)": true });
    useSettingsStore.setState({ loaded: true, tabsEnabled: false });
    readContent.mockResolvedValue({ path: "page.html", content: "<h1>Hi</h1>", binary: false });
    const user = userEvent.setup();

    const { onClose } = renderBrowser("page.html");

    await waitFor(() => {
      expect(screen.getByTitle("HTML Preview")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();

    const floatClose = document.querySelector("[data-content-browser-float-close]");
    expect(floatClose).not.toBeNull();
    const closeBtn = screen.getByRole("button", { name: "Close" });
    expect(closeBtn).toBe(floatClose);

    await user.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows narrow header without floating close for non-HTML files when tabs are disabled", async () => {
    media = stubMatchMedia({ "(max-width: 767px)": true });
    useSettingsStore.setState({ loaded: true, tabsEnabled: false });
    readContent.mockResolvedValue({ path: "docs/readme.md", content: "# Hello", binary: false });

    renderBrowser("docs/readme.md");

    await waitFor(() => {
      expect(screen.getByText("Hello")).toBeInTheDocument();
    });
    expect(document.querySelector("[data-content-browser-float-close]")).toBeNull();
    expect(screen.getByText("readme.md")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "More actions" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("keeps full desktop header on wide viewports for HTML files", async () => {
    media = stubMatchMedia({ "(max-width: 767px)": false });
    useSettingsStore.setState({ loaded: true, tabsEnabled: false });
    readContent.mockResolvedValue({ path: "page.html", content: "<h1>Hi</h1>", binary: false });

    renderBrowser("page.html");

    await waitFor(() => {
      expect(screen.getByTitle("HTML Preview")).toBeInTheDocument();
    });
    expect(document.querySelector("[data-content-browser-float-close]")).toBeNull();
    expect(screen.getByRole("button", { name: "Back" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Preview" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Source" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
  });

  it("falls back to preview when shrinking from wide HTML source view to narrow", async () => {
    media = stubMatchMedia({ "(max-width: 767px)": false });
    useSettingsStore.setState({ loaded: true, tabsEnabled: false });
    readContent.mockResolvedValue({ path: "page.html", content: "<h1>Hi</h1>", binary: false });
    const user = userEvent.setup();

    renderBrowser("page.html");

    await waitFor(() => {
      expect(screen.getByTitle("HTML Preview")).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: "Source" }));
    expect(screen.getByText("<h1>Hi</h1>")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Find" }));
    expect(screen.getByPlaceholderText("Find")).toBeInTheDocument();

    act(() => {
      media?.setViewport("narrow");
    });

    await waitFor(() => {
      expect(screen.getByTitle("HTML Preview")).toBeInTheDocument();
    });
    expect(screen.queryByPlaceholderText("Find")).toBeNull();
    expect(document.querySelector("[data-content-browser-float-close]")).not.toBeNull();
  });

  it("keeps editing header visible if shrunk to narrow while editing HTML and restores floating close after cancel", async () => {
    media = stubMatchMedia({ "(max-width: 767px)": false });
    useSettingsStore.setState({ loaded: true, tabsEnabled: false });
    readContent.mockResolvedValue({ path: "page.html", content: "<h1>Hi</h1>", binary: false });
    const user = userEvent.setup();

    renderBrowser("page.html");

    await waitFor(() => {
      expect(screen.getByTitle("HTML Preview")).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();

    act(() => {
      media?.setViewport("narrow");
    });

    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(document.querySelector("[data-content-browser-float-close]")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.getByTitle("HTML Preview")).toBeInTheDocument();
    });
    expect(document.querySelector("[data-content-browser-float-close]")).not.toBeNull();
  });

  it("keeps floating close reachable on narrow HTML load errors when tabs are disabled", async () => {
    media = stubMatchMedia({ "(max-width: 767px)": true });
    useSettingsStore.setState({ loaded: true, tabsEnabled: false });
    readContent.mockRejectedValue(new TypeError("network"));
    const user = userEvent.setup();

    const { onClose } = renderBrowser("broken.html");

    const floatClose = document.querySelector("[data-content-browser-float-close]");
    expect(floatClose).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps focus on FindBar input when opened from narrow More actions menu and returns focus when toggling off", async () => {
    media = stubMatchMedia({ "(max-width: 767px)": true });
    readContent.mockResolvedValue({ path: "docs/readme.md", content: "# Hello world", binary: false });
    const user = userEvent.setup();

    renderBrowser("docs/readme.md");

    await waitFor(() => {
      expect(screen.getByText("Hello world")).toBeInTheDocument();
    });

    const moreButton = screen.getByRole("button", { name: "More actions" });
    await user.click(moreButton);
    await user.click(await screen.findByRole("menuitem", { name: "Find" }));

    const findInput = await screen.findByPlaceholderText("Find");
    await waitFor(() => {
      expect(findInput).toHaveFocus();
    });

    await user.click(moreButton);
    await user.click(await screen.findByRole("menuitem", { name: "Find" }));
    await waitFor(() => {
      expect(screen.queryByPlaceholderText("Find")).toBeNull();
    });
    await waitFor(() => {
      expect(moreButton).toHaveFocus();
    });
  });

  it("plays webm videos via content.stat without showing edit or find controls", async () => {
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const loadSpy = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    media = stubMatchMedia({ "(max-width: 767px)": false });
    statContent.mockResolvedValue({ size: 2048, mtime: 100, isDirectory: false });

    try {
      const view = renderBrowser("videos/demo.webm");

      const video = await screen.findByLabelText("demo.webm");
      expect(video.tagName).toBe("VIDEO");
      expect(statContent).toHaveBeenCalledWith({ path: "videos/demo.webm" });
      expect(readContent).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Find" })).toBeNull();
      view.unmount();
    } finally {
      pauseSpy.mockRestore();
      loadSpy.mockRestore();
    }
  });
});
