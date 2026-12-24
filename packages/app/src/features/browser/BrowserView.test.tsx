import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../../test/render";
import { BrowserView } from "./BrowserView";

vi.mock("../../lib/use-connection", () => ({
  useConnection: () => ({ baseUrl: "http://localhost:5173", accessToken: null }),
}));

describe("BrowserView", () => {
  it("hides loopback iframe until onLoad and resets reveal on url or refreshKey change", () => {
    const view = renderWithProviders(<BrowserView url="http://localhost:4321" refreshKey={0} />);

    const iframe = screen.getByTitle("Browser");
    expect(iframe.className).toContain("opacity-0");

    fireEvent.load(iframe);
    expect(iframe.className).toContain("opacity-100");
    expect(iframe.className).toContain("transition-opacity");

    view.rerender(<BrowserView url="http://localhost:4321" refreshKey={1} />);
    expect(screen.getByTitle("Browser").className).toContain("opacity-0");

    fireEvent.load(screen.getByTitle("Browser"));
    expect(screen.getByTitle("Browser").className).toContain("opacity-100");

    view.rerender(<BrowserView url="http://localhost:4322" refreshKey={1} />);
    expect(screen.getByTitle("Browser").className).toContain("opacity-0");
  });

  it("renders nothing for non-loopback urls", () => {
    renderWithProviders(<BrowserView url="https://example.com" refreshKey={0} />);
    expect(screen.queryByTitle("Browser")).toBeNull();
  });
});
