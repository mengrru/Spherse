import { DownloadIcon, Loader2Icon, AlertCircleIcon } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@spherse/i18n/react";
import type { ImageCard } from "./types";
import { useProjectCtx } from "../../context/project-context";
import { useProjectRpc, useResourceClient } from "../../lib/use-connection";
import { useHostBridge } from "../../context/host-bridge-context";
import { isPathInsideProject, joinProjectPath } from "../../lib/project-path";
import { usePreviewTicketStatus } from "../../stores/preview-ticket-store";

interface ImageCardRendererProps {
  card: ImageCard;
}

function formatImageCardError(card: ImageCard, t: ReturnType<typeof useI18n>["t"]): string {
  const params = card.errorParams ?? {};
  const code =
    card.errorCode
    ?? (card.errorMessage === "not-configured"
      ? "not_configured"
      : card.errorMessage === "model-not-found"
        ? "model_not_found"
        : undefined);
  switch (code) {
    case "not_configured":
      return t("chat.imageError.notConfigured");
    case "model_not_found":
      return params.model !== undefined
        ? t("chat.imageError.modelNotFound", { model: String(params.model) })
        : t("chat.imageGenerateFailed");
    case "image_input_unsupported":
      return t("chat.imageError.imageInputUnsupported", { model: String(params.model ?? "") });
    case "reference_too_many":
      return t("chat.imageError.referenceTooMany", {
        max: String(params.max ?? ""),
        count: String(params.count ?? ""),
      });
    case "reference_empty_path":
      return t("chat.imageError.referenceEmptyPath");
    case "reference_access_denied":
      return t("chat.imageError.referenceAccessDenied", { path: String(params.path ?? "") });
    case "reference_not_found":
      return t("chat.imageError.referenceNotFound", { path: String(params.path ?? "") });
    case "reference_empty":
      return t("chat.imageError.referenceEmpty", { path: String(params.path ?? "") });
    case "reference_too_large":
      return t("chat.imageError.referenceTooLarge", {
        path: String(params.path ?? ""),
        size: String(params.size ?? ""),
        limit: String(params.limit ?? ""),
      });
    case "reference_total_too_large":
      return t("chat.imageError.referenceTotalTooLarge", { limit: String(params.limit ?? "") });
    case "reference_read_failed":
      return t("chat.imageError.referenceReadFailed", { path: String(params.path ?? "") });
    case "reference_unsupported_mime":
      return t("chat.imageError.referenceUnsupportedMime", { path: String(params.path ?? "") });
    case "aborted":
      return t("chat.imageError.aborted");
    case "no_image_returned":
      return t("chat.imageError.noImageReturned");
    case "provider_error":
      return card.errorMessage
        ? t("chat.imageError.providerError", { message: card.errorMessage })
        : t("chat.imageGenerateFailed");
    case "unknown":
      return t("chat.imageGenerateFailed");
    default:
      return card.errorMessage ?? t("chat.imageGenerateFailed");
  }
}

export function ImageCardRenderer({ card }: ImageCardRendererProps) {
  const { t } = useI18n();
  const { projectRoot, projectId } = useProjectCtx();
  const rpc = useProjectRpc(projectId);
  const resources = useResourceClient(projectId);
  const bridge = useHostBridge();
  const { readyEpoch } = usePreviewTicketStatus(projectId);
  void readyEpoch;
  const imagePreviewUrl = card.path && resources ? resources.getPreviewUrl(card.path) : "";

  async function handleExport() {
    if (!card.path) return;

    const ext = card.path.split(".").pop() ?? "png";
    const suggestedName = `image-${Date.now()}.${ext}`;

    if (!bridge.showSaveDialog) {
      if (!resources) return;
      const previewUrl = resources.getPreviewUrl(card.path);
      if (!previewUrl) return;
      try {
        const res = await fetch(previewUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await bridge.saveBlob?.(suggestedName, await res.blob());
      } catch (err) {
        toast.error(t("chat.imageExportFailed", { message: (err as Error).message }));
      }
      return;
    }

    if (!rpc || !projectRoot) return;

    const defaultPath = joinProjectPath(projectRoot, suggestedName);

    const filePath = await bridge.showSaveDialog({
      defaultPath,
      filters: [
        { name: ext.toUpperCase(), extensions: [ext] },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (!filePath) return;

    if (!isPathInsideProject(projectRoot, filePath)) {
      toast.error(t("chat.fileMustBeInProject"));
      return;
    }

    try {
      await rpc.call("images.export", { src: card.path, dest: filePath });
      toast.success(t("chat.imageExportSuccess"));
    } catch (err) {
      toast.error(t("chat.imageExportFailed", { message: (err as Error).message }));
    }
  }

  if (card.status === "generating") {
    return (
      <div className="my-2 flex h-48 items-center justify-center rounded-lg border border-border bg-muted">
        <div className="flex flex-col items-center gap-2 text-muted-foreground">
          <Loader2Icon className="size-6 animate-spin" />
          <span className="text-xs">{t("chat.imageGenerating")}</span>
        </div>
      </div>
    );
  }

  if (card.status === "error") {
    return (
      <div className="my-2 flex min-h-32 items-center justify-center rounded-lg border border-destructive/50 bg-destructive/5 p-4 text-center">
        <div className="flex min-w-0 flex-col items-center gap-2 text-destructive">
          <AlertCircleIcon className="size-5" />
          <span className="max-w-full text-xs break-words">{formatImageCardError(card, t)}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto my-2 w-fit max-w-full overflow-hidden rounded-lg border border-border">
      <div className="group/img relative">
        <div className="absolute end-1.5 top-1.5 z-10 rounded-md bg-background/80 p-0.5 opacity-100 backdrop-blur-sm transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/img:opacity-100 [@media(hover:hover)]:group-focus-within/img:opacity-100">
          <button
            type="button"
            onClick={handleExport}
            className="shrink-0 rounded-sm p-0.5 text-muted-foreground transition-colors hover:text-foreground"
            title={t("chat.exportImage")}
            aria-label={t("chat.exportImage")}
          >
            <DownloadIcon className="size-3.5" />
          </button>
        </div>
        {imagePreviewUrl ? (
          <img
            src={imagePreviewUrl}
            alt={card.prompt}
            className="block max-w-full"
          />
        ) : undefined}
      </div>
    </div>
  );
}
