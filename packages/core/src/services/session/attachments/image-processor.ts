import { extname } from "../../../utils/paths.js";
import { toProjectRelativePath } from "../../../utils/path-safety.js";
import { AccessDeniedError, ValidationError } from "../../../errors.js";
import {
  ATTACHMENTS_DIR,
  MAX_ATTACHMENT_BYTES,
  isAttachmentFileRelPath,
} from "../../project/attachments.js";
import type { AttachmentProcessor } from "./index.js";

const ALLOWED_IMAGE_ATTACHMENT_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp"]);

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
      const ext = extname(rel).slice(1).toLowerCase();
      if (!ALLOWED_IMAGE_ATTACHMENT_EXTENSIONS.has(ext)) {
        throw new ValidationError(`Attachment is not a supported image: ${rel}`);
      }
      const stat = await fsPort.stat(rel);
      if (!stat || !stat.isFile) {
        throw new ValidationError(`Attachment image not found: ${rel}`);
      }
      if (stat.size <= 0 || stat.size > MAX_ATTACHMENT_BYTES) {
        throw new ValidationError(`Attachment image size is invalid: ${rel}`);
      }
      return [];
    },
  };
}
