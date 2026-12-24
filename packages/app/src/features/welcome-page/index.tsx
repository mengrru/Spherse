import { useCallback } from "react";
import { useI18n } from "@spherse/i18n/react";
import { SandboxedHtmlFrame } from "../../components/SandboxedHtmlFrame";
import { useProjectCtx } from "../../context/project-context";
import { useProjectRpc, useResourceClient } from "../../lib/use-connection";
import { invalidateWelcomePage, useWelcomePage } from "../../queries/welcome-page";
import { useFadeReveal } from "../../hooks/use-fade-reveal";
import { useWatchedHtmlFile } from "../../hooks/use-watched-html-file";
import { cn } from "../../lib/utils";
import { usePreviewTicketStatus } from "../../stores/preview-ticket-store";

const HTML_EXTENSIONS = new Set(["html", "htm"]);

function getFileExtension(filePath: string): string {
  return filePath.split(".").pop()?.toLowerCase() ?? "";
}

export function WelcomePage({
  fallback,
}: {
  fallback: React.ReactNode;
}) {
  const { t } = useI18n();
  const { projectId } = useProjectCtx();
  const rpc = useProjectRpc(projectId);
  const resources = useResourceClient(projectId);
  const { readyEpoch } = usePreviewTicketStatus(projectId);
  const { data, isError } = useWelcomePage(projectId, rpc);

  const path = isError ? null : data?.path;
  const watchPath = isError ? null : (data?.watchPath ?? null);
  const handleMissingFileCreated = useCallback(() => {
    void invalidateWelcomePage(projectId);
  }, [projectId]);

  const { reloadKey, loadError, markLoadError } = useWatchedHtmlFile({
    projectId,
    rpc,
    path,
    watchPath,
    onWatchChangeWhenMissing: handleMissingFileCreated,
    onFileMissing: handleMissingFileCreated,
  });

  const imageReveal = useFadeReveal(`${projectId}:${path ?? ""}:${reloadKey}:${readyEpoch}`);

  if (path === undefined) return null;
  if (path === null) return <>{fallback}</>;

  if (loadError) {
    return (
      <div className="flex h-full items-center justify-center text-muted-foreground">
        <p>{t("welcome-page.loadFailed")}</p>
      </div>
    );
  }

  const ext = getFileExtension(path);
  const isHtml = HTML_EXTENSIONS.has(ext);

  if (isHtml) {
    return (
      <SandboxedHtmlFrame
        projectId={projectId}
        filePath={path}
        container="home"
        reloadKey={reloadKey}
        className="flex-1 w-full border-0"
        title={t("welcome-page.title")}
        onError={markLoadError}
      />
    );
  }

  const previewUrl = resources.getPreviewUrl(path, reloadKey > 0 ? reloadKey : undefined);
  if (!previewUrl) return null;

  return (
    <div className="flex h-full items-center justify-center p-8">
      <img
        key={`${path}-${reloadKey}-${readyEpoch}`}
        src={previewUrl}
        alt={t("welcome-page.title")}
        className={cn("max-h-full max-w-full object-contain", imageReveal.className)}
        onLoad={imageReveal.onLoad}
        onAnimationStart={imageReveal.onAnimationStart}
        onAnimationEnd={imageReveal.onAnimationEnd}
        onError={() => {
          imageReveal.onError();
          markLoadError();
        }}
      />
    </div>
  );
}
