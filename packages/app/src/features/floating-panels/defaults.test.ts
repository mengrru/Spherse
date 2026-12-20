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

  it("cascades default positions for multiple panels", () => {
    const r0 = getDefaultFloatingPanelRect(0, 1280, 800);
    const r1 = getDefaultFloatingPanelRect(1, 1280, 800);
    expect(r1.position.x).toBeLessThan(r0.position.x);
    expect(r1.position.y).toBeLessThan(r0.position.y);
  });

  it("picks top, bottom, or inset toolbar placement based on available clearance", () => {
    expect(resolveToolbarPlacement(80, 200, 800)).toBe("top");
    expect(resolveToolbarPlacement(10, 200, 800)).toBe("bottom");
    expect(resolveToolbarPlacement(10, 780, 800)).toBe("inset");
  });
});
