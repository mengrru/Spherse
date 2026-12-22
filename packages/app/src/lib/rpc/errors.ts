import type { RpcErrorCode } from "@spherse/contracts";
import { RpcCallError } from "@spherse/rpc";

export type RpcErrorCodeValue = (typeof RpcErrorCode)[keyof typeof RpcErrorCode];

export class ResourceError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

export function isRpcError(err: unknown, ...codes: RpcErrorCodeValue[]): err is RpcCallError {
  if (!(err instanceof RpcCallError)) return false;
  if (codes.length === 0) return true;
  return codes.includes(err.code as RpcErrorCodeValue);
}

export function getRpcErrorDataCode(err: unknown): string | undefined {
  if (!(err instanceof RpcCallError)) return undefined;
  if (typeof err.data !== "object" || err.data === null) return undefined;
  const code = (err.data as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

export function getErrorCode(err: unknown): string | undefined {
  if (err instanceof ResourceError) return err.code;
  return getRpcErrorDataCode(err);
}
