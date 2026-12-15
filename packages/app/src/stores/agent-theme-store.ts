import { create } from "zustand";

interface ProjectAgentThemeRevisions {
  baseRevision: number;
  bySlug: Record<string, number>;
}

interface AgentThemeStoreState {
  epoch: number;
  byProject: Record<string, ProjectAgentThemeRevisions>;
  bumpAgent: (projectId: string, slug: string) => void;
  bumpProject: (projectId: string) => void;
  clearProject: (projectId: string) => void;
}

let revisionSeq = 0;

function nextRevision(): number {
  revisionSeq += 1;
  return revisionSeq;
}

export function extractAgentThemeSlug(changedPath: string): string | null {
  const normalized = changedPath.replace(/\\/g, "/");
  const match = normalized.match(/^(?:\.spherse\/)?agents\/([^/]+)\/theme\.css$/);
  return match?.[1] ?? null;
}

export function selectAgentThemeRevision(
  state: AgentThemeStoreState,
  projectId: string | undefined,
  slug: string | undefined,
): number {
  if (!projectId || !slug) return state.epoch;
  const project = state.byProject[projectId];
  if (!project) return state.epoch;
  return Math.max(state.epoch, project.baseRevision, project.bySlug[slug] ?? 0);
}

export const useAgentThemeStore = create<AgentThemeStoreState>((set) => ({
  epoch: 0,
  byProject: {},

  bumpAgent(projectId, slug) {
    const rev = nextRevision();
    set((state) => {
      const current = state.byProject[projectId] ?? { baseRevision: 0, bySlug: {} };
      return {
        byProject: {
          ...state.byProject,
          [projectId]: {
            ...current,
            bySlug: { ...current.bySlug, [slug]: rev },
          },
        },
      };
    });
  },

  bumpProject(projectId) {
    const rev = nextRevision();
    set((state) => {
      const current = state.byProject[projectId] ?? { baseRevision: 0, bySlug: {} };
      return {
        byProject: {
          ...state.byProject,
          [projectId]: {
            ...current,
            baseRevision: rev,
          },
        },
      };
    });
  },

  clearProject(projectId) {
    const rev = nextRevision();
    set((state) => {
      if (!(projectId in state.byProject)) {
        return { epoch: rev };
      }
      const { [projectId]: _removed, ...rest } = state.byProject;
      return { epoch: rev, byProject: rest };
    });
  },
}));
