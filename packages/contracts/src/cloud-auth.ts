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
    type: Type.Optional(Type.String()),
    message: Type.String(),
  }),
});

const cloudLlmTokenResponse = Type.Object({
  token: Type.String({ minLength: 1 }),
  expiresAt: Type.String({ minLength: 1 }),
});

const cloudCreditsBalanceResponse = Type.Object({
  balanceMicro: Type.Integer({ minimum: 0 }),
  reservedMicro: Type.Integer({ minimum: 0 }),
  initialGrantMicro: Type.Integer({ minimum: 0 }),
  scale: Type.Integer({ minimum: 1 }),
  currency: Type.Literal("credits"),
});

export const schemas = {
  cloudAuthProvider,
  cloudAuthUser,
  cloudAuthMeResponse,
  cloudAuthErrorResponse,
  cloudLlmTokenResponse,
  cloudCreditsBalanceResponse,
} as const;

export type CloudAuthProvider = Static<typeof cloudAuthProvider>;
export type CloudAuthUser = Static<typeof cloudAuthUser>;
export type CloudAuthMeResponse = Static<typeof cloudAuthMeResponse>;
export type CloudAuthErrorResponse = Static<typeof cloudAuthErrorResponse>;
export type CloudLlmTokenResponse = Static<typeof cloudLlmTokenResponse>;
export type CloudCreditsBalanceResponse = Static<typeof cloudCreditsBalanceResponse>;

export function parseCloudAuthMeResponse(payload: unknown): CloudAuthMeResponse {
  return parseContract(cloudAuthMeResponse, payload);
}

export function parseCloudLlmTokenResponse(payload: unknown): CloudLlmTokenResponse {
  return parseContract(cloudLlmTokenResponse, payload);
}

export function parseCloudCreditsBalanceResponse(payload: unknown): CloudCreditsBalanceResponse {
  return parseContract(cloudCreditsBalanceResponse, payload);
}
