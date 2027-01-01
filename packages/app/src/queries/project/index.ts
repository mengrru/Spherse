import type { ProjectRpcClient } from "../../lib/rpc/typed";
import { useProjectAgents } from "./agents";
import { useProjectSessions } from "./sessions";

export { clearProjectQueries } from "./lifecycle";
export {
  createProjectAgent,
  deleteProjectAgent,
  ensureProjectAgents,
  getCachedAgents,
  refreshProjectAgentProfile,
  refreshProjectAgents,
  removeProjectAgentProfile,
  updateProjectAgent,
  useProjectAgentProfile,
  useProjectAgents,
} from "./agents";
export {
  createProjectSession,
  deleteProjectSession,
  ensureProjectSession,
  fetchProjectSessionCatalog,
  getCachedProjectSessionIds,
  getCachedSession,
  loadMoreProjectSessions,
  refreshProjectSessions,
  renameProjectSession,
  useProjectSession,
  useSessionSearch,
} from "./sessions";

export function useProjectCatalog(projectId: string, rpc: ProjectRpcClient | null) {
  const agentsQuery = useProjectAgents(projectId, rpc);
  const sessionsQuery = useProjectSessions(projectId, rpc);
  return {
    agents: agentsQuery.agents,
    sessions: sessionsQuery.sessions,
    sessionPaging: sessionsQuery.sessionPaging,
    loading: agentsQuery.loading || sessionsQuery.loading,
    error: agentsQuery.error ?? sessionsQuery.error,
  };
}
