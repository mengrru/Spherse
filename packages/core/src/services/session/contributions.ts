import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { AttachmentProcessor } from "./attachments/index.js";
import type { ContextProjector, PreviewTransform, StreamDecorator } from "./events.js";

export interface Contributions {
  readonly tools: readonly AgentTool<any>[];
  readonly attachmentProcessors: readonly AttachmentProcessor[];
  readonly streamDecorators: readonly StreamDecorator[];
  readonly contextProjectors: readonly ContextProjector[];
  readonly previewTransforms: readonly PreviewTransform[];
}
