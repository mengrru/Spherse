import { useBusSubscription } from "./useBusSubscription";
import { useReconnectedSync } from "./useReconnectedSync";
import type { ProjectRpcClient } from "../lib/rpc/typed";
import { refreshProjectAgents, refreshProjectSessions } from "../queries/project";

/**
 * Keeps the cached agent list in sync when agents are created/updated/deleted outside the UI
 * (e.g. by an agent calling the `manage_agent` tool).
 */
export function useAgentBusRefresh(projectId: string | undefined, rpc: ProjectRpcClient | null): void {
  useBusSubscription(projectId ?? "", "agent", (type, payload) => {
    if (type !== "agent_updated" || !projectId || !rpc) return;
    void refreshProjectAgents(projectId).then(() => {
      const action = (payload as { action?: string }).action;
      if (action === "created" || action === "deleted") {
        void refreshProjectSessions(projectId);
      }
    });
  });

  // Connection-recovered compensation: agent/session changes that were
  // broadcast while disconnected are not replayed, so re-read the lists.
  // Accepted tradeoff: a refetch collapses per-agent "load more" depth back
  // to perPage; deeper pagination is treated as volatile browsing state.
  useReconnectedSync(() => {
    if (!projectId || !rpc) return;
    void refreshProjectAgents(projectId).then(() => {
      void refreshProjectSessions(projectId);
    });
  });
}

/**
 * Keeps the cached session list in sync when sessions are created/renamed/deleted
 * from another client (e.g. mobile web connected to the same server).
 */
export function useSessionBusRefresh(projectId: string | undefined): void {
  useBusSubscription(projectId ?? "", "session", (type) => {
    if (type !== "session_updated" || !projectId) return;
    void refreshProjectSessions(projectId);
  });
}
