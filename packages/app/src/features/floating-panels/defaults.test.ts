import { describe, expect, it } from "vitest";
import {
  clampFloatingPanelRect,
  getDefaultFloatingPanelRect,
  resolveToolbarPlacement,
} from "./defaults";

describe("floating-panels defaults", () => {
  it("clamps position and size non-destructively to small viewports", () => {
    const clamped = clampFloatingPanelRect(
      { x: 900, y: 700 },
      { width: 500, height: 400 },
      300,
      200,
    );
    expect(clamped.size.width).toBeLessThanOrEqual(284);
    expect(clamped.size.height).toBeLessThanOrEqual(184);
    expect(clamped.position.x).toBeGreaterThanOrEqual(0);
    expect(clamped.position.y).toBeGreaterThanOrEqual(0);
    expect(clamped.position.x + clamped.size.width).toBeLessThanOrEqual(300);
    expect(clamped.position.y + clamped.size.height).toBeLessThanOrEqual(200);
  });

  it("cascades default positions for multiple panels when defaultPosition is omitted", () => {
    const r0 = getDefaultFloatingPanelRect(0, 1280, 800);
    const r1 = getDefaultFloatingPanelRect(1, 1280, 800);
    expect(r1.position.x).toBeLessThan(r0.position.x);
    expect(r1.position.y).toBeLessThan(r0.position.y);
  });

  it("applies defaultSize and all four anchor defaultPositions without cascading offset", () => {
    expect(
      getDefaultFloatingPanelRect(3, 1280, 800, {
        defaultSize: { width: 256, height: 148 },
        defaultPosition: { anchor: "bottom-right", offsetX: 20, offsetY: 96 },
      }),
    ).toEqual({
      position: { x: 1280 - 256 - 20, y: 800 - 148 - 96 },
      size: { width: 256, height: 148 },
    });

    expect(
      getDefaultFloatingPanelRect(2, 1280, 800, {
        defaultSize: { width: 220, height: 140 },
        defaultPosition: { anchor: "top-left", offsetX: 0, offsetY: 12 },
      }),
    ).toEqual({
      position: { x: 0, y: 12 },
      size: { width: 220, height: 140 },
    });

    expect(
      getDefaultFloatingPanelRect(1, 1280, 800, {
        defaultSize: { width: 200, height: 120 },
        defaultPosition: { anchor: "top-right" },
      }),
    ).toEqual({
      position: { x: 1280 - 200 - 20, y: 20 },
      size: { width: 200, height: 120 },
    });

    expect(
      getDefaultFloatingPanelRect(1, 1280, 800, {
        defaultSize: { width: 200, height: 120 },
        defaultPosition: { anchor: "bottom-left", offsetY: 0 },
      }),
    ).toEqual({
      position: { x: 20, y: 800 - 120 },
      size: { width: 200, height: 120 },
    });
  });

  it("clamps oversized defaultSize before computing right/bottom anchor positions on narrow viewports", () => {
    const rect = getDefaultFloatingPanelRect(0, 390, 600, {
      defaultSize: { width: 500, height: 140 },
      defaultPosition: { anchor: "bottom-right", offsetX: 8, offsetY: 20 },
    });
    expect(rect.size.width).toBe(374);
    expect(rect.position.x).toBe(390 - 374 - 8);
    expect(rect.position.y).toBe(600 - 140 - 20);
  });

  it("picks top, bottom, or inset toolbar placement based on available clearance", () => {
    expect(resolveToolbarPlacement(80, 200, 800)).toBe("top");
    expect(resolveToolbarPlacement(10, 200, 800)).toBe("bottom");
    expect(resolveToolbarPlacement(10, 780, 800)).toBe("inset");
  });
});
