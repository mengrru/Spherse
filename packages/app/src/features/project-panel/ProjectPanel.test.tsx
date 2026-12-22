import { fireEvent, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../../test/render";
import { ProjectPanel } from "./index";

vi.mock("../agent-session-list", () => ({
  AgentSessionList: () => <div data-testid="agent-session-list" />,
}));

vi.mock("../user-file-panel", () => ({
  UserFilePanel: () => <div data-testid="user-file-panel" />,
}));

vi.mock("../skill-panel", () => ({
  SkillPanel: () => <div data-testid="skill-panel" />,
}));

vi.mock("../custom-side-panel", () => ({
  CustomSidePanel: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("./ProjectPanelFooter", () => ({
  ProjectPanelFooter: () => <div data-testid="project-panel-footer" />,
}));

describe("ProjectPanel", () => {
  it("does not open a panel-level context menu on right-click and preserves select-none", () => {
    renderWithProviders(<ProjectPanel />);

    const panel = document.querySelector<HTMLElement>("[data-project-panel]");
    expect(panel).not.toBeNull();
    expect(panel).toHaveClass("select-none");

    fireEvent.contextMenu(panel!);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("menuitem")).toBeNull();
  });
});
