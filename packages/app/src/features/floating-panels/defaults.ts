import { MIN_FLOATING_PANEL_HEIGHT, MIN_FLOATING_PANEL_WIDTH } from "@spherse/contracts";
import type { FloatingPanelDefaultPosition, FloatingPanelDefaultSize } from "../../lib/types";

export interface FloatingPanelPosition {
  x: number;
  y: number;
}

export interface FloatingPanelSize {
  width: number;
  height: number;
}

export interface FloatingPanelRect {
  position: FloatingPanelPosition;
  size: FloatingPanelSize;
}

export interface FloatingPanelLayoutDefaults {
  defaultSize?: FloatingPanelDefaultSize;
  defaultPosition?: FloatingPanelDefaultPosition;
}

export type ToolbarPlacement = "top" | "bottom" | "inset";

export const DEFAULT_PANEL_WIDTH = 320;
export const DEFAULT_PANEL_HEIGHT = 240;
export const MIN_PANEL_WIDTH = MIN_FLOATING_PANEL_WIDTH;
export const MIN_PANEL_HEIGHT = MIN_FLOATING_PANEL_HEIGHT;
export const PANEL_TOOLBAR_HEIGHT = 32;
export const PANEL_MARGIN = 20;
export const CASCADE_STEP = 28;
export const CASCADE_WRAP = 6;
export const VIEWPORT_GUTTER = 16;

function clampFloatingPanelSize(
  size: FloatingPanelSize,
  viewportWidth: number,
  viewportHeight: number,
): FloatingPanelSize {
  const safeVw = Math.max(1, viewportWidth);
  const safeVh = Math.max(1, viewportHeight);
  const maxWidth = Math.max(1, safeVw - Math.min(VIEWPORT_GUTTER, safeVw - 1));
  const maxHeight = Math.max(1, safeVh - Math.min(VIEWPORT_GUTTER, safeVh - 1));
  const minWidth = Math.min(MIN_PANEL_WIDTH, maxWidth);
  const minHeight = Math.min(MIN_PANEL_HEIGHT, maxHeight);

  return {
    width: Math.min(maxWidth, Math.max(minWidth, size.width)),
    height: Math.min(maxHeight, Math.max(minHeight, size.height)),
  };
}

export function clampFloatingPanelRect(
  position: FloatingPanelPosition,
  size: FloatingPanelSize,
  viewportWidth: number,
  viewportHeight: number,
): FloatingPanelRect {
  const safeVw = Math.max(1, viewportWidth);
  const safeVh = Math.max(1, viewportHeight);
  const effectiveSize = clampFloatingPanelSize(size, safeVw, safeVh);
  const maxX = Math.max(0, safeVw - effectiveSize.width);
  const maxY = Math.max(0, safeVh - effectiveSize.height);
  const x = Math.max(0, Math.min(position.x, maxX));
  const y = Math.max(0, Math.min(position.y, maxY));

  return {
    position: { x, y },
    size: effectiveSize,
  };
}

export function getDefaultFloatingPanelRect(
  index: number,
  viewportWidth: number,
  viewportHeight: number,
  defaults?: FloatingPanelLayoutDefaults,
): FloatingPanelRect {
  const safeVw = Math.max(1, viewportWidth);
  const safeVh = Math.max(1, viewportHeight);
  const desiredSize: FloatingPanelSize = defaults?.defaultSize
    ? { width: defaults.defaultSize.width, height: defaults.defaultSize.height }
    : { width: DEFAULT_PANEL_WIDTH, height: DEFAULT_PANEL_HEIGHT };
  const effectiveSize = clampFloatingPanelSize(desiredSize, safeVw, safeVh);

  let rawPos: FloatingPanelPosition;
  if (defaults?.defaultPosition) {
    const offsetX = defaults.defaultPosition.offsetX ?? PANEL_MARGIN;
    const offsetY = defaults.defaultPosition.offsetY ?? PANEL_MARGIN;
    switch (defaults.defaultPosition.anchor) {
      case "top-left":
        rawPos = { x: offsetX, y: offsetY };
        break;
      case "top-right":
        rawPos = { x: safeVw - effectiveSize.width - offsetX, y: offsetY };
        break;
      case "bottom-left":
        rawPos = { x: offsetX, y: safeVh - effectiveSize.height - offsetY };
        break;
      case "bottom-right":
        rawPos = {
          x: safeVw - effectiveSize.width - offsetX,
          y: safeVh - effectiveSize.height - offsetY,
        };
        break;
    }
  } else {
    const offset = (index % CASCADE_WRAP) * CASCADE_STEP;
    rawPos = {
      x: safeVw - effectiveSize.width - PANEL_MARGIN - offset,
      y: safeVh - effectiveSize.height - PANEL_MARGIN - offset,
    };
  }

  return clampFloatingPanelRect(rawPos, effectiveSize, safeVw, safeVh);
}

export function resolveToolbarPlacement(
  y: number,
  height: number,
  viewportHeight: number,
): ToolbarPlacement {
  const clearance = PANEL_TOOLBAR_HEIGHT + 4;
  if (y >= clearance) return "top";
  if (y + height + clearance <= viewportHeight) return "bottom";
  return "inset";
}
