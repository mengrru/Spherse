import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../../test/render";
import { AgentSessionListView } from "./AgentSessionListView";

describe("AgentSessionListView", () => {
  it("suppresses the empty agents state while loading", () => {
    renderWithProviders(
      <AgentSessionListView
        agents={[]}
        sessions={[]}
        sessionPaging={{}}
        collapsedAgentIds={new Set()}
        activeSessionId={null}
        floatingSessionId={null}
        loading
        onLoadMore={vi.fn()}
      />,
      { locale: "en" },
    );

    expect(screen.queryByText("No conversations yet")).not.toBeInTheDocument();
  });

  it("renders the empty state once loading completes with no agents", () => {
    renderWithProviders(
      <AgentSessionListView
        agents={[]}
        sessions={[]}
        sessionPaging={{}}
        collapsedAgentIds={new Set()}
        activeSessionId={null}
        floatingSessionId={null}
        loading={false}
        onLoadMore={vi.fn()}
      />,
      { locale: "en" },
    );

    expect(screen.getByText("No conversations yet")).toBeInTheDocument();
  });
});
