import { bytesToBase64 } from "../../../utils/bytes.js";
import { join, relative, resolve } from "../../../utils/paths.js";
import { isPathInside, resolveProjectPath } from "../../../utils/path-safety.js";
import { AccessDeniedError } from "../../../errors.js";
import { PROJECT_META_DIR } from "../../../types.js";
import type { AttachmentProcessor } from "./index.js";

const ATTACHMENTS_DIR = join(PROJECT_META_DIR, "attachments");

export function createImageAttachmentProcessor(): AttachmentProcessor {
  return {
    type: "image",
    async preprocess({ projectRoot, fsPort, attachment }) {
      const root = resolve(projectRoot);
      const attachmentsRoot = resolve(root, ATTACHMENTS_DIR);
      const resolved = resolveProjectPath(projectRoot, attachment.path);
      if (!isPathInside(attachmentsRoot, resolved)) {
        throw new AccessDeniedError(
          `Attachment path must be inside ${ATTACHMENTS_DIR}/: ${attachment.path}`,
        );
      }
      const buf = await fsPort.readBinaryFile(relative(root, resolved));
      return [
        { type: "image", data: bytesToBase64(buf), mimeType: attachment.mimeType },
      ];
    },
  };
}
