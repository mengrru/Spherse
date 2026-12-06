import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createMockHostBridge } from "../../test/host-bridge";
import { renderWithProviders } from "../../test/render";
import { HtmlCardRenderer } from "./HtmlCard";

vi.mock("../../lib/use-connection", () => ({
  useApiClient: () => ({
    getPreviewUrl: (path: string) => `http://localhost:5173/api/projects/p1/preview/${path}`,
    saveContent: vi.fn(),
  }),
  useConnection: () => ({ baseUrl: "http://localhost:5173", accessToken: null }),
}));

describe("HtmlCardRenderer", () => {
  it("mounts only one iframe at a time when expanded to fullscreen", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <HtmlCardRenderer card={{ type: "html", title: "Preview", html: "<p>hello</p>" }} />,
      { bridge: createMockHostBridge() },
    );

    expect(document.querySelectorAll("iframe")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "全屏查看" }));
    expect(document.querySelectorAll("iframe")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "关闭" }));
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
  });
});
