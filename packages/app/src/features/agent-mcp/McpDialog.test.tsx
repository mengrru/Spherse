import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentMcpConfig } from "../../lib/types";
import type { Surface } from "../../lib/host-bridge";
import { createMockHostBridge } from "../../test/host-bridge";
import { createTestQueryClient, renderWithProviders } from "../../test/render";
import { createMockProjectRpc } from "../../test/rpc";
import { McpDialog } from "./McpDialog";

const getAgentMcp = vi.fn<() => Promise<AgentMcpConfig>>();
const updateAgentMcp = vi.fn(async () => ({ servers: [] }));
const listAgents = vi.fn(async () => [{ id: "a1", slug: "agent-1", name: "Agent 1", memoryEnabled: false }]);
const mockProjectRpc = createMockProjectRpc({
  "agents.list": () => listAgents(),
  "agents.getMcp": () => getAgentMcp(),
  "agents.updateMcp": () => updateAgentMcp(),
});

vi.mock("../../lib/use-connection", () => ({
  useProjectRpc: () => mockProjectRpc,
  useConnection: () => ({ baseUrl: "http://localhost:5173", accessToken: null }),
}));

function renderDialog(surface: Surface) {
  return renderWithProviders(
    <McpDialog open={true} onOpenChange={vi.fn()} agentId="a1" projectId="p1" />,
    {
      bridge: createMockHostBridge({ surface }),
      queryClient: createTestQueryClient(),
      locale: "en",
    },
  );
}

beforeEach(() => {
  getAgentMcp.mockReset();
  updateAgentMcp.mockReset();
});

describe("McpDialog surface gating", () => {
  it("defaults new servers to HTTP and hides the stdio transport toggle on browser surface", async () => {
    getAgentMcp.mockResolvedValue({ servers: [] });
    const user = userEvent.setup();
    renderDialog("browser");

    await user.click(await screen.findByRole("button", { name: "Add connector" }));
    expect(screen.queryByRole("button", { name: "Local process" })).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(/http:\/\//)).toBeInTheDocument();
  });

  it("keeps stdio fields and transport visible when editing an existing stdio server on browser surface", async () => {
    getAgentMcp.mockResolvedValue({
      servers: [
        {
          id: "m1",
          name: "Local MCP",
          enabled: true,
          transport: "stdio",
          command: "npx",
          args: ["-y", "mcp-server"],
        },
      ],
    });
    const user = userEvent.setup();
    renderDialog("browser");

    await user.click(await screen.findByRole("button", { name: "Edit" }));
    expect(screen.getByRole("button", { name: "Local process" })).toBeInTheDocument();
    expect(screen.getByDisplayValue("npx")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "HTTP" }));
    expect(screen.getByPlaceholderText(/http:\/\//)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Local process" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Local process" }));
    expect(screen.getByDisplayValue("npx")).toBeInTheDocument();
  });

  it("offers both Stdio and HTTP transports on desktop surface", async () => {
    getAgentMcp.mockResolvedValue({ servers: [] });
    const user = userEvent.setup();
    renderDialog("desktop");

    await user.click(await screen.findByRole("button", { name: "Add connector" }));
    expect(screen.getByRole("button", { name: "Local process" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "HTTP" })).toBeInTheDocument();
  });
});
