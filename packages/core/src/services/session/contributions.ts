import type { AttachmentProcessor } from "./attachments/index.js";
import type { ContextProjector, PreviewTransform, StreamDecorator } from "./events.js";
import type { AnyAgentTool } from "./tool-types.js";

export interface Contributions {
  readonly tools: readonly AnyAgentTool[];
  readonly attachmentProcessors: readonly AttachmentProcessor[];
  readonly streamDecorators: readonly StreamDecorator[];
  readonly contextProjectors: readonly ContextProjector[];
  readonly previewTransforms: readonly PreviewTransform[];
}
