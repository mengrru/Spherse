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

export const dataQueryResponse = Type.Object({
  version: Type.String(),
  value: Type.Unknown(),
  total: Type.Integer(),
  count: Type.Integer(),
  pagination: Type.Union([Type.Literal("cursor"), Type.Literal("offset-drift")]),
  nextAfter: Type.Optional(Type.String()),
  truncatedItems: Type.Optional(Type.Array(Type.Integer())),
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
  dataQueryResponse,
  dataReadResponse,
  dataWriteResponse,
} as const;

export type DataReadResponseContract = Static<typeof dataReadResponse>;
export type DataQueryResponseContract = Static<typeof dataQueryResponse>;
export type DataMutateResponseContract = Static<typeof dataMutateResponse>;
export type DataWriteResponseContract = Static<typeof dataWriteResponse>;
