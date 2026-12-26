import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { I18nProvider } from "@spherse/i18n/react";
import { useSidePanelStore } from "../../stores/side-panel-store";
import { FloatingFrame } from "./FloatingFrame";

describe("FloatingFrame", () => {
  beforeEach(() => {
    useSidePanelStore.setState({ pinned: true });
    Object.defineProperty(window, "innerWidth", { value: 1200, writable: true, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 800, writable: true, configurable: true });
  });

  it("portals into an isolated stacking layer bounded below modal z-50 and side-panel z-40 and supports 6+ frames", () => {
    const view = render(
      <I18nProvider locale="en">
        {Array.from({ length: 6 }, (_, i) => (
          <FloatingFrame
            key={i}
            hookPrefix={`win${i}`}
            title={`Win ${i}`}
            position={{ x: 10 + i * 10, y: 10 + i * 10 }}
            size={{ width: 400, height: 300 }}
            onClose={() => {}}
          >
            <div>{`body ${i}`}</div>
          </FloatingFrame>
        ))}
      </I18nProvider>,
    );

    const layer = document.querySelector("[data-floating-frame-layer]") as HTMLElement;
    expect(layer).not.toBeNull();
    expect(layer.parentElement).toBe(document.body);
    expect(Number(layer.style.zIndex)).toBeGreaterThan(45);
    expect(Number(layer.style.zIndex)).toBeLessThan(50);

    const first = document.querySelector("[data-win0-float-root]") as HTMLElement;
    const last = document.querySelector("[data-win5-float-root]") as HTMLElement;
    expect(Number(last.style.zIndex)).toBeGreaterThan(Number(first.style.zIndex));

    fireEvent.pointerDown(first);
    expect(Number(first.style.zIndex)).toBeGreaterThan(Number(last.style.zIndex));

    act(() => {
      useSidePanelStore.setState({ pinned: false });
    });
    expect(Number(layer.style.zIndex)).toBeLessThan(40);
    expect(screen.getByText("body 0")).toBeInTheDocument();

    view.unmount();
    expect(document.querySelector("[data-floating-frame-layer]")).toBeNull();
  });

  it("clamps position and size when the viewport shrinks", () => {
    render(
      <I18nProvider locale="en">
        <FloatingFrame
          hookPrefix="chat"
          title="Chat"
          position={{ x: 700, y: 400 }}
          size={{ width: 450, height: 350 }}
          onClose={() => {}}
        >
          <div>chat body</div>
        </FloatingFrame>
      </I18nProvider>,
    );

    const root = document.querySelector("[data-chat-float-root]") as HTMLElement;
    expect(root.style.left).toBe("700px");
    expect(root.style.top).toBe("400px");

    act(() => {
      Object.defineProperty(window, "innerWidth", { value: 600, writable: true, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: 300, writable: true, configurable: true });
      window.dispatchEvent(new Event("resize"));
    });

    expect(Number.parseFloat(root.style.width)).toBeLessThanOrEqual(600);
    expect(Number.parseFloat(root.style.height)).toBeLessThanOrEqual(300);
    expect(Number.parseFloat(root.style.left)).toBeLessThanOrEqual(150);
    expect(Number.parseFloat(root.style.top)).toBe(0);
  });

  it("mounts FloatingDragShield during titlebar drag and unmounts it on pointerup", () => {
    render(
      <I18nProvider locale="en">
        <FloatingFrame
          hookPrefix="chat"
          title="Chat"
          position={{ x: 100, y: 100 }}
          size={{ width: 400, height: 300 }}
          onClose={() => {}}
        >
          <div>chat body</div>
        </FloatingFrame>
      </I18nProvider>,
    );

    const titlebar = document.querySelector("[data-chat-float-titlebar]") as HTMLElement;
    expect(document.querySelector("[data-floating-drag-shield]")).toBeNull();

    fireEvent.pointerDown(titlebar, { button: 0, pointerId: 1, clientX: 120, clientY: 120 });
    expect(document.querySelector("[data-floating-drag-shield]")).not.toBeNull();

    fireEvent.pointerUp(window, { pointerId: 1, clientX: 140, clientY: 140 });
    expect(document.querySelector("[data-floating-drag-shield]")).toBeNull();
  });
});
