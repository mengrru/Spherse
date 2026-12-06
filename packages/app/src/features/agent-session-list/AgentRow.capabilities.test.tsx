import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionCapabilitiesResponse } from "@spherse/contracts";
import { Collapsible } from "../../components/ui/collapsible";
import { connectionQueryKeys } from "../../queries/keys";
import { createMockHostBridge } from "../../test/host-bridge";
import { createTestQueryClient, renderWithProviders } from "../../test/render";
import { AgentSessionActionsProvider, type AgentSessionActions } from "./actions-context";
import { AgentRow } from "./AgentRow";
import { AgentSessionDialogs } from "./AgentSessionDialogs";

const listProjectTriggers = vi.fn(async () => ({
  ok: true,
  triggers: [{ id: "t1", agentId: "a1", enabled: true }],
}));

vi.mock("../../lib/use-connection", () => ({
  useApiClient: () => ({
    listProjectTriggers,
  }),
  useConnection: () => ({ baseUrl: "http://localhost:53972", accessToken: null }),
}));

vi.mock("../agent-trigger", () => ({
  TriggerDialog: () => <div data-testid="trigger-dialog" />,
  TriggerEventBridge: () => <div data-testid="trigger-event-bridge" />,
}));

vi.mock("../agent-memory", () => ({
  MemoryDialog: () => <div data-testid="memory-dialog" />,
}));

vi.mock("../agent-dialog", () => ({
  AgentDialog: () => null,
}));

vi.mock("../agent-mcp", () => ({
  McpDialog: () => null,
}));

const noopActions: AgentSessionActions = {
  toggleAgentCollapsed: vi.fn(),
  newSession: vi.fn(),
  triggerAgent: vi.fn(),
  mcpAgent: vi.fn(),
  memoryAgent: vi.fn(),
  editAgent: vi.fn(),
  deleteAgent: vi.fn(),
  selectSession: vi.fn(),
  deleteSession: vi.fn(),
  renameSession: vi.fn(async () => true),
  floatSession: vi.fn(),
  cancelFloat: vi.fn(),
  exportSession: vi.fn(),
  showSessionStatus: vi.fn(),
};

beforeEach(() => {
  listProjectTriggers.mockClear();
});

describe("AgentRow and AgentSessionDialogs runtime capabilities gating", () => {
  it("skips listProjectTriggers and hides trigger/memory indicators and menu items when capabilities are absent", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData<ConnectionCapabilitiesResponse>(connectionQueryKeys.capabilities(), {
      app: ["connection.capabilities"],
      projects: [{ projectId: "p1", methods: [] }],
    });

    const { container } = renderWithProviders(
      <AgentSessionActionsProvider actions={noopActions}>
        <Collapsible open={false}>
          <AgentRow
            agent={{ id: "a1", slug: "helper", name: "Helper", memoryEnabled: true }}
          />
        </Collapsible>
      </AgentSessionActionsProvider>,
      {
        bridge: createMockHostBridge({ surface: "desktop" }),
        queryClient,
        locale: "en",
      },
    );

    expect(listProjectTriggers).not.toHaveBeenCalled();
    expect(container.querySelector("svg[aria-label]")).toBeNull();
    expect(container.querySelector(".ml-auto")).toBeNull();

    fireEvent.contextMenu(screen.getByText("Helper"));
    expect(await screen.findByRole("menuitem", { name: "New Session" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Triggers/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Memory/ })).not.toBeInTheDocument();
  });

  it("closes active trigger and memory dialogs via onClose when capabilities drop", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData<ConnectionCapabilitiesResponse>(connectionQueryKeys.capabilities(), {
      app: ["connection.capabilities"],
      projects: [{ projectId: "p1", methods: ["triggers.listProject", "agents.getMemoryConfig"] }],
    });

    const onClose = vi.fn();
    renderWithProviders(
      <AgentSessionDialogs
        dialog={{ kind: "trigger", agent: { id: "a1", slug: "helper", name: "Helper", memoryEnabled: true } }}
        projectId="p1"
        onClose={onClose}
        onCreateAgent={vi.fn(async () => {})}
        onEditAgent={vi.fn(async () => {})}
        onDeleteAgent={vi.fn(async () => {})}
        onDeleteSession={vi.fn(async () => {})}
      />,
      {
        bridge: createMockHostBridge({ surface: "desktop" }),
        queryClient,
        locale: "en",
      },
    );

    expect(screen.getByTestId("trigger-dialog")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      queryClient.setQueryData<ConnectionCapabilitiesResponse>(connectionQueryKeys.capabilities(), {
        app: ["connection.capabilities"],
        projects: [{ projectId: "p1", methods: [] }],
      });
    });

    await waitFor(() => {
      expect(screen.queryByTestId("trigger-dialog")).not.toBeInTheDocument();
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});
