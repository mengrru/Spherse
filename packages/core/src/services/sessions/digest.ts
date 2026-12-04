import type { Message } from "@earendil-works/pi-ai";

export function wrapDigestContent(plainText: string, covers?: string): string {
  const coversAttr = covers ? ` covers="${covers}"` : "";
  const lines: string[] = [];
  lines.push(`<compaction-digest${coversAttr}>`);
  lines.push("Earlier conversation (summarized to save context):");
  lines.push("");
  lines.push(plainText);
  lines.push("</compaction-digest>");
  return lines.join("\n");
}

export function isDigestMessage(msg: Message): boolean {
  if (msg.role !== "user") return false;
  if (typeof msg.content === "string") {
    return msg.content.includes("<compaction-digest");
  }
  if (Array.isArray(msg.content)) {
    return msg.content.some(
      (block) =>
        block.type === "text" &&
        typeof block.text === "string" &&
        block.text.includes("<compaction-digest"),
    );
  }
  return false;
}
