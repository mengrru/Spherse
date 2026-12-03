import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ContextProjector } from "../../services/session/events.js";

const STRIP_ROLES = new Set(["system", "user", "assistant", "toolResult"]);

function isEmptyImageBlock(block: unknown): boolean {
  return (
    typeof block === "object" &&
    block !== null &&
    (block as { type?: unknown }).type === "image" &&
    !(block as { data?: unknown }).data
  );
}

export const attachmentContextProjector: ContextProjector = (messages) => {
  const projected: AgentMessage[] = [];
  for (const message of messages) {
    if (!STRIP_ROLES.has(message.role)) continue;
    if (message.role === "user") {
      const { _attachments, ...rest } = message as typeof message & {
        _attachments?: unknown;
      };
      const content = (rest as { content?: unknown }).content;
      if (Array.isArray(content)) {
        (rest as { content: unknown[] }).content = content.filter((block) => !isEmptyImageBlock(block));
      }
      projected.push(rest as AgentMessage);
      continue;
    }
    projected.push(message);
  }
  return projected;
};
