import { Type, type Static } from "@sinclair/typebox";
import { parseContract } from "./common.js";

const cloudAuthProvider = Type.Union([Type.Literal("github")]);

const cloudAuthUser = Type.Object({
  id: Type.String({ minLength: 1 }),
  email: Type.Union([Type.String(), Type.Null()]),
  displayName: Type.Union([Type.String(), Type.Null()]),
  avatarUrl: Type.Union([Type.String(), Type.Null()]),
  provider: Type.String({ minLength: 1 }),
});

const cloudAuthMeResponse = Type.Union([
  Type.Object({
    authenticated: Type.Literal(false),
  }),
  Type.Object({
    authenticated: Type.Literal(true),
    user: cloudAuthUser,
  }),
]);

const cloudAuthErrorResponse = Type.Object({
  error: Type.Object({
    code: Type.String({ minLength: 1 }),
    message: Type.String(),
  }),
});

export const schemas = {
  cloudAuthProvider,
  cloudAuthUser,
  cloudAuthMeResponse,
  cloudAuthErrorResponse,
} as const;

export type CloudAuthProvider = Static<typeof cloudAuthProvider>;
export type CloudAuthUser = Static<typeof cloudAuthUser>;
export type CloudAuthMeResponse = Static<typeof cloudAuthMeResponse>;
export type CloudAuthErrorResponse = Static<typeof cloudAuthErrorResponse>;

export function parseCloudAuthMeResponse(payload: unknown): CloudAuthMeResponse {
  return parseContract(cloudAuthMeResponse, payload);
}
