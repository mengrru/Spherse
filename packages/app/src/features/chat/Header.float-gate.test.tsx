import { cleanup } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSummary } from "../../lib/types";
import { renderWithProviders } from "../../test/render";
import { createMockHostBridge } from "../../test/host-bridge";
import { stubMatchMedia } from "../../test/match-media";
import { Chat } from "./index";

const mockDispatchAction = vi.fn();

vi.mock("../../ui-sdk", () => ({
  useDispatchAction: () => mockDispatchAction,
}));

vi.mock("../../lib/use-connection", () => ({
  useProjectRpc: () => null,
  useResourceClient: () => null,
  useConnection: () => ({ baseUrl: "http://localhost:5173", accessToken: null }),
}));

vi.mock("../../queries/project", () => ({
  useProjectAgentProfile: () => ({ data: { quickLinks: [] } }),
}));

vi.mock("./hooks/useChatSession", () => ({
  useChatSession: () => ({
    entries: [],
    groups: [],
    supersededToolCallIds: new Set<string>(),
    thinking: false,
    runningGroupId: null,
    withdrawableUserId: null,
    streaming: false,
    loading: false,
    connection: { state: "open" as const },
    historyError: null,
    hasMore: false,
    loadingMore: false,
    sendMessage: () => true,
    retry: vi.fn(),
    withdrawLastTurn: vi.fn(),
    abort: vi.fn(),
    reconnect: vi.fn(),
    retryHistory: vi.fn(),
    respondApproval: () => true,
    respondQuestion: () => true,
    loadMore: vi.fn(),
  }),
}));

vi.mock("./hooks/useAgentTheme", () => ({
  useAgentTheme: () => null,
}));

vi.mock("./hooks/useLocateMessage", () => ({
  useLocateMessage: () => {},
}));

vi.mock("./hooks/useChatScroll", () => ({
  useChatScroll: () => ({
    containerRef: { current: null },
    isAtBottom: true,
    scrollToBottom: vi.fn(),
  }),
}));

const agent = { id: "a1", slug: "writer", name: "Writer" } as unknown as AgentSummary;
const bridge = createMockHostBridge();

describe("Chat header double-click float gate", () => {
  beforeEach(() => {
    mockDispatchAction.mockReset();
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("dispatches floatSession on wide viewports when double-clicking the header", async () => {
    const media = stubMatchMedia({ "(max-width: 767px)": false });
    try {
      const user = userEvent.setup();
      renderWithProviders(<Chat sessionId="s1" agent={agent} />, { bridge });
      const header = document.querySelector("[data-chat-header]")!;
      await user.dblClick(header);
      expect(mockDispatchAction).toHaveBeenCalledWith("floatSession", { sessionId: "s1" });
    } finally {
      media.restore();
    }
  });

  it("does not dispatch floatSession on narrow viewports", async () => {
    const media = stubMatchMedia({ "(max-width: 767px)": true });
    try {
      const user = userEvent.setup();
      renderWithProviders(<Chat sessionId="s1" agent={agent} />, { bridge });
      const header = document.querySelector("[data-chat-header]")!;
      await user.dblClick(header);
      expect(mockDispatchAction).not.toHaveBeenCalled();
    } finally {
      media.restore();
    }
  });

  it("does not render header when hideHeader is set", () => {
    renderWithProviders(<Chat sessionId="s1" agent={agent} hideHeader />, { bridge });
    expect(document.querySelector("[data-chat-header]")).toBeNull();
  });
});
