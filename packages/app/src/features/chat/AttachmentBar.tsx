import { FileTextIcon, Loader2Icon, XIcon } from "lucide-react";
import { useI18n } from "@spherse/i18n/react";
import type { DraftAttachment } from "./types";
import { formatAttachmentBytes } from "./utils/attachments";

interface AttachmentBarProps {
  drafts: readonly DraftAttachment[];
  resolvePreviewUrl: (path: string) => string;
  onRemove: (id: string) => void;
}

export function AttachmentBar({ drafts, resolvePreviewUrl, onRemove }: AttachmentBarProps) {
  const { t } = useI18n();
  if (drafts.length === 0) return null;

  return (
    <div
      className="mb-2 flex flex-wrap items-center gap-2 rounded-md border border-border bg-card p-2"
      data-chat-attachment-bar
    >
      {drafts.map((draft) => {
        const busy = draft.status === "compressing" || draft.status === "uploading";
        if (draft.kind === "image") {
          const previewSrc =
            (draft.path ? resolvePreviewUrl(draft.path) : "") || draft.localPreviewUrl || "";
          return (
            <div key={draft.id} className="group/att relative size-16 shrink-0">
              {previewSrc ? (
                <img
                  src={previewSrc}
                  alt={draft.name}
                  className="size-16 rounded-md border border-border object-cover"
                />
              ) : (
                <div className="flex size-16 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground">
                  <Loader2Icon className="size-5 animate-spin" />
                </div>
              )}
              {busy && previewSrc ? (
                <div className="absolute inset-0 flex items-center justify-center rounded-md bg-background/60 text-foreground">
                  <Loader2Icon className="size-4 animate-spin" />
                </div>
              ) : null}
              <button
                type="button"
                onClick={() => onRemove(draft.id)}
                title={t("chat.removeAttachment")}
                aria-label={t("chat.removeAttachment")}
                className="absolute end-0.5 top-0.5 rounded-sm bg-background/80 p-0.5 text-muted-foreground opacity-100 backdrop-blur-sm transition-opacity hover:text-foreground [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/att:opacity-100 focus-visible:opacity-100"
              >
                <XIcon className="size-3" />
              </button>
            </div>
          );
        }

        return (
          <div
            key={draft.id}
            className="flex max-w-56 min-w-0 items-center gap-2 rounded-md border border-border bg-muted/50 ps-2 pe-1.5 py-1.5"
          >
            {busy ? (
              <Loader2Icon className="size-4 shrink-0 animate-spin text-muted-foreground" />
            ) : (
              <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
            )}
            <div className="min-w-0 flex-1 text-start">
              <p className="truncate text-xs font-medium text-foreground" title={draft.name}>
                {draft.name}
              </p>
              {draft.size !== undefined ? (
                <p className="text-3xs text-muted-foreground">{formatAttachmentBytes(draft.size)}</p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => onRemove(draft.id)}
              title={t("chat.removeAttachment")}
              aria-label={t("chat.removeAttachment")}
              className="shrink-0 rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
