import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createMockHostBridge } from "../../test/host-bridge";
import { renderWithProviders } from "../../test/render";
import { createMockProjectRpc } from "../../test/rpc";
import { StartSessionPopover } from "./StartSessionPopover";
import { TextSelectionToolbar } from "./TextSelectionToolbar";

const dispatchAction = vi.fn();
const mockProjectRpc = createMockProjectRpc();

vi.mock("../../ui-sdk", () => ({
  useDispatchAction: () => dispatchAction,
}));

vi.mock("../../lib/use-connection", () => ({
  useProjectRpc: () => mockProjectRpc,
  useConnection: () => ({ baseUrl: "http://localhost", accessToken: null }),
}));

describe("StartSessionPopover", () => {
  it("sends to the current session without re-navigating to it", async () => {
    const onClose = vi.fn();
    renderWithProviders(
      <StartSessionPopover
        selectedText="hello"
        sourcePath="a.md"
        agents={[]}
        position={{ x: 0, y: 0 }}
        activeSessions={[{ sessionId: "s1", agentName: "Agent One", sessionTitle: "Chat", floating: false }]}
        onSubmit={vi.fn()}
        onClose={onClose}
      />,
      { bridge: createMockHostBridge(), locale: "en" },
    );

    await userEvent.click(screen.getByRole("button", { name: /Agent One/ }));
    expect(dispatchAction).toHaveBeenCalledWith(
      "sendMessage",
      expect.objectContaining({ sessionId: "s1", open: false, message: expect.stringContaining("> hello") }),
    );
    expect(onClose).toHaveBeenCalled();
  });

  it("exposes semantic theme hooks on text-selection popover and toolbar", () => {
    renderWithProviders(
      <>
        <StartSessionPopover
          selectedText="hello"
          sourcePath="a.md"
          agents={[]}
          position={{ x: 0, y: 0 }}
          onSubmit={vi.fn()}
          onClose={vi.fn()}
        />
        <TextSelectionToolbar
          position={{ x: 0, y: 0 }}
          selectedText="hello"
          onStart={vi.fn()}
          onCopy={vi.fn()}
          onClose={vi.fn()}
        />
      </>,
      { bridge: createMockHostBridge(), locale: "en" },
    );

    expect(document.querySelector("[data-text-selection-popover]")).not.toBeNull();
    expect(document.querySelector("[data-text-selection-toolbar]")).not.toBeNull();
  });
});
