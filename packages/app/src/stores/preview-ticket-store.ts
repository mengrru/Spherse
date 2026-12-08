import { create } from "zustand";
import { useAppStore } from "./app-store";
import { isLocalRuntimeBaseUrl } from "../lib/rpc/shared";

export interface PreviewTicketEntry {
  baseUrl: string;
  ticket: string;
  expiresAt: number;
  readyEpoch: number;
}

interface PreviewTicketState {
  byProject: Record<string, PreviewTicketEntry>;
  setTicket: (
    projectId: string,
    entry: { baseUrl: string; ticket: string; expiresAt: number },
    options?: { bumpEpoch?: boolean },
  ) => void;
  clearProject: (projectId: string) => void;
  clearAll: () => void;
}

export const usePreviewTicketStore = create<PreviewTicketState>((set) => ({
  byProject: {},
  setTicket: (projectId, entry, options) =>
    set((state) => {
      const prev = state.byProject[projectId];
      const shouldBump =
        options?.bumpEpoch === true ||
        !prev ||
        prev.baseUrl !== entry.baseUrl ||
        prev.expiresAt <= Date.now();
      const readyEpoch = shouldBump ? (prev?.readyEpoch ?? 0) + 1 : prev.readyEpoch;
      return {
        byProject: {
          ...state.byProject,
          [projectId]: {
            baseUrl: entry.baseUrl,
            ticket: entry.ticket,
            expiresAt: entry.expiresAt,
            readyEpoch,
          },
        },
      };
    }),
  clearProject: (projectId) =>
    set((state) => {
      if (!(projectId in state.byProject)) return state;
      const next = { ...state.byProject };
      delete next[projectId];
      return { byProject: next };
    }),
  clearAll: () => set({ byProject: {} }),
}));

export function getPreviewTicket(baseUrl: string, projectId: string): string | null {
  const entry = usePreviewTicketStore.getState().byProject[projectId];
  if (!entry || entry.baseUrl !== baseUrl) return null;
  if (entry.expiresAt <= Date.now()) return null;
  return entry.ticket;
}

export function requiresPreviewTicket(baseUrl: string, accessToken: string | null): boolean {
  return Boolean(baseUrl && accessToken && !isLocalRuntimeBaseUrl(baseUrl));
}

export function usePreviewTicketStatus(projectId: string | null | undefined): {
  ready: boolean;
  readyEpoch: number;
} {
  const baseUrl = useAppStore((s) => s.connection.baseUrl);
  const accessToken = useAppStore((s) => s.connection.accessToken);
  const entry = usePreviewTicketStore((s) => (projectId ? s.byProject[projectId] : undefined));

  if (!projectId) return { ready: false, readyEpoch: 0 };
  if (!requiresPreviewTicket(baseUrl, accessToken)) {
    return { ready: true, readyEpoch: 1 };
  }
  if (!entry || entry.baseUrl !== baseUrl) {
    return { ready: false, readyEpoch: 0 };
  }
  return { ready: true, readyEpoch: entry.readyEpoch };
}
