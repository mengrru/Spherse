import {
  isPreviewHtmlExtension,
  PREVIEW_CONTENT_TYPES,
  resolvePreviewExtension,
} from "@spherse/sdk/preview";

export interface FileKind {
  isMarkdown: boolean;
  isHtml: boolean;
  isImage: boolean;
  isVideo: boolean;
}

export function classifyFileKind(filePath: string): FileKind {
  const normalized = filePath.replace(/\\/g, "/");
  const fileName = normalized.split("/").pop() ?? "";
  const dotIdx = fileName.lastIndexOf(".");
  const ext = dotIdx > 0 ? fileName.slice(dotIdx + 1).toLowerCase() : "";
  const previewExt = resolvePreviewExtension(normalized);
  const previewMime = previewExt ? PREVIEW_CONTENT_TYPES[previewExt] : null;
  return {
    isMarkdown: ext === "md" || ext === "markdown" || normalized.endsWith(".agents.md"),
    isHtml: previewExt !== null && isPreviewHtmlExtension(previewExt),
    isImage: previewMime !== null && previewMime.startsWith("image/"),
    isVideo: previewMime !== null && previewMime.startsWith("video/"),
  };
}
