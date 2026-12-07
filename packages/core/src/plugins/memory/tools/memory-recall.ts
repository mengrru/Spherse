import { Type } from "@sinclair/typebox";
import type { TypeBoxAgentTool } from "../../../services/session/tool-types.js";
import { RECALL_LIMIT } from "../../../store/memory-port.js";
import type { MemoryStorePort, MemoryEntry } from "../../../store/memory-port.js";

const MemoryRecallParams = Type.Object({
  query: Type.String({ minLength: 1, description: "Keywords to search for (substring match)" }),
});

function formatEntry(entry: MemoryEntry): string {
  const tags = entry.tags && entry.tags.length > 0 ? ` [${entry.tags.join(", ")}]` : "";
  return `- (${entry.id})${tags} ${entry.content}`;
}

export function createMemoryRecallTool(
  getStore: () => Promise<MemoryStorePort | undefined>,
): TypeBoxAgentTool<typeof MemoryRecallParams> {
  return {
    name: "memory_recall",
    label: "Recall Memory",
    description:
      "Search this agent's long-term memory by keywords (substring match, Chinese supported). Use before answering questions about the user's past statements, preferences, or prior work, and when resuming a topic from an earlier session.",
    parameters: MemoryRecallParams,
    async execute(_toolCallId, params) {
      const store = await getStore();
      if (!store) {
        return { content: [{ type: "text" as const, text: "Error: memory store unavailable." }], details: { error: true } };
      }
      const entries = await store.search(params.query, RECALL_LIMIT);
      const total = await store.count();
      if (entries.length === 0) {
        return {
          content: [
            { type: "text" as const, text: `No memories matching "${params.query}". Total entries: ${total}.` },
          ],
          details: { ids: [] },
        };
      }
      const lines = entries.map(formatEntry);
      return {
        content: [
          {
            type: "text" as const,
            text: `${entries.length} of ${total} entries matching "${params.query}":\n${lines.join("\n")}`,
          },
        ],
        details: { ids: entries.map((e) => e.id) },
      };
    },
  };
}
