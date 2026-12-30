import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { DownloadIcon, FileTextIcon, Loader2Icon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@spherse/i18n/react";
import type { ChatAttachment } from "./types";
import { formatAttachmentBytes } from "./utils/attachments";
import { useProjectCtx } from "../../context/project-context";
import { useHostBridge } from "../../context/host-bridge-context";
import { useResourceClient } from "../../lib/use-connection";
import { useFeature } from "../../lib/use-feature";
import { joinProjectPath } from "../../lib/project-path";
import { usePreviewTicketStatus } from "../../stores/preview-ticket-store";

interface MessageAttachmentsProps {
  attachments: ChatAttachment[];
  hasText?: boolean;
}

export function MessageAttachments({ attachments, hasText = true }: MessageAttachmentsProps) {
  const { t } = useI18n();
  const { projectId, projectRoot } = useProjectCtx();
  const bridge = useHostBridge();
  const resources = useResourceClient(projectId);
  const { readyEpoch } = usePreviewTicketStatus(projectId);
  void readyEpoch;
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [downloadingPath, setDownloadingPath] = useState<string | null>(null);

  const downloadFeatureEnabled = useFeature("file-download");
  const desktopDownload = bridge.desktopProject?.downloadFile;
  const canDownload =
    downloadFeatureEnabled && Boolean(desktopDownload ?? (resources && bridge.saveBlob));

  useEffect(() => {
    if (!openPath) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenPath(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openPath]);

  const images = attachments.filter(
    (a): a is Extract<ChatAttachment, { type: "image" }> => a.type === "image",
  );
  const files = attachments.filter(
    (a): a is Extract<ChatAttachment, { type: "file" }> => a.type === "file",
  );

  if (images.length === 0 && files.length === 0) return null;

  const openSrc = openPath && resources ? resources.getPreviewUrl(openPath) : "";

  const handleDownloadFile = async (att: Extract<ChatAttachment, { type: "file" }>) => {
    if (downloadingPath) return;
    setDownloadingPath(att.path);
    try {
      if (desktopDownload && projectRoot) {
        await desktopDownload(joinProjectPath(projectRoot, att.path), att.name);
        return;
      }
      if (!resources || !bridge.saveBlob) return;
      const blob = await resources.downloadFile(att.path);
      await bridge.saveBlob(att.name, blob);
    } catch (err) {
      toast.error(
        t("chat.attachmentDownloadFailed", {
          message: err instanceof Error ? err.message : String(err),
        }),
      );
    } finally {
      setDownloadingPath(null);
    }
  };

  return (
    <div className={hasText ? "mt-2 flex flex-col gap-2" : "flex flex-col gap-2"}>
      {images.length > 0 && resources ? (
        <div className="flex flex-wrap gap-2">
          {images.map((att, index) => {
            const src = resources.getPreviewUrl(att.path);
            if (!src) return null;
            return (
              <button
                type="button"
                key={`${att.path}-${index}`}
                onClick={() => setOpenPath(att.path)}
                className="block overflow-hidden rounded-md border border-border"
              >
                <img
                  src={src}
                  alt=""
                  className="max-h-48 max-w-full cursor-zoom-in object-cover"
                />
              </button>
            );
          })}
        </div>
      ) : null}

      {files.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {files.map((att, index) => {
            const isDownloading = downloadingPath === att.path;
            return (
              <div
                key={`${att.path}-${index}`}
                className="flex max-w-full min-w-0 items-center gap-2 rounded-md border border-primary-foreground/20 bg-primary-foreground/10 px-2.5 py-1.5"
              >
                <FileTextIcon className="size-4 shrink-0 opacity-80" />
                <div className="min-w-0 flex-1 text-start">
                  <p className="truncate text-xs font-medium leading-tight" title={att.name}>
                    {att.name}
                  </p>
                  {att.size !== undefined ? (
                    <p className="text-3xs leading-tight opacity-75">
                      {formatAttachmentBytes(att.size)}
                    </p>
                  ) : null}
                </div>
                {canDownload ? (
                  <button
                    type="button"
                    disabled={isDownloading}
                    onClick={() => void handleDownloadFile(att)}
                    title={t("chat.downloadAttachment")}
                    aria-label={t("chat.downloadAttachment")}
                    className="shrink-0 rounded-sm p-1 opacity-80 transition-opacity hover:bg-primary-foreground/15 hover:opacity-100 disabled:opacity-50"
                  >
                    {isDownloading ? (
                      <Loader2Icon className="size-3.5 animate-spin" />
                    ) : (
                      <DownloadIcon className="size-3.5" />
                    )}
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {openPath && openSrc
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              onClick={() => setOpenPath(null)}
              className="fixed inset-0 z-[100] flex items-center justify-center bg-background/95 p-6 backdrop-blur-sm"
            >
              <img
                src={openSrc}
                alt=""
                onClick={(event) => event.stopPropagation()}
                className="max-h-full max-w-full rounded-md object-contain"
              />
              <button
                type="button"
                onClick={() => setOpenPath(null)}
                aria-label={t("common.close")}
                title={t("common.close")}
                className="absolute end-4 top-4 rounded-full bg-background/80 p-2 text-foreground"
              >
                <XIcon />
              </button>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
