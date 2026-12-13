import { bytesToBase64 } from "../../../utils/bytes.js";
import { sniffImageMime } from "../../../utils/image-mime.js";
import { toProjectRelativePath } from "../../../utils/path-safety.js";
import { AccessDeniedError } from "../../../errors.js";
import { ATTACHMENTS_DIR, isAttachmentFileRelPath } from "../../project/attachments.js";
import type { AttachmentProcessor } from "./index.js";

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
      const buf = await fsPort.readBinaryFile(rel);
      const mimeType = sniffImageMime(buf) ?? attachment.mimeType;
      return [
        { type: "image", data: bytesToBase64(buf), mimeType },
      ];
    },
  };
}
