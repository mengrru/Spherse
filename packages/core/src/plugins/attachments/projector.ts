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

function extractAttachmentPaths(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const p = (item as { path?: unknown }).path;
    if (typeof p === "string" && p.trim().length > 0 && !seen.has(p)) {
      seen.add(p);
      paths.push(p);
    }
  }
  return paths;
}

function buildAttachmentNote(paths: readonly string[]): string {
  return paths.map((p) => `[Attached image: ${p}]`).join("\n");
}

function hasTextNote(blocks: readonly unknown[], note: string): boolean {
  return blocks.some(
    (block) =>
      typeof block === "object" &&
      block !== null &&
      (block as { type?: unknown }).type === "text" &&
      (block as { text?: unknown }).text === note,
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
      const paths = extractAttachmentPaths(_attachments);
      const rawContent = (rest as { content?: unknown }).content;
      if (Array.isArray(rawContent)) {
        const filtered = rawContent.filter((block) => !isEmptyImageBlock(block));
        if (paths.length > 0) {
          const note = buildAttachmentNote(paths);
          const nextContent = hasTextNote(filtered, note)
            ? filtered
            : [...filtered, { type: "text", text: note }];
          projected.push({ ...rest, content: nextContent } as AgentMessage);
        } else {
          projected.push({ ...rest, content: filtered } as AgentMessage);
        }
        continue;
      }
      if (typeof rawContent === "string" && paths.length > 0) {
        const note = buildAttachmentNote(paths);
        const nextContent = rawContent.includes(note)
          ? rawContent
          : [
              { type: "text", text: rawContent },
              { type: "text", text: note },
            ];
        projected.push({ ...rest, content: nextContent } as AgentMessage);
        continue;
      }
      projected.push(rest as AgentMessage);
      continue;
    }
    projected.push(message);
  }
  return projected;
};
