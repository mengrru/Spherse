import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { XIcon } from "lucide-react";
import { useI18n } from "@spherse/i18n/react";
import type { ChatAttachment } from "./types";
import { useProjectCtx } from "../../context/project-context";
import { useResourceClient } from "../../lib/use-connection";
import { usePreviewTicketStatus } from "../../stores/preview-ticket-store";

interface MessageAttachmentsProps {
  attachments: ChatAttachment[];
}

export function MessageAttachments({ attachments }: MessageAttachmentsProps) {
  const { t } = useI18n();
  const { projectId } = useProjectCtx();
  const resources = useResourceClient(projectId);
  const { readyEpoch } = usePreviewTicketStatus(projectId);
  void readyEpoch;
  const [openPath, setOpenPath] = useState<string | null>(null);

  useEffect(() => {
    if (!openPath) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenPath(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openPath]);

  if (!resources) return null;
  const images = attachments.filter((a) => a.type === "image");
  if (images.length === 0) return null;
  const openSrc = openPath ? resources.getPreviewUrl(openPath) : "";

  return (
    <>
      <div className="mt-2 flex flex-wrap gap-2">
        {images.map((att) => {
          const src = resources.getPreviewUrl(att.path);
          if (!src) return null;
          return (
            <button
              type="button"
              key={att.path}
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
      {openPath && openSrc &&
        createPortal(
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
        )}
    </>
  );
}
