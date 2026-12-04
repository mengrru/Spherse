import { Type } from "@sinclair/typebox";
import { parseContract, schemas } from "@spherse/contracts";
import { defineProjectGroup, method } from "../registry/index.js";
import { mapMemoryError } from "./shared/errors.js";

const agentRef = {
  projectId: Type.String(),
  id: Type.String(),
};

export const memoryGroup = defineProjectGroup({
  name: "rpc-memory",
  inject: ["memory"],
  optional: true,
  methods: {
    "agents.getMemoryConfig": method(
      Type.Object({ ...agentRef }),
      (ctx) => {
        const memory = ctx.memory;
        return async (params) =>
          parseContract(schemas.agentMemoryResponse, await mapMemoryError(() => memory.get(params.id)));
      },
    ),
    "agents.updateMemoryConfig": method(
      Type.Object({
        ...agentRef,
        enabled: Type.Optional(Type.Boolean()),
        core: Type.Optional(Type.String()),
      }),
      (ctx) => {
        const memory = ctx.memory;
        return async (params) => {
          const input: { enabled?: boolean; core?: string } = {};
          if (params.enabled !== undefined) input.enabled = params.enabled;
          if (params.core !== undefined) input.core = params.core;
          const view = await mapMemoryError(() => memory.update(params.id, input));
          return parseContract(schemas.agentMemoryResponse, view);
        };
      },
    ),
    "agents.listMemoryEntries": method(
      Type.Object({
        ...agentRef,
        q: Type.Optional(Type.String()),
      }),
      (ctx) => {
        const memory = ctx.memory;
        return async (params) => {
          const entries = await mapMemoryError(() => memory.listEntries(params.id, params.q));
          return parseContract(schemas.agentMemoryEntriesResponse, { entries });
        };
      },
    ),
    "agents.updateMemoryEntry": method(
      Type.Object({
        ...agentRef,
        entryId: Type.String(),
        content: Type.Optional(Type.String()),
        tags: Type.Optional(Type.Array(Type.String())),
      }),
      (ctx) => {
        const memory = ctx.memory;
        return async (params) => {
          const patch: { content?: string; tags?: string[] } = {};
          if (params.content !== undefined) patch.content = params.content;
          if (params.tags !== undefined) patch.tags = params.tags;
          const entry = await mapMemoryError(() => memory.updateEntry(params.id, params.entryId, patch));
          return parseContract(schemas.agentMemoryEntry, entry);
        };
      },
    ),
    "agents.deleteMemoryEntry": method(
      Type.Object({ ...agentRef, entryId: Type.String() }),
      (ctx) => {
        const memory = ctx.memory;
        return async (params) => {
          await mapMemoryError(() => memory.deleteEntry(params.id, params.entryId));
          return parseContract(schemas.okResponse, { ok: true });
        };
      },
    ),
  },
});
