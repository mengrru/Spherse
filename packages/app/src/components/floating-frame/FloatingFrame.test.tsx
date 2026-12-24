import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { I18nProvider } from "@spherse/i18n/react";
import { useSidePanelStore } from "../../stores/side-panel-store";
import { FloatingFrame } from "./FloatingFrame";

describe("FloatingFrame", () => {
  beforeEach(() => {
    useSidePanelStore.setState({ pinned: true });
  });

  it("keeps focus z-order bounded below modal z-50 when pinned and below side-panel z-40 when unpinned", () => {
    render(
      <I18nProvider locale="en">
        <FloatingFrame
          hookPrefix="chat"
          title="Chat"
          position={{ x: 10, y: 10 }}
          size={{ width: 400, height: 300 }}
          onClose={() => {}}
        >
          <div>chat body</div>
        </FloatingFrame>
        <FloatingFrame
          hookPrefix="content"
          title="Content"
          position={{ x: 20, y: 20 }}
          size={{ width: 400, height: 300 }}
          onClose={() => {}}
        >
          <div>content body</div>
        </FloatingFrame>
      </I18nProvider>,
    );

    const chatRoot = document.querySelector("[data-chat-float-root]") as HTMLElement;
    const contentRoot = document.querySelector("[data-content-float-root]") as HTMLElement;
    expect(Number(contentRoot.style.zIndex)).toBeGreaterThan(Number(chatRoot.style.zIndex));
    expect(Number(contentRoot.style.zIndex)).toBeLessThan(50);

    fireEvent.pointerDown(chatRoot);
    expect(Number(chatRoot.style.zIndex)).toBeGreaterThan(Number(contentRoot.style.zIndex));
    expect(Number(chatRoot.style.zIndex)).toBeLessThan(50);

    act(() => {
      useSidePanelStore.setState({ pinned: false });
    });
    expect(Number(chatRoot.style.zIndex)).toBeLessThan(40);
    expect(Number(contentRoot.style.zIndex)).toBeLessThan(40);
    expect(screen.getByText("chat body")).toBeInTheDocument();
  });
});
