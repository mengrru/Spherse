import { parseContract, schemas } from "@spherse/contracts";
import { defineProjectGroup } from "../registry/index.js";
import { mapMemoryError } from "./shared/errors.js";

export const memoryGroup = defineProjectGroup({
  name: "rpc-memory",
  inject: ["memory"],
  optional: true,
  methods: {
    "agents.getMemoryConfig": (ctx) => {
      const memory = ctx.memory;
      return async (params) =>
        parseContract(schemas.agentMemoryResponse, await mapMemoryError(() => memory.get(params.id)));
    },
    "agents.updateMemoryConfig": (ctx) => {
      const memory = ctx.memory;
      return async (params) => {
        const input: { enabled?: boolean; core?: string } = {};
        if (params.enabled !== undefined) input.enabled = params.enabled;
        if (params.core !== undefined) input.core = params.core;
        const view = await mapMemoryError(() => memory.update(params.id, input));
        return parseContract(schemas.agentMemoryResponse, view);
      };
    },
    "agents.listMemoryEntries": (ctx) => {
      const memory = ctx.memory;
      return async (params) => {
        const entries = await mapMemoryError(() => memory.listEntries(params.id, params.q));
        return parseContract(schemas.agentMemoryEntriesResponse, { entries });
      };
    },
    "agents.updateMemoryEntry": (ctx) => {
      const memory = ctx.memory;
      return async (params) => {
        const patch: { content?: string; tags?: string[] } = {};
        if (params.content !== undefined) patch.content = params.content;
        if (params.tags !== undefined) patch.tags = params.tags;
        const entry = await mapMemoryError(() => memory.updateEntry(params.id, params.entryId, patch));
        return parseContract(schemas.agentMemoryEntry, entry);
      };
    },
    "agents.deleteMemoryEntry": (ctx) => {
      const memory = ctx.memory;
      return async (params) => {
        await mapMemoryError(() => memory.deleteEntry(params.id, params.entryId));
        return parseContract(schemas.okResponse, { ok: true });
      };
    },
  },
});
