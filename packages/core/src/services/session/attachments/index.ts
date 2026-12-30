import type { UserMessage } from "@earendil-works/pi-ai";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { FsPort } from "../../../store/fs-port.js";

export interface Attachment {
  type: string;
  path: string;
  mimeType: string;
  name?: string;
  size?: number;
  width?: number;
  height?: number;
  meta?: Record<string, unknown>;
}

export type PreparedContentBlock =
  | { type: "image"; data: string; mimeType: string }
  | { type: "text"; text: string };

export interface AttachmentProcessor {
  readonly type: string;
  preprocess(ctx: {
    projectRoot: string;
    fsPort: FsPort;
    attachment: Attachment;
  }): Promise<PreparedContentBlock[]>;
}

export type UserMessageWithAttachments = UserMessage & { _attachments?: ReadonlyArray<Attachment> };

export async function prepareAttachmentUserMessage(
  text: string,
  attachments: ReadonlyArray<Attachment>,
  projectRoot: string,
  fsPort: FsPort,
  processors: ReadonlyArray<AttachmentProcessor>,
): Promise<UserMessageWithAttachments> {
  const byType = new Map(processors.map((p) => [p.type, p]));
  const blocks: PreparedContentBlock[] = [];
  for (const att of attachments) {
    const proc = byType.get(att.type);
    if (!proc) throw new Error(`Unsupported attachment type: ${att.type}`);
    blocks.push(...(await proc.preprocess({ projectRoot, fsPort, attachment: att })));
  }
  const content: Array<
    { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
  > = [];
  if (text.trim().length > 0 || attachments.length === 0) {
    content.push({ type: "text", text });
  }
  for (const b of blocks) {
    content.push(
      b.type === "image"
        ? { type: "image" as const, data: b.data, mimeType: b.mimeType }
        : { type: "text" as const, text: b.text },
    );
  }
  return {
    role: "user",
    content,
    ...(attachments.length > 0 ? { _attachments: attachments } : {}),
    timestamp: Date.now(),
  };
}

export async function hydrateUserMessageAttachments(
  stripped: UserMessageWithAttachments,
  projectRoot: string,
  fsPort: FsPort,
  processors: ReadonlyArray<AttachmentProcessor>,
  onSkip?: (attachment: Attachment, err: unknown) => void,
): Promise<UserMessageWithAttachments | null> {
  const attachments = stripped._attachments;
  if (!Array.isArray(attachments) || attachments.length === 0) return null;
  const byType = new Map(processors.map((p) => [p.type, p]));
  const blocks: PreparedContentBlock[] = [];
  for (const att of attachments) {
    const proc = byType.get(att.type);
    if (!proc) {
      onSkip?.(att, new Error(`Unsupported attachment type: ${att.type}`));
      continue;
    }
    try {
      blocks.push(...(await proc.preprocess({ projectRoot, fsPort, attachment: att })));
    } catch (err) {
      onSkip?.(att, err);
    }
  }
  if (blocks.length === 0) return null;
  const baseContent =
    typeof stripped.content === "string"
      ? stripped.content.trim().length > 0
        ? [{ type: "text" as const, text: stripped.content }]
        : []
      : stripped.content
          .filter((block) => !(block.type === "text" && block.text.trim().length === 0))
          .map((block) => ({ ...block }));
  return {
    ...stripped,
    content: [
      ...baseContent,
      ...blocks.map((b) =>
        b.type === "image"
          ? { type: "image" as const, data: b.data, mimeType: b.mimeType }
          : { type: "text" as const, text: b.text },
      ),
    ],
  };
}

export function stripUserAttachments(
  userMessage: UserMessage,
  attachments: ReadonlyArray<Attachment>,
): UserMessageWithAttachments {
  const originalTextBlocks =
    typeof userMessage.content === "string"
      ? userMessage.content.trim().length > 0
        ? [{ type: "text" as const, text: userMessage.content }]
        : []
      : userMessage.content.filter((c) => c.type === "text" && c.text.trim().length > 0);
  return {
    ...userMessage,
    content: originalTextBlocks,
    _attachments: attachments,
  };
}

export function sanitizeAttachmentEvent(
  event: AgentEvent,
  fullUserMsg: UserMessage,
  stripped: UserMessageWithAttachments,
): AgentEvent {
  switch (event.type) {
    case "message_start":
    case "message_end":
    case "turn_end":
    case "message_update":
      return event.message === fullUserMsg ? { ...event, message: stripped } : event;
    case "agent_end":
      return {
        ...event,
        messages: event.messages.map((m) => (m === fullUserMsg ? stripped : m)),
      };
    default:
      return event;
  }
}
