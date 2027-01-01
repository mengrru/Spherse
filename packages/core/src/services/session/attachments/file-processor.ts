import { toProjectRelativePath } from "../../../utils/path-safety.js";
import { AccessDeniedError, ValidationError } from "../../../errors.js";
import { ATTACHMENTS_DIR, isAttachmentFileRelPath } from "../../project/attachments.js";
import type { AttachmentProcessor } from "./index.js";

export function createFileAttachmentProcessor(): AttachmentProcessor {
  return {
    type: "file",
    async preprocess({ projectRoot, fsPort, attachment }) {
      const rel = toProjectRelativePath(projectRoot, attachment.path);
      if (!isAttachmentFileRelPath(rel)) {
        throw new AccessDeniedError(
          `Attachment path must be inside ${ATTACHMENTS_DIR}/: ${attachment.path}`,
        );
      }
      const stat = await fsPort.stat(rel);
      if (!stat || !stat.isFile) {
        throw new ValidationError(`Attachment file not found: ${rel}`);
      }
      return [];
    },
  };
}
