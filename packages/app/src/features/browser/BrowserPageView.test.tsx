import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMockHostBridge } from "../../test/host-bridge";
import { stubMatchMedia, type MatchMediaController } from "../../test/match-media";
import { renderWithProviders } from "../../test/render";
import { BrowserPageView } from "./BrowserPageView";

describe("BrowserPageView", () => {
  let media: MatchMediaController | null = null;

  afterEach(() => {
    media?.restore();
    media = null;
  });

  it("renders the collapse-to-float button on wide desktop", () => {
    media = stubMatchMedia({ "(max-width: 767px)": false });
    renderWithProviders(
      <BrowserPageView
        projectId="p1"
        url="http://localhost:3000"
        onBack={vi.fn()}
        onDetach={vi.fn()}
      />,
      { bridge: createMockHostBridge({ surface: "desktop" }), locale: "en" },
    );

    expect(screen.getByRole("button", { name: /float/i })).toBeInTheDocument();
  });

  it("hides the collapse-to-float button on narrow desktop", () => {
    media = stubMatchMedia({ "(max-width: 767px)": true });
    renderWithProviders(
      <BrowserPageView
        projectId="p1"
        url="http://localhost:3000"
        onBack={vi.fn()}
        onDetach={vi.fn()}
      />,
      { bridge: createMockHostBridge({ surface: "desktop" }), locale: "en" },
    );

    expect(screen.queryByRole("button", { name: /float/i })).not.toBeInTheDocument();
  });
});
