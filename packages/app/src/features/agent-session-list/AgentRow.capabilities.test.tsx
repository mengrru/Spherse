import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Collapsible } from "../../components/ui/collapsible";
import { setConnectionCapabilities } from "../../queries/capabilities";
import { createMockHostBridge } from "../../test/host-bridge";
import { createTestQueryClient, renderWithProviders } from "../../test/render";
import { createMockProjectRpc } from "../../test/rpc";
import { AgentSessionActionsProvider, type AgentSessionActions } from "./actions-context";
import { AgentRow } from "./AgentRow";
import { AgentSessionDialogs } from "./AgentSessionDialogs";

const listProjectTriggers = vi.fn(async () => ({
  ok: true as const,
  triggers: [{ id: "t1", agentId: "a1", enabled: true }],
}));

const mockProjectRpc = createMockProjectRpc({
  "triggers.listProject": () => listProjectTriggers() as never,
});

vi.mock("../../lib/use-connection", () => ({
  useProjectRpc: () => mockProjectRpc,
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
  McpDialog: () => <div data-testid="mcp-dialog" />,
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
    setConnectionCapabilities(queryClient, {
      app: ["connection.capabilities"],
      projects: [{ projectId: "p1", methods: [] }],
    });

    renderWithProviders(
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
    expect(screen.queryByLabelText(/trigger/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/memory/i)).not.toBeInTheDocument();
    const rowTrigger = screen.getByRole("button", { name: "Helper" });
    expect(rowTrigger.querySelectorAll("span")).toHaveLength(1);

    fireEvent.contextMenu(screen.getByText("Helper"));
    expect(await screen.findByRole("menuitem", { name: "New Session" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Triggers/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /MCP/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Memory/ })).not.toBeInTheDocument();
  });

  it("hides MCP menu item on browser surface even when capabilities include agents.getMcp", async () => {
    const queryClient = createTestQueryClient();
    setConnectionCapabilities(queryClient, {
      app: ["connection.capabilities"],
      projects: [{ projectId: "p1", methods: ["agents.getMcp", "agents.getMemoryConfig"] }],
    });

    renderWithProviders(
      <AgentSessionActionsProvider actions={noopActions}>
        <Collapsible open={false}>
          <AgentRow
            agent={{ id: "a1", slug: "helper", name: "Helper", memoryEnabled: true }}
          />
        </Collapsible>
      </AgentSessionActionsProvider>,
      {
        bridge: createMockHostBridge({ surface: "browser" }),
        queryClient,
        locale: "en",
      },
    );

    fireEvent.contextMenu(screen.getByText("Helper"));
    expect(await screen.findByRole("menuitem", { name: /Memory/ })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /MCP/ })).not.toBeInTheDocument();
  });

  it("shows memory indicator and menu item when only memory capability is present", async () => {
    const queryClient = createTestQueryClient();
    setConnectionCapabilities(queryClient, {
      app: ["connection.capabilities"],
      projects: [{ projectId: "p1", methods: ["agents.getMemoryConfig"] }],
    });

    renderWithProviders(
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
    expect(screen.queryByLabelText(/trigger/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/memory/i)).toBeInTheDocument();

    fireEvent.contextMenu(screen.getByText("Helper"));
    expect(await screen.findByRole("menuitem", { name: /Memory/ })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Triggers/ })).not.toBeInTheDocument();
  });

  it("closes active trigger and memory dialogs via onClose when capabilities drop", async () => {
    const queryClient = createTestQueryClient();
    setConnectionCapabilities(queryClient, {
      app: ["connection.capabilities"],
      projects: [{ projectId: "p1", methods: ["triggers.listProject", "agents.getMemoryConfig"] }],
    });

    const onTriggerClose = vi.fn();
    const triggerView = renderWithProviders(
      <AgentSessionDialogs
        dialog={{ kind: "trigger", agent: { id: "a1", slug: "helper", name: "Helper", memoryEnabled: true } }}
        projectId="p1"
        onClose={onTriggerClose}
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

    expect(await screen.findByTestId("trigger-dialog")).toBeInTheDocument();
    expect(onTriggerClose).not.toHaveBeenCalled();

    act(() => {
      setConnectionCapabilities(queryClient, {
        app: ["connection.capabilities"],
        projects: [{ projectId: "p1", methods: ["agents.getMemoryConfig"] }],
      });
    });

    await waitFor(() => {
      expect(screen.queryByTestId("trigger-dialog")).not.toBeInTheDocument();
      expect(onTriggerClose).toHaveBeenCalledTimes(1);
    });
    triggerView.unmount();

    const onMemoryClose = vi.fn();
    renderWithProviders(
      <AgentSessionDialogs
        dialog={{ kind: "memory", agent: { id: "a1", slug: "helper", name: "Helper", memoryEnabled: true } }}
        projectId="p1"
        onClose={onMemoryClose}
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

    expect(await screen.findByTestId("memory-dialog")).toBeInTheDocument();
    expect(onMemoryClose).not.toHaveBeenCalled();

    act(() => {
      setConnectionCapabilities(queryClient, {
        app: ["connection.capabilities"],
        projects: [{ projectId: "p1", methods: [] }],
      });
    });

    await waitFor(() => {
      expect(screen.queryByTestId("memory-dialog")).not.toBeInTheDocument();
      expect(onMemoryClose).toHaveBeenCalledTimes(1);
    });
  });

  it("closes active mcp dialog via onClose when agents.getMcp capability drops", async () => {
    const queryClient = createTestQueryClient();
    setConnectionCapabilities(queryClient, {
      app: ["connection.capabilities"],
      projects: [{ projectId: "p1", methods: ["agents.getMcp"] }],
    });

    const onMcpClose = vi.fn();
    renderWithProviders(
      <AgentSessionDialogs
        dialog={{ kind: "mcp", agent: { id: "a1", slug: "helper", name: "Helper", memoryEnabled: false } }}
        projectId="p1"
        onClose={onMcpClose}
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

    expect(await screen.findByTestId("mcp-dialog")).toBeInTheDocument();
    expect(onMcpClose).not.toHaveBeenCalled();

    act(() => {
      setConnectionCapabilities(queryClient, {
        app: ["connection.capabilities"],
        projects: [{ projectId: "p1", methods: [] }],
      });
    });

    await waitFor(() => {
      expect(screen.queryByTestId("mcp-dialog")).not.toBeInTheDocument();
      expect(onMcpClose).toHaveBeenCalledTimes(1);
    });
  });
});
