import { useCallback, useMemo, useState } from "react";
import { useI18n } from "@spherse/i18n/react";
import { toast } from "sonner";
import { DownloadIcon, ExternalLinkIcon, Loader2Icon, RotateCcwIcon, VideoOffIcon } from "lucide-react";
import { Button } from "../../components/ui/button";
import { useHostBridge } from "../../context/host-bridge-context";
import { useProjectCtx } from "../../context/project-context";
import { fileBasename } from "../../lib/file-name";
import { useResourceClient } from "../../lib/use-connection";
import { useFeature } from "../../lib/use-feature";
import { usePreviewTicketStatus } from "../../stores/preview-ticket-store";
import { downloadPreviewBlob } from "./preview-download";

function joinPath(root: string, rel: string): string {
  return `${root.replace(/\/+$/, "")}/${rel.replace(/^\/+/, "")}`;
}

interface VideoPreviewProps {
  filePath: string;
  refreshKey: number;
}

export function VideoPreview({ filePath, refreshKey }: VideoPreviewProps) {
  const { t } = useI18n();
  const { projectId, projectRoot } = useProjectCtx();
  const bridge = useHostBridge();
  const resources = useResourceClient(projectId);
  const { ready: ticketReady, readyEpoch } = usePreviewTicketStatus(projectId);

  const stateKey = `${projectId}:${filePath}:${refreshKey}:${readyEpoch}`;
  const [prevKey, setPrevKey] = useState(stateKey);
  const [failed, setFailed] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [downloading, setDownloading] = useState(false);

  if (prevKey !== stateKey) {
    setPrevKey(stateKey);
    setFailed(false);
    setRetryCount(0);
  }

  const videoUrl = useMemo(() => {
    void readyEpoch;
    void retryCount;
    if (!ticketReady || !resources) return "";
    return resources.getPreviewUrl(filePath, refreshKey > 0 ? refreshKey : undefined);
  }, [ticketReady, readyEpoch, resources, filePath, refreshKey, retryCount]);

  const videoRefCallback = useCallback((el: HTMLVideoElement | null) => {
    if (!el) return;
    return () => {
      el.pause();
      el.removeAttribute("src");
      el.load();
    };
  }, []);

  const desktopDownload = bridge.desktopProject?.downloadFile;
  const downloadFeatureEnabled = useFeature("file-download");
  const previewDownloadEnabled = useFeature("preview-asset-download");
  const openExternalEnabled = useFeature("open-file-external");
  const canDownload = Boolean(
    (downloadFeatureEnabled && (desktopDownload ?? bridge.saveBlob)) ||
      (previewDownloadEnabled && bridge.saveBlob && videoUrl),
  );

  const handleRetry = () => {
    setFailed(false);
    setRetryCount((c) => c + 1);
  };

  const handleOpen = () => {
    const absolute = joinPath(projectRoot, filePath);
    bridge.desktopProject?.openFileExternal(absolute).catch((err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    });
  };

  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      if (downloadFeatureEnabled && desktopDownload) {
        await desktopDownload(joinPath(projectRoot, filePath));
        return;
      }
      if (downloadFeatureEnabled && resources && bridge.saveBlob) {
        const blob = await resources.downloadFile(filePath);
        await bridge.saveBlob(fileBasename(filePath), blob);
        return;
      }
      if (previewDownloadEnabled && videoUrl && bridge.saveBlob) {
        const blob = await downloadPreviewBlob(videoUrl);
        await bridge.saveBlob(fileBasename(filePath), blob);
      }
    } catch (err) {
      toast.error(
        t("content-browser.unsupported.downloadFailed", {
          message: err instanceof Error ? err.message : String(err),
        }),
      );
    } finally {
      setDownloading(false);
    }
  };

  if (failed) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto p-6 text-center">
        <div className="flex flex-col items-center gap-4">
          <VideoOffIcon className="size-12 shrink-0 text-muted-foreground" />
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">
              {t("content-browser.video.unsupportedTitle")}
            </p>
            <p className="max-w-sm text-sm text-muted-foreground">
              {t("content-browser.video.unsupportedDescription")}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button variant="outline" size="sm" onClick={handleRetry}>
              <RotateCcwIcon />
              {t("content-browser.video.retry")}
            </Button>
            {canDownload && (
              <Button variant="outline" size="sm" onClick={handleDownload} disabled={downloading}>
                {downloading ? <Loader2Icon className="animate-spin" /> : <DownloadIcon />}
                {t("content-browser.unsupported.download")}
              </Button>
            )}
            {openExternalEnabled && (
              <Button variant="outline" size="sm" onClick={handleOpen}>
                <ExternalLinkIcon />
                {t("content-browser.unsupported.openExternally")}
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted p-4">
      {videoUrl ? (
        <video
          key={`${stateKey}:${retryCount}`}
          ref={videoRefCallback}
          src={videoUrl}
          controls
          playsInline
          preload="metadata"
          aria-label={fileBasename(filePath)}
          className="max-h-full max-w-full rounded-lg object-contain"
          onError={() => setFailed(true)}
        />
      ) : null}
    </div>
  );
}
