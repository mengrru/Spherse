import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Surface } from "../../lib/host-bridge";
import { useAppStore } from "../../stores/app-store";
import { createMockHostBridge } from "../../test/host-bridge";
import { createTestQueryClient, renderWithProviders } from "../../test/render";
import { ProjectSwitcher } from "./ProjectSwitcher";

vi.mock("../../lib/use-connection", () => ({
  useApiClient: () => ({
    getSidePanelSettings: vi.fn(async () => ({ ok: true, path: null })),
  }),
  useGlobalApiClient: () => ({
    listMarketplaceProjects: vi.fn(async () => ({ schemaVersion: 1, generatedAt: "", projects: [] })),
  }),
}));

function renderSwitcher(surface: Surface) {
  return renderWithProviders(<ProjectSwitcher />, {
    bridge: createMockHostBridge({ surface }),
    queryClient: createTestQueryClient(),
    locale: "en",
  });
}

beforeEach(() => {
  useAppStore.setState({
    projects: new Map([
      ["p1", { id: "p1", path: "/tmp/p1", name: "Alpha", lastOpened: "2026-01-01T00:00:00.000Z" }],
    ]),
    activeProjectId: "p1",
  } as never);
});

afterEach(() => {
  useAppStore.setState({ projects: new Map(), activeProjectId: null } as never);
});

describe("ProjectSwitcher surface gating", () => {
  it("shows Close Project and Open Project Folder on desktop", async () => {
    const user = userEvent.setup();
    renderSwitcher("desktop");

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    expect(await screen.findByRole("menuitem", { name: "Close Project" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Open Project Folder" })).toBeInTheDocument();
  });

  it("hides Close Project and Open Project Folder on browser while showing Marketplace and Local", async () => {
    const user = userEvent.setup();
    renderSwitcher("browser");

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    expect(await screen.findByRole("menuitem", { name: "Market" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Local" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Close Project" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Open Project Folder" })).not.toBeInTheDocument();
  });

  it("hides Close Project and Add Project on web", async () => {
    const user = userEvent.setup();
    renderSwitcher("web");

    await user.click(screen.getByRole("button", { name: /Alpha/ }));
    expect(await screen.findByRole("menuitem", { name: "Settings" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Close Project" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Local" })).not.toBeInTheDocument();
  });
});
