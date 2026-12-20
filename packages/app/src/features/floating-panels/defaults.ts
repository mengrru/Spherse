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

export type ToolbarPlacement = "top" | "bottom" | "inset";

export const DEFAULT_PANEL_WIDTH = 320;
export const DEFAULT_PANEL_HEIGHT = 240;
export const MIN_PANEL_WIDTH = 120;
export const MIN_PANEL_HEIGHT = 80;
export const PANEL_TOOLBAR_HEIGHT = 32;
export const PANEL_MARGIN = 20;
export const CASCADE_STEP = 28;
export const CASCADE_WRAP = 6;
export const VIEWPORT_GUTTER = 16;

export function clampFloatingPanelRect(
  position: FloatingPanelPosition,
  size: FloatingPanelSize,
  viewportWidth: number,
  viewportHeight: number,
): FloatingPanelRect {
  const safeVw = Math.max(1, viewportWidth);
  const safeVh = Math.max(1, viewportHeight);
  const maxWidth = Math.max(1, safeVw - Math.min(VIEWPORT_GUTTER, safeVw - 1));
  const maxHeight = Math.max(1, safeVh - Math.min(VIEWPORT_GUTTER, safeVh - 1));
  const minWidth = Math.min(MIN_PANEL_WIDTH, maxWidth);
  const minHeight = Math.min(MIN_PANEL_HEIGHT, maxHeight);

  const width = Math.min(maxWidth, Math.max(minWidth, size.width));
  const height = Math.min(maxHeight, Math.max(minHeight, size.height));
  const maxX = Math.max(0, safeVw - width);
  const maxY = Math.max(0, safeVh - height);
  const x = Math.max(0, Math.min(position.x, maxX));
  const y = Math.max(0, Math.min(position.y, maxY));

  return {
    position: { x, y },
    size: { width, height },
  };
}

export function getDefaultFloatingPanelRect(
  index: number,
  viewportWidth: number,
  viewportHeight: number,
): FloatingPanelRect {
  const offset = (index % CASCADE_WRAP) * CASCADE_STEP;
  const rawPos: FloatingPanelPosition = {
    x: viewportWidth - DEFAULT_PANEL_WIDTH - PANEL_MARGIN - offset,
    y: viewportHeight - DEFAULT_PANEL_HEIGHT - PANEL_MARGIN - offset,
  };
  return clampFloatingPanelRect(
    rawPos,
    { width: DEFAULT_PANEL_WIDTH, height: DEFAULT_PANEL_HEIGHT },
    viewportWidth,
    viewportHeight,
  );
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
