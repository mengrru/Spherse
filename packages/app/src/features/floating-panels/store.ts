import { create } from "zustand";
import {
  MIN_PANEL_HEIGHT,
  MIN_PANEL_WIDTH,
  type FloatingPanelPosition,
  type FloatingPanelRect,
  type FloatingPanelSize,
} from "./defaults";

interface PersistedFloatingPanelsState {
  layoutsByProject: Record<string, Record<string, FloatingPanelRect>>;
  zOrderByProject: Record<string, string[]>;
}

interface FloatingPanelsStore extends PersistedFloatingPanelsState {
  setPosition: (projectId: string, panelId: string, position: FloatingPanelPosition, fallbackSize: FloatingPanelSize) => void;
  setSize: (projectId: string, panelId: string, size: FloatingPanelSize, position: FloatingPanelPosition) => void;
  resetLayout: (projectId: string, panelId: string) => void;
  bringToFront: (projectId: string, panelId: string) => void;
  prunePanels: (projectId: string, validPanelIds: readonly string[]) => void;
  clearProject: (projectId: string) => void;
}

const STORAGE_KEY = "spherse:floating-panels:layout";

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseRect(raw: unknown): FloatingPanelRect | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const pos = rec.position as Record<string, unknown> | undefined;
  const size = rec.size as Record<string, unknown> | undefined;
  if (
    !pos ||
    !size ||
    !isFiniteNumber(pos.x) ||
    !isFiniteNumber(pos.y) ||
    !isFiniteNumber(size.width) ||
    !isFiniteNumber(size.height)
  ) {
    return null;
  }
  if (size.width < MIN_PANEL_WIDTH || size.height < MIN_PANEL_HEIGHT) {
    return null;
  }
  return {
    position: { x: pos.x, y: pos.y },
    size: { width: size.width, height: size.height },
  };
}

function loadFromStorage(): PersistedFloatingPanelsState {
  if (typeof localStorage === "undefined") {
    return { layoutsByProject: {}, zOrderByProject: {} };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { layoutsByProject: {}, zOrderByProject: {} };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { layoutsByProject: {}, zOrderByProject: {} };
    }
    const obj = parsed as Record<string, unknown>;
    const layoutsByProject: Record<string, Record<string, FloatingPanelRect>> = {};
    const zOrderByProject: Record<string, string[]> = {};

    if (obj.layoutsByProject && typeof obj.layoutsByProject === "object" && !Array.isArray(obj.layoutsByProject)) {
      for (const [projectId, panels] of Object.entries(obj.layoutsByProject as Record<string, unknown>)) {
        if (!panels || typeof panels !== "object" || Array.isArray(panels)) continue;
        const cleanPanels: Record<string, FloatingPanelRect> = {};
        for (const [panelId, rectRaw] of Object.entries(panels as Record<string, unknown>)) {
          const rect = parseRect(rectRaw);
          if (rect) cleanPanels[panelId] = rect;
        }
        if (Object.keys(cleanPanels).length > 0) {
          layoutsByProject[projectId] = cleanPanels;
        }
      }
    }

    if (obj.zOrderByProject && typeof obj.zOrderByProject === "object" && !Array.isArray(obj.zOrderByProject)) {
      for (const [projectId, list] of Object.entries(obj.zOrderByProject as Record<string, unknown>)) {
        if (!Array.isArray(list)) continue;
        const deduped: string[] = [];
        const seen = new Set<string>();
        for (const item of list) {
          if (typeof item === "string" && item && !seen.has(item)) {
            seen.add(item);
            deduped.push(item);
          }
        }
        if (deduped.length > 0) {
          zOrderByProject[projectId] = deduped;
        }
      }
    }

    return { layoutsByProject, zOrderByProject };
  } catch {
    return { layoutsByProject: {}, zOrderByProject: {} };
  }
}

function persist(state: PersistedFloatingPanelsState): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // storage full or unavailable
  }
}

function appendToZOrder(order: string[] | undefined, panelId: string): string[] {
  const existing = order ?? [];
  if (existing.length > 0 && existing[existing.length - 1] === panelId) {
    return existing;
  }
  return [...existing.filter((id) => id !== panelId), panelId];
}

