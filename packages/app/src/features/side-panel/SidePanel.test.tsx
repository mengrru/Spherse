import { act, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route, Routes, useNavigate } from "react-router";
import { renderWithProviders } from "../../test/render";
import { useAppUiStore } from "../../stores/app-ui-store";
import { useSidePanelStore } from "../../stores/side-panel-store";
import { SidePanel } from "./index";

vi.mock("../../hooks/use-viewport", () => ({
  useViewport: vi.fn(),
}));

const projectPanelState = vi.hoisted(() => ({
  lastProps: {} as { pinToggle?: { pinned: boolean; onToggle: () => void } },
}));

vi.mock("../project-panel", () => ({
  ProjectPanel: (props: { pinToggle?: { pinned: boolean; onToggle: () => void } }) => {
    projectPanelState.lastProps = props;
    return <aside data-testid="project-panel" />;
  },
}));

import { useViewport } from "../../hooks/use-viewport";

function mobileDrawer(): HTMLElement {
  const drawer = document.querySelector("[data-side-panel-drawer]") as HTMLElement | null;
  if (!drawer) throw new Error("mobile drawer not found");
  return drawer;
}

function desktopPanel(): HTMLElement {
  const panel = document.querySelector("[data-side-panel]") as HTMLElement | null;
  if (!panel) throw new Error("desktop panel not found");
  return panel;
}

function setMobile(mobile: boolean) {
  vi.mocked(useViewport).mockReturnValue(mobile ? "narrow" : "wide");
}

beforeEach(() => {
  useAppUiStore.setState({ globalSearchOpen: false });
  useSidePanelStore.setState({ pinned: false, hovered: false, mobileOpen: false });
});

afterEach(() => {
  useAppUiStore.setState({ globalSearchOpen: false });
  vi.clearAllMocks();
});

describe("SidePanel mobile branch", () => {
  it("renders a start-edge tab button that opens the drawer with dialog semantics", async () => {
    setMobile(true);
    const user = userEvent.setup();
    renderWithProviders(<SidePanel />);

    const tab = screen.getByRole("button", { name: "打开空间面板" });
    expect(tab).toHaveAttribute("aria-haspopup", "dialog");
    expect(tab).toHaveAttribute("aria-expanded", "false");

    await user.click(tab);
    expect(tab).toHaveAttribute("aria-expanded", "true");
    expect(useSidePanelStore.getState().mobileOpen).toBe(true);
    expect(screen.getByTestId("project-panel")).toBeInTheDocument();
    expect(projectPanelState.lastProps.pinToggle).toBeUndefined();
  });

  it("keeps the closed drawer off the a11y tree via inert", () => {
    setMobile(true);
    renderWithProviders(<SidePanel />);

    expect(mobileDrawer().hasAttribute("inert")).toBe(true);

    act(() => {
      useSidePanelStore.setState({ mobileOpen: true });
    });
    expect(mobileDrawer().hasAttribute("inert")).toBe(false);
  });

  it("closes the drawer after navigating from within it", async () => {
    setMobile(true);
    const user = userEvent.setup();
    function NavButton() {
      const navigate = useNavigate();
      return (
        <button type="button" onClick={() => navigate("/project/p1/chat")}>
          go chat
        </button>
      );
    }
    renderWithProviders(
      <>
        <SidePanel />
        <Routes>
          <Route path="/" element={<div data-testid="home-page" />} />
          <Route path="/project/:projectId/chat" element={<div data-testid="chat-page" />} />
        </Routes>
        <NavButton />
      </>,
      { route: "/" },
    );

    await user.click(screen.getByRole("button", { name: "打开空间面板" }));
    expect(useSidePanelStore.getState().mobileOpen).toBe(true);

    await user.click(screen.getByRole("button", { name: "go chat" }));
    expect(await screen.findByTestId("chat-page")).toBeInTheDocument();
    expect(useSidePanelStore.getState().mobileOpen).toBe(false);
  });

  it("closes the mobile drawer when global search opens", async () => {
    setMobile(true);
    const user = userEvent.setup();
    renderWithProviders(<SidePanel />);

    await user.click(screen.getByRole("button", { name: "打开空间面板" }));
    expect(useSidePanelStore.getState().mobileOpen).toBe(true);

    act(() => {
      useAppUiStore.getState().setGlobalSearchOpen(true);
    });
    expect(useSidePanelStore.getState().mobileOpen).toBe(false);
  });
});

describe("SidePanel desktop branch", () => {
  it("keeps the hidden panel inert and reveals it on hover", async () => {
    setMobile(false);
    const user = userEvent.setup();
    renderWithProviders(<SidePanel />);

    expect(desktopPanel().hasAttribute("inert")).toBe(true);

    await user.hover(desktopPanel());
    expect(useSidePanelStore.getState().hovered).toBe(true);
    expect(desktopPanel().hasAttribute("inert")).toBe(false);

    await user.unhover(desktopPanel());
    await waitFor(() => expect(useSidePanelStore.getState().hovered).toBe(false));
    expect(desktopPanel().hasAttribute("inert")).toBe(true);
  });

  it("renders the pinned panel always visible without inert", () => {
    setMobile(false);
    useSidePanelStore.setState({ pinned: true });
    renderWithProviders(<SidePanel />);

    expect(desktopPanel().hasAttribute("inert")).toBe(false);
    expect(screen.getByTestId("project-panel")).toBeInTheDocument();
    expect(projectPanelState.lastProps.pinToggle?.pinned).toBe(true);
  });

  it("passes the unpinned toggle state down to the panel footer", () => {
    setMobile(false);
    renderWithProviders(<SidePanel />);

    expect(projectPanelState.lastProps.pinToggle?.pinned).toBe(false);
    expect(typeof projectPanelState.lastProps.pinToggle?.onToggle).toBe("function");
  });

  it("keeps the pinned desktop panel visible when global search opens", () => {
    setMobile(false);
    useSidePanelStore.setState({ pinned: true });
    renderWithProviders(<SidePanel />);

    act(() => {
      useAppUiStore.getState().setGlobalSearchOpen(true);
    });
    expect(useSidePanelStore.getState().pinned).toBe(true);
    expect(desktopPanel().hasAttribute("inert")).toBe(false);
  });

  it("hides the unpinned hovered panel when global search opens", async () => {
    setMobile(false);
    const user = userEvent.setup();
    renderWithProviders(<SidePanel />);

    await user.hover(desktopPanel());
    expect(useSidePanelStore.getState().hovered).toBe(true);

    act(() => {
      useAppUiStore.getState().setGlobalSearchOpen(true);
    });
    await waitFor(() => expect(useSidePanelStore.getState().hovered).toBe(false));
  });
});
