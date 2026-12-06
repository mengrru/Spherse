import { Type } from "@sinclair/typebox";
import type { TypeBoxAgentTool } from "../../../services/session/tool-types.js";
import { MAX_CORE_CHARS } from "../../../store/memory-port.js";
import type { MemoryStorePort } from "../../../store/memory-port.js";

const MemoryCoreReplaceParams = Type.Object({
  content: Type.String({ description: "The complete new core memory content" }),
});

export function createMemoryCoreReplaceTool(
  getStore: () => Promise<MemoryStorePort | undefined>,
): TypeBoxAgentTool<typeof MemoryCoreReplaceParams> {
  return {
    name: "memory_core_replace",
    label: "Replace Core Memory",
    description: `Replace the entire core memory content (the current content is visible in the system prompt). Use to prune outdated or redundant facts. Keep it concise; writes over ${MAX_CORE_CHARS} characters are rejected. Changes take effect in the next session.`,
    parameters: MemoryCoreReplaceParams,
    async execute(_toolCallId, params) {
      const store = await getStore();
      if (!store) {
        return { content: [{ type: "text" as const, text: "Error: memory store unavailable." }], details: { error: true } };
      }
      try {
        await store.saveCore(params.content);
        return {
          content: [
            {
              type: "text" as const,
              text: `Core memory replaced (${params.content.length} chars). Takes effect in the next session.`,
            },
          ],
          details: { chars: params.content.length },
        };
      } catch (err) {
        if (err instanceof Error && err.name === "ValidationError") {
          return { content: [{ type: "text" as const, text: `Error: ${err.message}` }], details: { error: true } };
        }
        throw err;
      }
    },
  };
}
