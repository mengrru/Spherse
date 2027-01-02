import type { DataStore } from "@spherse/core";
import { parseContract, schemas } from "@spherse/contracts";
import { defineProjectGroup } from "../registry/index.js";
import { toDataAppError } from "./shared/errors.js";

export const dataGroup = defineProjectGroup({
  name: "rpc-data",
  inject: ["data"],
  optional: true,
  methods: {
    "data.read": (ctx) => {
      const store: DataStore = ctx.data;
      return async (params) => {
        try {
          const result = await store.read(params.file, {
            ...(params.key !== undefined ? { key: params.key } : {}),
            ...(params.path !== undefined ? { path: params.path } : {}),
            ...(params.offset !== undefined ? { offset: params.offset } : {}),
            ...(params.limit !== undefined ? { limit: params.limit } : {}),
            ...(params.ifVersion !== undefined ? { ifVersion: params.ifVersion } : {}),
          });
          return parseContract(schemas.dataReadResponse, result);
        } catch (err) {
          throw toDataAppError(err);
        }
      };
    },
    "data.query": (ctx) => {
      const store: DataStore = ctx.data;
      return async (params) => {
        try {
          const page =
            params.limit !== undefined || params.after !== undefined
              ? {
                  ...(params.limit !== undefined ? { limit: params.limit } : {}),
                  ...(params.after !== undefined ? { after: params.after } : {}),
                }
              : undefined;
          const result = await store.query(params.file, params.name, params.params ?? {}, page);
          return parseContract(schemas.dataQueryResponse, result);
        } catch (err) {
          throw toDataAppError(err);
        }
      };
    },
    "data.mutate": (ctx) => {
      const store: DataStore = ctx.data;
      return async (params) => {
        try {
          const result = await store.mutate(
            params.file,
            params.name,
            params.args ?? {},
            {
              origin: "sdk",
              ...(params.idempotencyKey !== undefined ? { idempotencyKey: params.idempotencyKey } : {}),
              ...(params.ifVersion !== undefined ? { ifVersion: params.ifVersion } : {}),
            },
          );
          return parseContract(schemas.dataMutateResponse, result);
        } catch (err) {
          throw toDataAppError(err);
        }
      };
    },
    "data.rawSet": (ctx) => {
      const store: DataStore = ctx.data;
      return async (params) => {
        try {
          const result = await store.rawSet(params.file, params.key, params.value, {
            ...(params.ifVersion !== undefined ? { ifVersion: params.ifVersion } : {}),
          });
          return parseContract(schemas.dataWriteResponse, result);
        } catch (err) {
          throw toDataAppError(err);
        }
      };
    },
    "data.rawDelete": (ctx) => {
      const store: DataStore = ctx.data;
      return async (params) => {
        try {
          const result = await store.rawDelete(params.file, params.key, {
            ...(params.ifVersion !== undefined ? { ifVersion: params.ifVersion } : {}),
          });
          return parseContract(schemas.dataWriteResponse, result);
        } catch (err) {
          throw toDataAppError(err);
        }
      };
    },
  },
});
