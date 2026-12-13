import { create } from "zustand";
import type { SdkContainer } from "@spherse/sdk";
import { onSdkIframeUnregister } from "./iframe-registry";
import { recordConfirmCancel } from "./rate-limit";

const CONFIRM_HOST_TIMEOUT_MS = 300_000;

export interface PendingSdkConfirm {
  id: string;
  projectId: string;
  source?: MessageEventSource | null;
  container: SdkContainer;
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  destructive?: boolean;
}

interface InternalConfirm extends PendingSdkConfirm {
  settled: boolean;
  timer: ReturnType<typeof setTimeout>;
  resolve: (confirmed: boolean) => void;
}

interface SdkConfirmStore {
  pending: PendingSdkConfirm | null;
  request: (
    req: Omit<PendingSdkConfirm, "id">,
  ) => Promise<boolean> | null;
  settle: (confirmed: boolean, options?: { recordCooldown?: boolean }) => void;
  cancelForSource: (source: MessageEventSource) => void;
  cancelForProject: (projectId: string) => void;
  reset: () => void;
}

let activeConfirm: InternalConfirm | null = null;
let nextId = 1;

function finishActive(
  set: (partial: Partial<SdkConfirmStore>) => void,
  confirmed: boolean,
  recordCooldown = false,
): void {
  const current = activeConfirm;
  if (!current || current.settled) return;
  current.settled = true;
  clearTimeout(current.timer);
  activeConfirm = null;
  if (!confirmed && recordCooldown) {
    recordConfirmCancel(current.source);
  }
  set({ pending: null });
  current.resolve(confirmed);
}

export const useSdkConfirmStore = create<SdkConfirmStore>((set) => {
  onSdkIframeUnregister((source) => {
    if (activeConfirm && activeConfirm.source === source) {
      finishActive(set, false, false);
    }
  });

  return {
    pending: null,

    request(req) {
      if (activeConfirm) return null;
      return new Promise<boolean>((resolve) => {
        const id = `sdk-confirm-${nextId++}`;
        const timer = setTimeout(() => {
          if (activeConfirm?.id === id) {
            finishActive(set, false, false);
          }
        }, CONFIRM_HOST_TIMEOUT_MS);

        const entry: InternalConfirm = {
          ...req,
          id,
          settled: false,
          timer,
          resolve,
        };
        activeConfirm = entry;
        set({
          pending: {
            id: entry.id,
            projectId: entry.projectId,
            source: entry.source,
            container: entry.container,
            title: entry.title,
            message: entry.message,
            confirmText: entry.confirmText,
            cancelText: entry.cancelText,
            destructive: entry.destructive,
          },
        });
      });
    },

    settle(confirmed, options) {
      finishActive(set, confirmed, options?.recordCooldown ?? !confirmed);
    },

    cancelForSource(source) {
      if (activeConfirm && activeConfirm.source === source) {
        finishActive(set, false, false);
      }
    },

    cancelForProject(projectId) {
      if (activeConfirm && activeConfirm.projectId === projectId) {
        finishActive(set, false, false);
      }
    },

    reset() {
      finishActive(set, false, false);
    },
  };
});
