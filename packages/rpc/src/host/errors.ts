import { RpcErrorCode } from "@spherse/contracts";
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@spherse/core/errors";

export class RpcAppError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export function toAppError(err: unknown): RpcAppError {
  if (err instanceof RpcAppError) return err;
  if (err instanceof NotFoundError) return new RpcAppError(RpcErrorCode.AppNotFound, err.message);
  if (err instanceof AccessDeniedError) return new RpcAppError(RpcErrorCode.AppAccessDenied, err.message);
  if (err instanceof ConflictError) return new RpcAppError(RpcErrorCode.AppInvalidState, err.message);
  if (err instanceof ValidationError) return new RpcAppError(RpcErrorCode.InvalidParams, err.message);
  const message = err instanceof Error ? err.message : String(err);
  const statusCode = (err as { statusCode?: unknown }).statusCode;
  if (typeof statusCode === "number") {
    if (statusCode === 404) return new RpcAppError(RpcErrorCode.AppNotFound, message);
    if (statusCode === 401 || statusCode === 403) return new RpcAppError(RpcErrorCode.AppAccessDenied, message);
    if (statusCode === 409) return new RpcAppError(RpcErrorCode.AppInvalidState, message);
    if (statusCode === 400) return new RpcAppError(RpcErrorCode.InvalidParams, message);
  }
  return new RpcAppError(RpcErrorCode.InternalError, message);
}
