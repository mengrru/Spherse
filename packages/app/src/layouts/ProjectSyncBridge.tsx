import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useI18n } from "@spherse/i18n/react";
import {
  parseContract,
  schemas,
  type SyncPhaseContract,
  type SyncStatusSnapshotContract,
} from "@spherse/contracts";
import { useHostBridge } from "../context/host-bridge-context";
import { useProjectCtx } from "../context/project-context";
import { useBusSubscription } from "../hooks/useBusSubscription";
import { useReconnectedSync } from "../hooks/useReconnectedSync";
import { useProjectRpc } from "../lib/use-connection";
import { fetchAndSyncBasicInfo, invalidateBasicInfo } from "../queries/basic-info";
import { invalidateCloudSyncStatus, setCloudSyncStatusCache } from "../queries/cloud-sync";
import { invalidateProjectFileQueries } from "../queries/content";
import { invalidateCustomSidePanel } from "../queries/custom-side-panel";
import { invalidateFloatingPanels } from "../queries/floating-panels";
import { invalidateProjectSkillQueries } from "../queries/skills";
import { invalidateThemeSettings, THEME_SETTINGS_CSS_PATH } from "../queries/theme-settings";
import { invalidateWelcomePage } from "../queries/welcome-page";
import { queryClient } from "../queries/client";
import { projectQueryKeys } from "../queries/keys";
import { useAppStore } from "../stores/app-store";
import { PROJECT_CONFIG_PATH } from "./ProjectConfigQueryBridge";

function isSkillPath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.startsWith(".spherse/skills/") || lower.startsWith(".agents/skills/");
}

function isAgentPath(path: string): boolean {
  return path.toLowerCase().startsWith(".spherse/agents/");
}

export function ProjectSyncBridge() {
  const { projectId } = useProjectCtx();
  const bridge = useHostBridge();
  const rpc = useProjectRpc(projectId);
  const { t } = useI18n();
  const rpcRef = useRef(rpc);
  const tRef = useRef(t);
  const prevConflictCountRef = useRef(0);
  const prevPhaseRef = useRef<SyncPhaseContract | null>(null);

  useEffect(() => {
    rpcRef.current = rpc;
  }, [rpc]);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useEffect(() => {
    prevConflictCountRef.current = 0;
    prevPhaseRef.current = null;
  }, [projectId]);

  useBusSubscription(projectId, "sync", (eventType, rawPayload) => {
    if (eventType === "status") {
      let status: SyncStatusSnapshotContract;
      try {
        status = parseContract(schemas.syncStatusSnapshot, rawPayload);
      } catch {
        return;
      }
      setCloudSyncStatusCache(projectId, status);

      const nextConflictCount = status.pendingConflicts.length;
      if (nextConflictCount > prevConflictCountRef.current) {
        toast.warning(tRef.current("cloud-sync.conflicts.notice", { count: nextConflictCount }));
      }
      prevConflictCountRef.current = nextConflictCount;

      if (status.phase !== prevPhaseRef.current) {
        if (status.phase === "paused_deleted") {
          toast.warning(tRef.current("cloud-sync.pausedDeleted.notice"));
        } else if (status.phase === "paused_forbidden") {
          toast.warning(tRef.current("cloud-sync.pausedForbidden.notice"));
        }
        prevPhaseRef.current = status.phase;
      }
      return;
    }

    if (eventType === "pulled") {
      let parsed: { paths: string[]; headRevision: number };
      try {
        parsed = parseContract(schemas.syncPulledEvent, rawPayload);
      } catch {
        return;
      }

      let configChanged = false;
      let skillsChanged = false;
      let themeChanged = false;
      let agentsChanged = false;

      for (const rawPath of parsed.paths) {
        const path = rawPath.replace(/\\/g, "/");
        void invalidateProjectFileQueries(projectId, path);
        if (path.toLowerCase() === PROJECT_CONFIG_PATH) configChanged = true;
        if (isSkillPath(path)) skillsChanged = true;
        if (path.toLowerCase() === THEME_SETTINGS_CSS_PATH) themeChanged = true;
        if (isAgentPath(path)) agentsChanged = true;
      }

      if (configChanged) {
        void invalidateWelcomePage(projectId);
        void invalidateCustomSidePanel(projectId);
        void invalidateFloatingPanels(projectId);
        const activeRpc = rpcRef.current;
        if (activeRpc) {
          void fetchAndSyncBasicInfo(projectId, activeRpc).catch(() => undefined);
        } else {
          void invalidateBasicInfo(projectId);
        }
        void useAppStore.getState().refreshProjects(bridge).catch(() => undefined);
      }
      if (skillsChanged) {
        void invalidateProjectSkillQueries(projectId);
      }
      if (themeChanged) {
        void invalidateThemeSettings(projectId);
      }
      if (agentsChanged) {
        void queryClient.invalidateQueries({ queryKey: projectQueryKeys.agents(projectId) });
        void queryClient.invalidateQueries({
          queryKey: projectQueryKeys.agentProfiles(projectId),
        });
      }
    }
  });

  useReconnectedSync(() => {
    void invalidateCloudSyncStatus(projectId);
  });

  return null;
}
