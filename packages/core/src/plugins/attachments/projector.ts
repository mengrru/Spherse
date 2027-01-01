import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ContextProjector } from "../../services/session/events.js";

const STRIP_ROLES = new Set(["system", "user", "assistant", "toolResult"]);
const MAX_NOTE_NAME_CHARS = 200;

interface NormalizedAttachmentEntry {
  readonly type: "image" | "file";
  readonly path: string;
  readonly name?: string;
  readonly size?: number;
  readonly width?: number;
  readonly height?: number;
}

function isEmptyImageBlock(block: unknown): boolean {
  return (
    typeof block === "object" &&
    block !== null &&
    (block as { type?: unknown }).type === "image" &&
    !(block as { data?: unknown }).data
  );
}

function isEmptyTextBlock(block: unknown): boolean {
  return (
    typeof block === "object" &&
    block !== null &&
    (block as { type?: unknown }).type === "text" &&
    typeof (block as { text?: unknown }).text === "string" &&
    ((block as { text: string }).text).trim().length === 0
  );
}

function sanitizeNoteName(raw: string): string {
  let out = "";
  for (const ch of raw) {
    const code = ch.codePointAt(0)!;
    if (code < 0x20 || code === 0x7f) continue;
    if ((code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) continue;
    if (ch === "[" || ch === "]") continue;
    out += ch;
  }
  const collapsed = out.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  const codepoints = Array.from(collapsed);
  return codepoints.length <= MAX_NOTE_NAME_CHARS
    ? collapsed
    : codepoints.slice(0, MAX_NOTE_NAME_CHARS).join("");
}

function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function extractAttachments(raw: unknown): NormalizedAttachmentEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const entries: NormalizedAttachmentEntry[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as {
      type?: unknown;
      path?: unknown;
      name?: unknown;
      size?: unknown;
      width?: unknown;
      height?: unknown;
    };
    if (typeof rec.path !== "string") continue;
    const safePath = sanitizeNoteName(rec.path);
    if (!safePath || seen.has(safePath)) continue;
    seen.add(safePath);
    const type: "image" | "file" = rec.type === "file" ? "file" : "image";
    const name = typeof rec.name === "string" ? sanitizeNoteName(rec.name) || undefined : undefined;
    const size =
      typeof rec.size === "number" && Number.isFinite(rec.size) && rec.size > 0
        ? Math.floor(rec.size)
        : undefined;
    const width =
      typeof rec.width === "number" && Number.isFinite(rec.width) && rec.width > 0
        ? Math.floor(rec.width)
        : undefined;
    const height =
      typeof rec.height === "number" && Number.isFinite(rec.height) && rec.height > 0
        ? Math.floor(rec.height)
        : undefined;
    entries.push({
      type,
      path: safePath,
      ...(name ? { name } : {}),
      ...(size ? { size } : {}),
      ...(width && height ? { width, height } : {}),
    });
  }
  return entries;
}

function buildAttachmentNote(entries: readonly NormalizedAttachmentEntry[]): string {
  return entries
    .map((entry) => {
      if (entry.type === "file") {
        const metaParts: string[] = [];
        if (entry.name) metaParts.push(entry.name);
        if (entry.size !== undefined) metaParts.push(formatAttachmentSize(entry.size));
        const suffix = metaParts.length > 0 ? ` (${metaParts.join(", ")})` : "";
        return `[Attached file: ${entry.path}${suffix}]`;
      }
      const metaParts: string[] = [];
      if (entry.width !== undefined && entry.height !== undefined) {
        metaParts.push(`${entry.width}x${entry.height}`);
      }
      if (entry.size !== undefined) metaParts.push(formatAttachmentSize(entry.size));
      const suffix = metaParts.length > 0 ? ` (${metaParts.join(", ")})` : "";
      return `[Attached image: ${entry.path}${suffix}]`;
    })
    .join("\n");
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
      const entries = extractAttachments(_attachments);
      const rawContent = (rest as { content?: unknown }).content;
      if (Array.isArray(rawContent)) {
        const filtered = rawContent.filter(
          (block) => !isEmptyImageBlock(block) && !(entries.length > 0 && isEmptyTextBlock(block)),
        );
        if (entries.length > 0) {
          const note = buildAttachmentNote(entries);
          const nextContent = hasTextNote(filtered, note)
            ? filtered
            : [...filtered, { type: "text", text: note }];
          projected.push({ ...rest, content: nextContent } as AgentMessage);
        } else {
          projected.push({ ...rest, content: filtered } as AgentMessage);
        }
        continue;
      }
      if (typeof rawContent === "string" && entries.length > 0) {
        const note = buildAttachmentNote(entries);
        if (rawContent.trim().length === 0) {
          projected.push({ ...rest, content: [{ type: "text", text: note }] } as AgentMessage);
        } else {
          const nextContent = rawContent.includes(note)
            ? rawContent
            : [
                { type: "text", text: rawContent },
                { type: "text", text: note },
              ];
          projected.push({ ...rest, content: nextContent } as AgentMessage);
        }
        continue;
      }
      projected.push(_attachments === undefined ? message : (rest as AgentMessage));
      continue;
    }
    if (message.role === "toolResult") {
      const rawContent = (message as { content?: unknown }).content;
      if (Array.isArray(rawContent) && rawContent.some(isEmptyImageBlock)) {
        projected.push({
          ...message,
          content: rawContent.filter((block) => !isEmptyImageBlock(block)),
        } as AgentMessage);
        continue;
      }
    }
    projected.push(message);
  }
  return projected;
};
