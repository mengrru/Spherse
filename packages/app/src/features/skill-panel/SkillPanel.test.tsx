import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Surface } from "../../lib/host-bridge";
import { SidebarProvider } from "../../components/ui/sidebar";
import { createMockHostBridge } from "../../test/host-bridge";
import { createTestQueryClient, renderWithProviders } from "../../test/render";
import { SkillPanel } from "./index";

vi.mock("../../lib/use-connection", () => ({
  useApiClient: () => ({
    listContent: vi.fn(async () => []),
    listSkills: vi.fn(async () => []),
    listMarketplaceSkills: vi.fn(async () => ({ schemaVersion: 1, generatedAt: "", skills: [] })),
    createSkill: vi.fn(),
    installSkill: vi.fn(),
  }),
  useConnection: () => ({ baseUrl: "http://localhost:5173", accessToken: null }),
}));

function renderSkillPanel(surface: Surface) {
  return renderWithProviders(
    <SidebarProvider>
      <SkillPanel />
    </SidebarProvider>,
    {
      bridge: createMockHostBridge({ surface }),
      queryClient: createTestQueryClient(),
      locale: "en",
    },
  );
}

describe("SkillPanel surface gating", () => {
  it("shows marketplace, create, and local zip install on desktop", async () => {
    const user = userEvent.setup();
    renderSkillPanel("desktop");

    await user.click(screen.getByRole("button"));
    expect(await screen.findByRole("menuitem", { name: /Marketplace/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Create/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Install/i })).toBeInTheDocument();
  });

  it("shows marketplace and create but hides local zip install on web", async () => {
    const user = userEvent.setup();
    renderSkillPanel("web");

    await user.click(screen.getByRole("button"));
    expect(await screen.findByRole("menuitem", { name: /Marketplace/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Create/i })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Install/i })).not.toBeInTheDocument();
  });

  it("hides both marketplace and local zip install on browser while keeping create", async () => {
    const user = userEvent.setup();
    renderSkillPanel("browser");

    await user.click(screen.getByRole("button"));
    expect(await screen.findByRole("menuitem", { name: /Create/i })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Marketplace/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Install/i })).not.toBeInTheDocument();
  });
});
