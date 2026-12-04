import { Type } from "@sinclair/typebox";
import type { DataStore } from "@spherse/core";
import { parseContract, schemas } from "@spherse/contracts";
import { defineProjectGroup, method } from "../registry/index.js";
import { toDataAppError } from "./shared/errors.js";

const fileRef = {
  projectId: Type.String(),
  file: Type.String({ minLength: 1 }),
};

const keyRef = {
  ...fileRef,
  key: Type.String({ minLength: 1 }),
};

const ifVersion = Type.Optional(Type.String({ minLength: 8 }));

export const dataGroup = defineProjectGroup({
  name: "rpc-data",
  inject: ["data"],
  optional: true,
  methods: {
    "data.read": method(
      Type.Object({
        ...fileRef,
        key: Type.Optional(Type.String({ minLength: 1 })),
        path: Type.Optional(Type.String({ minLength: 1 })),
        offset: Type.Optional(Type.Integer({ minimum: 0 })),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
        ifVersion,
      }),
      (ctx) => {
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
    ),
    "data.mutate": method(
      Type.Object({
        ...fileRef,
        name: Type.String({ minLength: 1 }),
        args: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
        idempotencyKey: Type.Optional(Type.String({ minLength: 1 })),
      }),
      (ctx) => {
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
              },
            );
            return parseContract(schemas.dataMutateResponse, result);
          } catch (err) {
            throw toDataAppError(err);
          }
        };
      },
    ),
    "data.rawSet": method(
      Type.Object({
        ...keyRef,
        value: Type.Unknown(),
        ifVersion,
      }),
      (ctx) => {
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
    ),
    "data.rawDelete": method(
      Type.Object({ ...keyRef, ifVersion }),
      (ctx) => {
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
    ),
  },
});
