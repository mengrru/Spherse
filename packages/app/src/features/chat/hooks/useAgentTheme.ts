import type { ResourceClient } from "../../../lib/rpc/resource-client";
import { selectAgentThemeRevision, useAgentThemeStore } from "../../../stores/agent-theme-store";
import { usePreviewTicketStatus } from "../../../stores/preview-ticket-store";

export function useAgentTheme(
  resources: ResourceClient | undefined,
  agentId: string | undefined,
  slug: string | undefined,
  projectId: string | undefined,
): string {
  const { ready, readyEpoch } = usePreviewTicketStatus(projectId);
  const revision = useAgentThemeStore((state) => selectAgentThemeRevision(state, projectId, slug));

  if (!resources || !agentId || !slug || !ready) return "";

  void readyEpoch;
  return resources.getPreviewUrl(`.spherse/agents/${slug}/theme.css`, revision);
}
