import { useBusSubscription } from "./useBusSubscription";
import { useReconnectedSync } from "./useReconnectedSync";
import type { ProjectRpcClient } from "../lib/rpc/typed";
import {
  refreshProjectAgentProfile,
  refreshProjectAgents,
  refreshProjectSessions,
  removeProjectAgentProfile,
} from "../queries/project";

function parseAgentUpdatedPayload(payload: unknown): { agentId?: string; action?: string } {
  if (!payload || typeof payload !== "object") return {};
  const record = payload as { agentId?: unknown; action?: unknown };
  const agentId = typeof record.agentId === "string" && record.agentId.length > 0
    ? record.agentId
    : undefined;
  const action = typeof record.action === "string" ? record.action : undefined;
  return { agentId, action };
}

/**
 * Keeps the cached agent list in sync when agents are created/updated/deleted outside the UI
 * (e.g. by an agent calling the `manage_agent` tool).
 */
export function useAgentBusRefresh(projectId: string | undefined, rpc: ProjectRpcClient | null): void {
  useBusSubscription(projectId ?? "", "agent", (type, payload) => {
    if (type !== "agent_updated" || !projectId || !rpc) return;
    const { agentId, action } = parseAgentUpdatedPayload(payload);
    if (action === "deleted" && agentId) {
      removeProjectAgentProfile(projectId, agentId);
    } else {
      void refreshProjectAgentProfile(projectId, agentId);
    }
    void refreshProjectAgents(projectId).then(() => {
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
    void refreshProjectAgentProfile(projectId);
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
