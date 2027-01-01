import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@spherse/i18n/react";
import { RouterProvider, createMemoryRouter, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HostBridgeProvider } from "../context/host-bridge-context";
import { createMockHostBridge } from "../test/host-bridge";
import { useAppStore } from "../stores/app-store";
import { ProjectScope } from "./ProjectScope";

vi.mock("../features/side-panel", () => ({ SidePanel: () => <div /> }));
vi.mock("../features/tabs", () => ({ TabBar: () => <div /> }));
vi.mock("../features/split-pane", () => ({
  SplitLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("../features/global-search", () => ({ GlobalSearchDialog: () => null }));
vi.mock("./ProjectRuntimeBridges", () => ({ ProjectRuntimeBridges: () => null }));

function LocationProbe() {
  const location = useLocation();
  return <p data-testid="location">{location.pathname}</p>;
}

function setup(bridge = createMockHostBridge({ surface: "web" }), initialEntry = "/project/missing") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createMemoryRouter(
    [
      { path: "/", element: <LocationProbe /> },
      {
        path: "/project/:projectId",
        element: <ProjectScope />,
        children: [{ index: true, element: <LocationProbe /> }],
      },
    ],
    { initialEntries: [initialEntry] },
  );
  const view = render(
    <I18nProvider locale="en">
      <HostBridgeProvider bridge={bridge}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </HostBridgeProvider>
    </I18nProvider>,
  );
  return { router, view };
}

describe("ProjectScope not-found fallback", () => {
  beforeEach(() => {
    localStorage.clear();
    useAppStore.setState({
      connection: { baseUrl: "", accessToken: null },
      projects: new Map(),
      activeProjectId: null,
      initializing: false,
    });
  });

  it("shows a back-to-connect button on web and navigates to the connect page", async () => {
    setup();
    expect(screen.getByText("Space not found")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Back to connect page" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/");
  });

  it("does not show the back-to-connect button on desktop", () => {
    setup(createMockHostBridge());
    expect(screen.getByText("Space not found")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Back to connect page" })).toBeNull();
  });

  it("does not show the button while initializing", () => {
    useAppStore.setState({ initializing: true });
    setup();
    expect(screen.getByText("Loading...")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Back to connect page" })).toBeNull();
  });

  it("keeps base document.title when project is missing", () => {
    document.title = "Spherse";
    setup();
    expect(document.title).toBe("Spherse");
  });

  it("updates document.title for active project, reacts to rename, and restores custom base title on unmount", () => {
    document.title = "Spherse Dev";
    useAppStore.setState({
      projects: new Map([
        ["p1", { id: "p1", path: "/spaces/p1", name: "Alpha", lastOpened: "2026-01-01T00:00:00.000Z" }],
      ]),
      activeProjectId: "p1",
    });

    const { view } = setup(createMockHostBridge({ surface: "web" }), "/project/p1");
    expect(document.title).toBe("Alpha - Spherse Dev");

    act(() => {
      useAppStore.getState().setProjectName("p1", "Beta");
    });
    expect(document.title).toBe("Beta - Spherse Dev");

    view.unmount();
    expect(document.title).toBe("Spherse Dev");
  });
});
