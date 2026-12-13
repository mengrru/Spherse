import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { UserMessage } from "@earendil-works/pi-ai";
import {
  sanitizeAttachmentEvent,
  stripUserAttachments,
  type Attachment,
  type UserMessageWithAttachments,
} from "./index.js";

export interface AttachmentSanitizer {
  transform(event: AgentEvent): AgentEvent;
  finalize(messages: AgentMessage[]): {
    messages: AgentMessage[];
    pair: { full: AgentMessage; stripped: AgentMessage } | null;
  };
}

export interface AttachmentSanitizerPair {
  readonly full: UserMessage;
  readonly stripped: UserMessageWithAttachments;
}

export function createAttachmentSanitizer(
  attachments: ReadonlyArray<Attachment>,
  initialPair?: AttachmentSanitizerPair,
): AttachmentSanitizer | null {
  if (attachments.length === 0) return null;

  let fullUserMsg: UserMessage | undefined = initialPair?.full;
  let strippedMsg: UserMessageWithAttachments | undefined = initialPair?.stripped;

  return {
    transform(event) {
      if (
        !fullUserMsg &&
        event.type === "message_start" &&
        (event.message as UserMessage).role === "user"
      ) {
        fullUserMsg = event.message as UserMessage;
        strippedMsg = stripUserAttachments(fullUserMsg, attachments);
      }
      if (fullUserMsg && strippedMsg) {
        return sanitizeAttachmentEvent(event, fullUserMsg, strippedMsg);
      }
      return event;
    },
    finalize(messages) {
      if (!fullUserMsg || !strippedMsg) return { messages, pair: null };
      return {
        messages: messages.map((m) => (m === fullUserMsg ? (strippedMsg as AgentMessage) : m)),
        pair: { full: fullUserMsg as AgentMessage, stripped: strippedMsg as AgentMessage },
      };
    },
  };
}
