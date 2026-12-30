const COMPRESSIBLE_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
]);

const COMPRESSIBLE_IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif"]);

export function isCompressibleImageFile(file: File): boolean {
  const mime = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime) {
    return COMPRESSIBLE_IMAGE_MIMES.has(mime);
  }
  const dot = file.name.lastIndexOf(".");
  if (dot <= 0 || dot === file.name.length - 1) return false;
  return COMPRESSIBLE_IMAGE_EXTS.has(file.name.slice(dot + 1).toLowerCase());
}

export function formatAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

type EntryLike = { isDirectory?: boolean };
type DataTransferItemWithEntry = DataTransferItem & {
  webkitGetAsEntry?: () => EntryLike | null;
};

export function extractDroppedFiles(dataTransfer: DataTransfer): File[] {
  const items = dataTransfer.items;
  if (items && items.length > 0) {
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i] as DataTransferItemWithEntry;
      if (item.kind !== "file") continue;
      const entry = typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null;
      if (entry?.isDirectory) continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    return files;
  }
  return Array.from(dataTransfer.files ?? []);
}

export function extractPastedFiles(clipboardData: DataTransfer): {
  readonly files: File[];
  readonly shouldPreventDefault: boolean;
} {
  const files: File[] = [];
  const items = clipboardData.items;
  if (items && items.length > 0) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  } else if (clipboardData.files && clipboardData.files.length > 0) {
    files.push(...Array.from(clipboardData.files));
  }

  if (files.length === 0) {
    return { files: [], shouldPreventDefault: false };
  }

  const hasPlainText = clipboardData.getData("text/plain").length > 0;
  const hasHtml = clipboardData.getData("text/html").length > 0;
  const allImages = files.every((file) => isCompressibleImageFile(file));

  if (hasPlainText && hasHtml && allImages) {
    return { files: [], shouldPreventDefault: false };
  }

  return { files, shouldPreventDefault: !hasPlainText || !allImages };
}
