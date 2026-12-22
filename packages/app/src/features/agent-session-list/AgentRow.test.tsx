import { act, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Collapsible } from "../../components/ui/collapsible";
import type { AgentSummary } from "../../lib/types";
import { setConnectionCapabilities } from "../../queries/capabilities";
import { createMockHostBridge } from "../../test/host-bridge";
import { stubMatchMedia } from "../../test/match-media";
import { createTestQueryClient, renderWithProviders } from "../../test/render";
import { createMockProjectRpc } from "../../test/rpc";
import { AgentSessionActionsProvider, type AgentSessionActions } from "./actions-context";
import { AgentRow } from "./AgentRow";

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

const agent: AgentSummary = {
  id: "a1",
  slug: "helper",
  name: "Very Long Agent Name That Should Truncate Cleanly",
  memoryEnabled: true,
};

function makeActions(): AgentSessionActions {
  return {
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
}

function renderAgentRow(overrides: { withIndicators?: boolean; active?: boolean } = {}) {
  const actions = makeActions();
  const queryClient = createTestQueryClient();
  setConnectionCapabilities(queryClient, {
    app: ["connection.capabilities"],
    projects: [
      {
        projectId: "p1",
        methods: overrides.withIndicators
          ? ["triggers.listProject", "agents.getMemoryConfig"]
          : [],
      },
    ],
  });

  renderWithProviders(
    <AgentSessionActionsProvider actions={actions}>
      <Collapsible open={false} onOpenChange={() => actions.toggleAgentCollapsed(agent.id)}>
        <AgentRow agent={agent} active={overrides.active} />
      </Collapsible>
    </AgentSessionActionsProvider>,
    {
      bridge: createMockHostBridge({ surface: "desktop" }),
      queryClient,
      locale: "en",
    },
  );

  return { actions };
}

beforeEach(() => {
  listProjectTriggers.mockClear();
});

describe("AgentRow responsive new-session action", () => {
  it("uses hover and keyboard focus-visible reveal on wide fine-pointer viewports", async () => {
    const media = stubMatchMedia({ "(max-width: 767px)": false, "(pointer: coarse)": false });
    try {
      renderAgentRow({ withIndicators: true });

      const trigger = screen.getByRole("button", { name: new RegExp(agent.name) });
      const newSessionBtn = screen.getByRole("button", { name: "New Session" });
      const actionContainer = newSessionBtn.parentElement;

      expect(actionContainer).not.toHaveClass("hidden");
      expect(actionContainer).toHaveClass("opacity-0", "pointer-events-none");
      expect(actionContainer).toHaveClass(
        "group-hover/agent-row:opacity-100",
        "group-hover/agent-row:pointer-events-auto",
        "group-has-[:focus-visible]/agent-row:opacity-100",
        "group-has-[:focus-visible]/agent-row:pointer-events-auto",
      );
      expect(trigger).toHaveClass("group-hover/agent-row:pe-8", "group-has-[:focus-visible]/agent-row:pe-8");
      expect(trigger).not.toHaveClass("pe-9");
      expect(newSessionBtn).toHaveClass("size-6");

      await waitFor(() => {
        expect(screen.getByLabelText(/trigger/i)).toBeInTheDocument();
      });
      const indicatorWrapper = screen.getByLabelText(/memory/i).parentElement;
      expect(indicatorWrapper).toHaveClass(
        "group-hover/agent-row:hidden",
        "group-has-[:focus-visible]/agent-row:hidden",
      );
    } finally {
      media.restore();
    }
  });

  it("keeps the new-session action permanently visible with reserved padding and coexisting indicators on narrow viewports", async () => {
    const media = stubMatchMedia({ "(max-width: 767px)": true, "(pointer: coarse)": false });
    try {
      renderAgentRow({ withIndicators: true });

      const trigger = screen.getByRole("button", { name: new RegExp(agent.name) });
      const newSessionBtn = screen.getByRole("button", { name: "New Session" });
      const actionContainer = newSessionBtn.parentElement;

      expect(actionContainer).not.toHaveClass("hidden");
      expect(actionContainer).not.toHaveClass("opacity-0");
      expect(actionContainer).not.toHaveClass("pointer-events-none");
      expect(trigger).toHaveClass("h-8", "pe-9");
      expect(newSessionBtn).toHaveClass("size-7");

      await waitFor(() => {
        expect(screen.getByLabelText(/trigger/i)).toBeInTheDocument();
      });
      const indicatorWrapper = screen.getByLabelText(/memory/i).parentElement;
      expect(indicatorWrapper).not.toHaveClass("group-hover/agent-row:hidden");
      expect(indicatorWrapper).not.toHaveClass("group-has-[:focus-visible]/agent-row:hidden");
    } finally {
      media.restore();
    }
  });

  it("keeps the new-session action permanently visible with coexisting indicators on wide coarse-pointer devices", async () => {
    const media = stubMatchMedia({ "(max-width: 767px)": false, "(pointer: coarse)": true });
    try {
      renderAgentRow({ withIndicators: true, active: true });

      const trigger = screen.getByRole("button", { name: new RegExp(agent.name) });
      const newSessionBtn = screen.getByRole("button", { name: "New Session" });
      const actionContainer = newSessionBtn.parentElement;

      expect(actionContainer).not.toHaveClass("opacity-0");
      expect(actionContainer).not.toHaveClass("pointer-events-none");
      expect(trigger).toHaveClass("h-8", "pe-9", "bg-sidebar-accent");
      expect(newSessionBtn).toHaveClass("size-7");

      await waitFor(() => {
        expect(screen.getByLabelText(/trigger/i)).toBeInTheDocument();
      });
      const indicatorWrapper = screen.getByLabelText(/memory/i).parentElement;
      expect(indicatorWrapper).not.toHaveClass("group-hover/agent-row:hidden");
      expect(indicatorWrapper).not.toHaveClass("group-has-[:focus-visible]/agent-row:hidden");
    } finally {
      media.restore();
    }
  });

  it("updates visibility reactively when viewport or pointer changes", () => {
    const media = stubMatchMedia({ "(max-width: 767px)": false, "(pointer: coarse)": false });
    try {
      renderAgentRow();
      const newSessionBtn = screen.getByRole("button", { name: "New Session" });
      const actionContainer = newSessionBtn.parentElement;

      expect(actionContainer).toHaveClass("opacity-0");

      act(() => {
        media.setViewport("narrow");
      });
      expect(actionContainer).not.toHaveClass("opacity-0");

      act(() => {
        media.setViewport("wide");
      });
      expect(actionContainer).toHaveClass("opacity-0");

      act(() => {
        media.setPointer("coarse");
      });
      expect(actionContainer).not.toHaveClass("opacity-0");
    } finally {
      media.restore();
    }
  });

  it("invokes newSession without toggling agent collapse on click or keyboard activation", async () => {
    const media = stubMatchMedia({ "(max-width: 767px)": true, "(pointer: coarse)": true });
    try {
      const user = userEvent.setup();
      const { actions } = renderAgentRow();

      const newSessionBtn = screen.getByRole("button", { name: "New Session" });
      await user.click(newSessionBtn);
      expect(actions.newSession).toHaveBeenCalledTimes(1);
      expect(actions.newSession).toHaveBeenCalledWith(agent);
      expect(actions.toggleAgentCollapsed).not.toHaveBeenCalled();

      newSessionBtn.focus();
      expect(newSessionBtn).toHaveFocus();
      await user.keyboard("{Enter}");
      expect(actions.newSession).toHaveBeenCalledTimes(2);
      expect(actions.toggleAgentCollapsed).not.toHaveBeenCalled();

      await user.click(screen.getByRole("button", { name: agent.name }));
      expect(actions.toggleAgentCollapsed).toHaveBeenCalledTimes(1);
      expect(actions.toggleAgentCollapsed).toHaveBeenCalledWith(agent.id);
      expect(actions.newSession).toHaveBeenCalledTimes(2);
    } finally {
      media.restore();
    }
  });
});
