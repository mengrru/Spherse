import { PROJECT_META_DIR } from "../../types.js";
import { ValidationError } from "../../errors.js";
import { sniffImageMime, IMAGE_MIME_TO_EXT, type SniffedImageMime } from "../../utils/image-mime.js";
import { randomBytes } from "../../utils/random.js";

export const ATTACHMENTS_DIR = `${PROJECT_META_DIR}/attachments`;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

export type AttachmentImageMime = Extract<SniffedImageMime, "image/png" | "image/jpeg" | "image/webp">;

const ALLOWED_ATTACHMENT_MIMES = new Set<string>(["image/png", "image/jpeg", "image/webp"]);

export interface SavedAttachmentResult {
  readonly type: "image";
  readonly path: string;
  readonly mimeType: AttachmentImageMime;
  readonly bytes: number;
}

export function isAttachmentFileRelPath(canonicalRel: string): boolean {
  const prefix = `${ATTACHMENTS_DIR}/`;
  return canonicalRel.startsWith(prefix) && canonicalRel.length > prefix.length;
}

function normalizeDeclaredMime(declared: string | undefined): string | undefined {
  if (!declared) return undefined;
  const normalized = declared.split(";")[0]?.trim().toLowerCase();
  if (!normalized || normalized === "application/octet-stream") return undefined;
  return normalized;
}

export function validateAttachmentBytes(
  data: Uint8Array,
  declaredMimeType?: string,
): AttachmentImageMime {
  if (data.byteLength <= 0) {
    throw new ValidationError("Missing file");
  }
  if (data.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new ValidationError("File too large");
  }
  const declared = normalizeDeclaredMime(declaredMimeType);
  if (declared && !ALLOWED_ATTACHMENT_MIMES.has(declared)) {
    throw new ValidationError("Unsupported media type");
  }
  const sniffed = sniffImageMime(data);
  if (!sniffed || !ALLOWED_ATTACHMENT_MIMES.has(sniffed)) {
    throw new ValidationError("Unsupported media type");
  }
  if (declared && declared !== sniffed) {
    throw new ValidationError("Unsupported media type");
  }
  return sniffed as AttachmentImageMime;
}

export function buildAttachmentRelPath(mimeType: AttachmentImageMime): string {
  const ext = IMAGE_MIME_TO_EXT[mimeType];
  const hex = Array.from(randomBytes(4), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${ATTACHMENTS_DIR}/${Date.now()}-${hex}.${ext}`;
}
