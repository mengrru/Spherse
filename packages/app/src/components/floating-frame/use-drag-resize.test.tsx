import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useDrag } from "./use-drag";
import { useResize } from "./use-resize";

function DragHarness({
  onStart,
  onEnd,
  onCommit,
}: {
  onStart: () => void;
  onEnd: () => void;
  onCommit: (pos: { x: number; y: number }) => void;
}) {
  const drag = useDrag({
    position: { x: 100, y: 100 },
    containerWidth: 200,
    containerHeight: 150,
    ignoreSelector: "[data-ignore]",
    onPositionChange: () => {},
    onCommit,
    onStart,
    onEnd,
  });

  return (
    <div data-testid="handle" onPointerDown={drag.onPointerDown}>
      <button type="button" data-ignore>
        Ignore
      </button>
    </div>
  );
}

function ResizeHarness({
  onStart,
  onEnd,
  onCommit,
}: {
  onStart: () => void;
  onEnd: () => void;
  onCommit: (size: { width: number; height: number }, pos: { x: number; y: number }) => void;
}) {
  const resize = useResize({
    size: { width: 200, height: 150 },
    position: { x: 100, y: 100 },
    minWidth: 120,
    minHeight: 80,
    clampToViewport: true,
    onSizeChange: () => {},
    onPositionChange: () => {},
    onCommit,
    onStart,
    onEnd,
  });

  return (
    <>
      <div data-testid="west" onPointerDown={resize.createHandler("w")} />
      <div data-testid="north" onPointerDown={resize.createHandler("n")} />
    </>
  );
}

describe("useDrag & useResize hardening", () => {
  it("ignores right-click mouse button and ignored child buttons without calling onStart/onEnd", () => {
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const onCommit = vi.fn();

    render(<DragHarness onStart={onStart} onEnd={onEnd} onCommit={onCommit} />);
    const handle = screen.getByTestId("handle");
    fireEvent.pointerDown(handle, { pointerType: "mouse", button: 2, clientX: 110, clientY: 110 });
    fireEvent.pointerDown(screen.getByText("Ignore"), {
      pointerType: "mouse",
      button: 0,
      clientX: 110,
      clientY: 110,
    });

    expect(onStart).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("pairs onStart and onEnd on unmount during an active drag", () => {
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const { unmount } = render(<DragHarness onStart={onStart} onEnd={onEnd} onCommit={vi.fn()} />);

    fireEvent.pointerDown(screen.getByTestId("handle"), {
      pointerType: "mouse",
      button: 0,
      pointerId: 1,
      clientX: 110,
      clientY: 110,
    });
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(0);

    unmount();
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("clamps west and north resize cleanly to minSize and viewport without snapping back", () => {
    Object.defineProperty(window, "innerWidth", { value: 1000, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const onCommit = vi.fn();

    render(<ResizeHarness onStart={onStart} onEnd={onEnd} onCommit={onCommit} />);

    const west = screen.getByTestId("west");
    fireEvent.pointerDown(west, { pointerType: "mouse", button: 0, pointerId: 2, clientX: 100, clientY: 120 });
    fireEvent.pointerUp(west, { pointerType: "mouse", button: 0, pointerId: 2, clientX: 500, clientY: 120 });
    expect(onCommit).toHaveBeenLastCalledWith({ width: 120, height: 150 }, { x: 180, y: 100 });

    const north = screen.getByTestId("north");
    fireEvent.pointerDown(north, { pointerType: "mouse", button: 0, pointerId: 3, clientX: 120, clientY: 100 });
    fireEvent.pointerUp(north, { pointerType: "mouse", button: 0, pointerId: 3, clientX: 120, clientY: -200 });
    expect(onCommit).toHaveBeenLastCalledWith({ width: 200, height: 250 }, { x: 100, y: 0 });
    expect(onStart).toHaveBeenCalledTimes(2);
    expect(onEnd).toHaveBeenCalledTimes(2);
  });

  it("ignores secondary pointers and ends cleanly via window fallback when setPointerCapture throws", () => {
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const onCommit = vi.fn();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    render(<DragHarness onStart={onStart} onEnd={onEnd} onCommit={onCommit} />);
    const handle = screen.getByTestId("handle");
    handle.setPointerCapture = vi.fn(() => {
      throw new Error("capture unsupported");
    });

    fireEvent.pointerDown(handle, { pointerType: "touch", button: 0, pointerId: 10, clientX: 100, clientY: 100 });
    fireEvent.pointerDown(handle, { pointerType: "touch", button: 0, pointerId: 11, clientX: 120, clientY: 120 });
    expect(onStart).toHaveBeenCalledTimes(1);

    fireEvent.pointerUp(window, { pointerType: "touch", button: 0, pointerId: 11, clientX: 200, clientY: 200 });
    expect(onEnd).toHaveBeenCalledTimes(0);

    fireEvent.pointerUp(window, { pointerType: "touch", button: 0, pointerId: 10, clientX: 150, clientY: 140 });
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith({ x: 150, y: 140 });
    warnSpy.mockRestore();
  });

  it("cleans up drag and fires onEnd on lostpointercapture", () => {
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const onCommit = vi.fn();

    render(<DragHarness onStart={onStart} onEnd={onEnd} onCommit={onCommit} />);
    const handle = screen.getByTestId("handle");
    handle.setPointerCapture = vi.fn();

    fireEvent.pointerDown(handle, { pointerType: "mouse", button: 0, pointerId: 7, clientX: 100, clientY: 100 });
    expect(onStart).toHaveBeenCalledTimes(1);

    fireEvent(handle, new Event("lostpointercapture"));
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith({ x: 100, y: 100 });
  });
});
