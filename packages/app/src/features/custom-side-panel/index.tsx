import { useCallback } from "react";
import { useI18n } from "@spherse/i18n/react";
import { SandboxedHtmlFrame } from "../../components/SandboxedHtmlFrame";
import { useProjectCtx } from "../../context/project-context";
import { useProjectRpc } from "../../lib/use-connection";
import { useWatchedHtmlFile } from "../../hooks/use-watched-html-file";
import { useCustomSidePanelStore } from "../../stores/custom-side-panel-store";
import { invalidateCustomSidePanel, useCustomSidePanel } from "../../queries/custom-side-panel";

export function CustomSidePanel({ children }: { children: React.ReactNode }) {
  const { projectId } = useProjectCtx();
  const rpc = useProjectRpc(projectId);
  const active = useCustomSidePanelStore((state) => state.isActive(projectId));
  const { data, isError, isLoading } = useCustomSidePanel(projectId, rpc);

  if (active && isLoading && data === undefined) {
    return <div className="h-full w-full" />;
  }

  const resolvedPath = isError ? null : data?.path;
  if (!(active && resolvedPath != null)) return <>{children}</>;

  return <CustomSidePanelFrame key={projectId} path={resolvedPath} />;
}

function CustomSidePanelFrame({ path }: { path: string }) {
  const { t } = useI18n();
  const { projectId } = useProjectCtx();
  const rpc = useProjectRpc(projectId);
  const handleFileMissing = useCallback(() => {
    void invalidateCustomSidePanel(projectId);
  }, [projectId]);
  const { reloadKey, loadError, markLoadError } = useWatchedHtmlFile({
    projectId,
    rpc,
    path,
    onFileMissing: handleFileMissing,
  });

  if (loadError) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-center text-muted-foreground">
        <p>{t("custom-side-panel.loadFailed")}</p>
      </div>
    );
  }

  return (
    <SandboxedHtmlFrame
      projectId={projectId}
      filePath={path}
      container="side-panel"
      reloadKey={reloadKey}
      className="h-full w-full border-0"
      title={t("custom-side-panel.title")}
      onError={markLoadError}
    />
  );
}