export const useFloatingPanelsStore = create<FloatingPanelsStore>((set) => ({
  ...loadFromStorage(),

  setPosition(projectId, panelId, position, fallbackSize) {
    set((state) => {
      const projectLayouts = state.layoutsByProject[projectId] ?? {};
      const existing = projectLayouts[panelId];
      const nextRect: FloatingPanelRect = {
        position,
        size: existing?.size ?? fallbackSize,
      };
      const next: PersistedFloatingPanelsState = {
        layoutsByProject: {
          ...state.layoutsByProject,
          [projectId]: {
            ...projectLayouts,
            [panelId]: nextRect,
          },
        },
        zOrderByProject: {
          ...state.zOrderByProject,
          [projectId]: appendToZOrder(state.zOrderByProject[projectId], panelId),
        },
      };
      persist(next);
      return next;
    });
  },

  setSize(projectId, panelId, size, position) {
    set((state) => {
      const projectLayouts = state.layoutsByProject[projectId] ?? {};
      const next: PersistedFloatingPanelsState = {
        layoutsByProject: {
          ...state.layoutsByProject,
          [projectId]: {
            ...projectLayouts,
            [panelId]: { position, size },
          },
        },
        zOrderByProject: {
          ...state.zOrderByProject,
          [projectId]: appendToZOrder(state.zOrderByProject[projectId], panelId),
        },
      };
      persist(next);
      return next;
    });
  },

  resetLayout(projectId, panelId) {
    set((state) => {
      const projectLayouts = state.layoutsByProject[projectId];
      if (!projectLayouts || !(panelId in projectLayouts)) return state;
      const { [panelId]: _removed, ...restProjectLayouts } = projectLayouts;
      const layoutsByProject = { ...state.layoutsByProject };
      if (Object.keys(restProjectLayouts).length === 0) {
        delete layoutsByProject[projectId];
      } else {
        layoutsByProject[projectId] = restProjectLayouts;
      }
      const next: PersistedFloatingPanelsState = {
        layoutsByProject,
        zOrderByProject: state.zOrderByProject,
      };
      persist(next);
      return next;
    });
  },

  bringToFront(projectId, panelId) {
    set((state) => {
      const current = state.zOrderByProject[projectId];
      if (current && current[current.length - 1] === panelId) return state;
      const next: PersistedFloatingPanelsState = {
        layoutsByProject: state.layoutsByProject,
        zOrderByProject: {
          ...state.zOrderByProject,
          [projectId]: appendToZOrder(current, panelId),
        },
      };
      persist(next);
      return next;
    });
  },

  prunePanels(projectId, validPanelIds) {
    set((state) => {
      const validSet = new Set(validPanelIds);
      const currentLayouts = state.layoutsByProject[projectId];
      const currentZOrder = state.zOrderByProject[projectId];

      let layoutsChanged = false;
      const nextLayoutsByProject = { ...state.layoutsByProject };
      if (currentLayouts) {
        const filtered: Record<string, FloatingPanelRect> = {};
        for (const [id, rect] of Object.entries(currentLayouts)) {
          if (validSet.has(id)) {
            filtered[id] = rect;
          } else {
            layoutsChanged = true;
          }
        }
        if (layoutsChanged) {
          if (Object.keys(filtered).length === 0) {
            delete nextLayoutsByProject[projectId];
          } else {
            nextLayoutsByProject[projectId] = filtered;
          }
        }
      }

      let zOrderChanged = false;
      const nextZOrderByProject = { ...state.zOrderByProject };
      if (currentZOrder) {
        const filteredOrder = currentZOrder.filter((id) => validSet.has(id));
        if (filteredOrder.length !== currentZOrder.length) {
          zOrderChanged = true;
          if (filteredOrder.length === 0) {
            delete nextZOrderByProject[projectId];
          } else {
            nextZOrderByProject[projectId] = filteredOrder;
          }
        }
      }

      if (!layoutsChanged && !zOrderChanged) return state;
      const next: PersistedFloatingPanelsState = {
        layoutsByProject: nextLayoutsByProject,
        zOrderByProject: nextZOrderByProject,
      };
      persist(next);
      return next;
    });
  },

  clearProject(projectId) {
    set((state) => {
      const hasLayouts = projectId in state.layoutsByProject;
      const hasZOrder = projectId in state.zOrderByProject;
      if (!hasLayouts && !hasZOrder) return state;
      const { [projectId]: _l, ...layoutsByProject } = state.layoutsByProject;
      const { [projectId]: _z, ...zOrderByProject } = state.zOrderByProject;
      const next: PersistedFloatingPanelsState = { layoutsByProject, zOrderByProject };
      persist(next);
      return next;
    });
  },
}));
