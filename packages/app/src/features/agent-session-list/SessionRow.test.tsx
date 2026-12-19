import { fireEvent, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../../test/render";
import { createMockHostBridge } from "../../test/host-bridge";
import { stubMatchMedia } from "../../test/match-media";
import type { Surface } from "../../lib/host-bridge";
import type { AgentSessionActions } from "./actions-context";
import { AgentSessionActionsProvider } from "./actions-context";
import type { SessionInfo } from "../../lib/types";
import { SessionRow } from "./SessionRow";

const session: SessionInfo = {
  id: "s1",
  agentId: "a1",
  title: "My session",
  createdAt: 1,
  updatedAt: 2,
  status: "active",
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

function renderRow(overrides: {
  session?: SessionInfo;
  active?: boolean;
  floating?: boolean;
  surface?: Surface;
} = {}) {
  const actions = makeActions();
  const targetSession = overrides.session ?? session;
  renderWithProviders(
    <AgentSessionActionsProvider actions={actions}>
      <SessionRow
        session={targetSession}
        active={overrides.active ?? false}
        floating={overrides.floating ?? false}
      />
    </AgentSessionActionsProvider>,
    {
      locale: "en",
      bridge: createMockHostBridge({ surface: overrides.surface ?? "desktop" }),
    },
  );
  return { actions, session: targetSession };
}

function open(overrides: { floating?: boolean; surface?: Surface } = {}) {
  const result = renderRow(overrides);
  fireEvent.contextMenu(screen.getByText("My session"));
  return result;
}

describe("SessionRow context menu order", () => {
  it("places Float before Rename when floating chat is available", async () => {
    open();
    const names = (await screen.findAllByRole("menuitem")).map((el) => el.textContent);
    expect(names).toEqual([
      "Float",
      "Rename",
      "Copy session ID",
      "Export chat log",
      "Session status",
      "Delete",
    ]);
  });

  it("shows Cancel Float first when the session is already floated", async () => {
    open({ floating: true });
    const names = (await screen.findAllByRole("menuitem")).map((el) => el.textContent);
    expect(names[0]).toBe("Cancel Float");
    expect(names[1]).toBe("Rename");
  });

  it("shows Float before Rename on wide web surface", async () => {
    open({ surface: "web" });
    const names = (await screen.findAllByRole("menuitem")).map((el) => el.textContent);
    expect(names).toEqual([
      "Float",
      "Rename",
      "Copy session ID",
      "Export chat log",
      "Session status",
      "Delete",
    ]);
  });

  it("keeps Rename first when Float is gated off on narrow viewports", async () => {
    const media = stubMatchMedia({ "(max-width: 767px)": true });
    try {
      open({ surface: "desktop" });
      const names = (await screen.findAllByRole("menuitem")).map((el) => el.textContent);
      expect(names).toEqual([
        "Rename",
        "Copy session ID",
        "Export chat log",
        "Session status",
        "Delete",
      ]);
    } finally {
      media.restore();
    }
  });

  it("Rename enters inline editing and Float calls the action", async () => {
    const { actions } = open();
    await userEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    expect(await screen.findByDisplayValue("My session")).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    fireEvent.contextMenu(screen.getByText("My session"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Float" }));
    expect(actions.floatSession).toHaveBeenCalledWith(session);
  });
});

describe("SessionRow double-click rename", () => {
  it("enters inline rename on double-click and skips duplicate selectSession on the second click", async () => {
    const user = userEvent.setup();
    const { actions } = renderRow();

    await user.dblClick(screen.getByRole("button", { name: "My session" }));
    expect(actions.selectSession).toHaveBeenCalledTimes(1);
    expect(actions.selectSession).toHaveBeenCalledWith(session);

    const input = await screen.findByDisplayValue("My session");
    await user.clear(input);
    await user.type(input, "Renamed by dblclick{Enter}");
    expect(actions.renameSession).toHaveBeenCalledWith(session, "Renamed by dblclick");
  });

  it("still selects the session on single click and keyboard activation", async () => {
    const user = userEvent.setup();
    const { actions } = renderRow();

    const rowButton = screen.getByRole("button", { name: "My session" });
    await user.click(rowButton);
    expect(actions.selectSession).toHaveBeenCalledTimes(1);

    rowButton.focus();
    await user.keyboard("{Enter}");
    expect(actions.selectSession).toHaveBeenCalledTimes(2);
  });

  it("does not reset the draft when double-clicking inside the rename input", async () => {
    const user = userEvent.setup();
    renderRow();

    await user.dblClick(screen.getByRole("button", { name: "My session" }));
    const input = await screen.findByDisplayValue("My session");
    await user.clear(input);
    await user.type(input, "Draft title");

    await user.dblClick(input);
    expect(input).toHaveValue("Draft title");
  });

  it("supports double-click rename for floating sessions and sessions without custom title", async () => {
    const user = userEvent.setup();
    const untitled: SessionInfo = { ...session, id: "s2", title: undefined };
    renderRow({ session: untitled, floating: true });

    const rowButton = screen.getByRole("button");
    await user.dblClick(rowButton);
    const input = await screen.findByRole("textbox");
    expect(input).toHaveValue("");
  });

  it("disables double-click rename on narrow viewports", async () => {
    const media = stubMatchMedia({ "(max-width: 767px)": true });
    try {
      const user = userEvent.setup();
      renderRow();

      await user.dblClick(screen.getByRole("button", { name: "My session" }));
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    } finally {
      media.restore();
    }
  });

  it("selects all text on first rAF when idle, but does not overwrite input typed before first rAF", async () => {
    const queued: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      queued.push(cb);
      return queued.length;
    });
    const cancelSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    const flushRaf = () => {
      const batch = queued.splice(0, queued.length);
      for (const cb of batch) cb(performance.now());
    };

    try {
      const user = userEvent.setup();
      renderRow();

      await user.dblClick(screen.getByRole("button", { name: "My session" }));
      const firstInput = await screen.findByDisplayValue<HTMLInputElement>("My session");
      flushRaf();
      expect(firstInput.selectionStart).toBe(0);
      expect(firstInput.selectionEnd).toBe("My session".length);

      await user.keyboard("{Escape}");
      queued.length = 0;

      await user.dblClick(screen.getByRole("button", { name: "My session" }));
      const secondInput = await screen.findByDisplayValue<HTMLInputElement>("My session");
      fireEvent.change(secondInput, { target: { value: "Fast" } });
      secondInput.setSelectionRange(4, 4);
      flushRaf();
      expect(secondInput.selectionStart).toBe(4);
      expect(secondInput.selectionEnd).toBe(4);
      expect(secondInput).toHaveValue("Fast");
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });
});
