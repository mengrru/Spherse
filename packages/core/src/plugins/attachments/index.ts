import type { Component, Context } from "../../cordis.js";
import { createImageAttachmentProcessor } from "../../services/session/attachments/image-processor.js";
import { attachmentContextProjector } from "./projector.js";

export const attachmentsPlugin = {
  name: "attachments",
  inject: [],
  apply(ctx: Context) {
    ctx.on("agent/attachment-processors", (_scope, list) => {
      list.push(createImageAttachmentProcessor());
    });
    ctx.on("agent/context-projectors", (_scope, list) => {
      list.push({ value: attachmentContextProjector });
    });
  },
} satisfies Component;
