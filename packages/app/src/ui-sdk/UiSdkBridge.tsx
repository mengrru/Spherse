import { useEffect } from "react";
import { useProjectCtx } from "../context/project-context";
import { useProjectRpc, useResourceClient } from "../lib/use-connection";
import { useSdkConfirmStore } from "./confirm-store";
import { useEventBridge } from "./event/use-event-bridge";
import { SdkConfirmDialog } from "./SdkConfirmDialog";
import { usePreviewFetchBridge } from "./use-preview-fetch-bridge";
import { useSpherseMessageListener } from "./use-spherse-message-listener";

export function UiSdkBridge() {
  const { projectId } = useProjectCtx();
  const rpc = useProjectRpc(projectId);
  const resources = useResourceClient(projectId);

  useSpherseMessageListener(projectId, rpc, resources);
  useEventBridge(projectId, rpc);
  usePreviewFetchBridge(projectId);

  useEffect(() => {
    return () => {
      useSdkConfirmStore.getState().cancelForProject(projectId);
    };
  }, [projectId]);

  return <SdkConfirmDialog projectId={projectId} />;
}
