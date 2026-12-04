import { Type, type Static } from "@sinclair/typebox";

export const dataReadResponse = Type.Object({
  version: Type.String(),
  unchanged: Type.Optional(Type.Boolean()),
  value: Type.Optional(Type.Unknown()),
  total: Type.Optional(Type.Integer()),
  offset: Type.Optional(Type.Integer()),
  limit: Type.Optional(Type.Integer()),
  truncated: Type.Optional(Type.Boolean()),
  note: Type.Optional(Type.String()),
});

export const dataMutateResponse = Type.Object({
  version: Type.String(),
  result: Type.Unknown(),
});

export const dataWriteResponse = Type.Object({
  version: Type.String(),
});

export const schemas = {
  dataMutateResponse,
  dataReadResponse,
  dataWriteResponse,
} as const;

export type DataReadResponseContract = Static<typeof dataReadResponse>;
export type DataMutateResponseContract = Static<typeof dataMutateResponse>;
export type DataWriteResponseContract = Static<typeof dataWriteResponse>;
