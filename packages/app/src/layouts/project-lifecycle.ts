import type { HostBridge } from "../lib/host-bridge";
import { useAppStore } from "../stores/app-store";
import { clearProjectQueries } from "../queries/project";
import { clearLastRoute } from "../lib/localstorage/last-route";
import { clearProjectNavHistory } from "../lib/use-project-navigation";
import { clearProjectPendingInitialMessages } from "../lib/pending-initial-messages";
import { useChatSessionStore } from "../features/chat/runtime/session-store";
import { useAgentSessionListUiStore } from "../features/agent-session-list/store";
import { useTriggerStore } from "../features/agent-trigger/store";
import { useFloatingChatStore } from "../features/floating-chat/store";
import { useFloatingContentBrowserStore } from "../features/floating-content-browser/store";
import { useFloatingPanelsStore } from "../features/floating-panels/store";
import { useBrowserStore } from "../features/browser/store";
import { useTabsStore } from "../features/tabs/store";
import { useSplitPaneStore } from "../features/split-pane/store";
import { useCustomSidePanelStore } from "../stores/custom-side-panel-store";
import { usePreviewTicketStore } from "../stores/preview-ticket-store";
import { useAgentThemeStore } from "../stores/agent-theme-store";

export async function closeProjectCascade(
  bridge: HostBridge,
  projectId: string,
): Promise<string | null> {
  const nextProjectId = await useAppStore.getState().closeProject(bridge, projectId);
  useChatSessionStore.getState().disconnectProject(projectId);
  clearProjectQueries(projectId);
  useAgentSessionListUiStore.getState().clearProject(projectId);
  useTriggerStore.getState().clearProject(projectId);
  useFloatingChatStore.getState().clearProject(projectId);
  useFloatingContentBrowserStore.getState().clearProject(projectId);
  useFloatingPanelsStore.getState().clearProject(projectId);
  useBrowserStore.getState().clearProject(projectId);
  useTabsStore.getState().clearProject(projectId);
  useSplitPaneStore.getState().clearProject(projectId);
  useCustomSidePanelStore.getState().clearProject(projectId);
  usePreviewTicketStore.getState().clearProject(projectId);
  useAgentThemeStore.getState().clearProject(projectId);
  clearProjectPendingInitialMessages(projectId);
  clearProjectNavHistory(projectId);
  clearLastRoute(projectId);
  return nextProjectId;
}
