import { Type, type Static } from "@sinclair/typebox";

const projectListEntry = Type.Object({
  id: Type.String(),
  name: Type.String(),
  lastOpened: Type.Optional(Type.String()),
});

const projectInfoResponse = Type.Object({
  id: Type.String(),
  name: Type.String(),
  rootPath: Type.String(),
  lastOpened: Type.Optional(Type.String()),
});

const connectionInfoResponse = Type.Object({
  serverVersion: Type.String(),
  authRequired: Type.Boolean(),
  apiVersion: Type.String(),
  appVersion: Type.Union([Type.String(), Type.Null()]),
});

const projectMethodCapabilities = Type.Object({
  projectId: Type.String(),
  methods: Type.Array(Type.String()),
});

const connectionCapabilitiesResponse = Type.Object({
  app: Type.Array(Type.String()),
  projects: Type.Array(projectMethodCapabilities),
});

export const schemas = {
  projectListEntry,
  projectListResponse: Type.Array(projectListEntry),
  projectInfoResponse,
  connectionInfoResponse,
  projectMethodCapabilities,
  connectionCapabilitiesResponse,
} as const;

export type ProjectListEntry = Static<typeof projectListEntry>;
export type ProjectListResponse = Static<typeof schemas.projectListResponse>;
export type ProjectInfoResponse = Static<typeof projectInfoResponse>;
export type ConnectionInfoResponse = Static<typeof connectionInfoResponse>;
export type ProjectMethodCapabilities = Static<typeof projectMethodCapabilities>;
export type ConnectionCapabilitiesResponse = Static<typeof connectionCapabilitiesResponse>;
