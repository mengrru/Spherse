import { RpcErrorCode } from "@spherse/contracts";
import {
  AccessDeniedError,
  DataFileCorruptedError,
  DataValidationError,
  ForbiddenKeyError,
  ManifestStaleError,
  UnknownEntryError,
  ValidationError,
  VersionConflictError,
} from "@spherse/core";
import { RpcAppError } from "../../host/index.js";

export function invalidParams(message: string): RpcAppError {
  return new RpcAppError(RpcErrorCode.InvalidParams, message);
}

export async function mapMemoryError<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ValidationError) throw new RpcAppError(RpcErrorCode.InvalidParams, err.message);
    throw err;
  }
}

export function toDataAppError(err: unknown): RpcAppError {
  if (err instanceof VersionConflictError) {
    return new RpcAppError(RpcErrorCode.AppInvalidState, "version conflict", {
      code: "version_conflict",
      currentVersion: err.currentVersion,
    });
  }
  if (err instanceof UnknownEntryError) {
    return new RpcAppError(RpcErrorCode.AppNotFound, err.message, {
      code: "unknown_entry",
      validNames: err.validNames,
    });
  }
  if (err instanceof ManifestStaleError) {
    return new RpcAppError(RpcErrorCode.AppInvalidState, err.message, {
      code: "manifest_stale",
      validNames: err.validNames,
    });
  }
  if (err instanceof DataValidationError) {
    return new RpcAppError(RpcErrorCode.InvalidParams, err.message, {
      code: "validation_failed",
      fields: err.fields,
    });
  }
  if (err instanceof DataFileCorruptedError) {
    return new RpcAppError(RpcErrorCode.AppInvalidState, err.message, { code: "file_corrupted" });
  }
  if (err instanceof ForbiddenKeyError) {
    return new RpcAppError(RpcErrorCode.AppAccessDenied, err.message, { code: "forbidden_key" });
  }
  if (err instanceof AccessDeniedError) {
    return new RpcAppError(RpcErrorCode.AppAccessDenied, err.message, { code: "access_denied" });
  }
  const message = err instanceof Error ? err.message : String(err);
  return new RpcAppError(RpcErrorCode.InvalidParams, message, { code: "bad_request" });
}
