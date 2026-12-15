import type { ApiClient } from "../../../lib/api";
import { selectAgentThemeRevision, useAgentThemeStore } from "../../../stores/agent-theme-store";
import { usePreviewTicketStatus } from "../../../stores/preview-ticket-store";

export function useAgentTheme(
  client: ApiClient | undefined,
  agentId: string | undefined,
  slug: string | undefined,
  projectId: string | undefined,
): string {
  const { ready, readyEpoch } = usePreviewTicketStatus(projectId);
  const revision = useAgentThemeStore((state) => selectAgentThemeRevision(state, projectId, slug));

  if (!client || !agentId || !slug || !ready) return "";

  void readyEpoch;
  return client.getPreviewUrl(`.spherse/agents/${slug}/theme.css`, revision);
}
