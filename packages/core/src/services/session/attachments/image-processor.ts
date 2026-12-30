import { bytesToBase64 } from "../../../utils/bytes.js";
import { sniffImageMime } from "../../../utils/image-mime.js";
import { toProjectRelativePath } from "../../../utils/path-safety.js";
import { AccessDeniedError, ValidationError } from "../../../errors.js";
import {
  ALLOWED_ATTACHMENT_IMAGE_MIMES,
  ATTACHMENTS_DIR,
  MAX_ATTACHMENT_BYTES,
  isAttachmentFileRelPath,
} from "../../project/attachments.js";
import type { AttachmentProcessor } from "./index.js";

export { createFileAttachmentProcessor } from "./file-processor.js";

export function createImageAttachmentProcessor(): AttachmentProcessor {
  return {
    type: "image",
    async preprocess({ projectRoot, fsPort, attachment }) {
      const rel = toProjectRelativePath(projectRoot, attachment.path);
      if (!isAttachmentFileRelPath(rel)) {
        throw new AccessDeniedError(
          `Attachment path must be inside ${ATTACHMENTS_DIR}/: ${attachment.path}`,
        );
      }
      const stat = await fsPort.stat(rel);
      if (!stat || !stat.isFile) {
        throw new ValidationError(`Attachment image not found: ${rel}`);
      }
      if (stat.size <= 0 || stat.size > MAX_ATTACHMENT_BYTES) {
        throw new ValidationError(`Attachment image size is invalid: ${rel}`);
      }
      const buf = await fsPort.readBinaryFile(rel);
      if (buf.byteLength <= 0 || buf.byteLength > MAX_ATTACHMENT_BYTES) {
        throw new ValidationError(`Attachment image size is invalid: ${rel}`);
      }
      const sniffed = sniffImageMime(buf);
      if (!sniffed || !ALLOWED_ATTACHMENT_IMAGE_MIMES.has(sniffed)) {
        throw new ValidationError(`Attachment is not a supported image: ${rel}`);
      }
      return [
        { type: "image", data: bytesToBase64(buf), mimeType: sniffed },
      ];
    },
  };
}
