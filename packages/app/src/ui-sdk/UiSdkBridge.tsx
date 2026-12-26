import { useEffect } from "react";
import { useProjectCtx } from "../context/project-context";
import { useProjectRpc, useResourceClient } from "../lib/use-connection";
import { useSdkConfirmStore } from "./confirm-store";
import { useEventControlHandler } from "./event/use-event-bridge";
import { SdkConfirmDialog } from "./SdkConfirmDialog";
import { usePreviewFetchHandler } from "./use-preview-fetch-bridge";
import { useSdkMessageRouter } from "./use-sdk-message-router";
import { useActionMessageHandler } from "./use-spherse-message-listener";

export function UiSdkBridge() {
  const { projectId } = useProjectCtx();
  const rpc = useProjectRpc(projectId);
  const resources = useResourceClient(projectId);

  const onAction = useActionMessageHandler(projectId, rpc, resources);
  const onEventControl = useEventControlHandler(projectId);
  const onPreviewFetch = usePreviewFetchHandler(projectId);

  useSdkMessageRouter(projectId, {
    onAction,
    onEventControl,
    onPreviewFetch,
  });

  useEffect(() => {
    return () => {
      useSdkConfirmStore.getState().cancelForProject(projectId);
    };
  }, [projectId]);

  return <SdkConfirmDialog projectId={projectId} />;
}
