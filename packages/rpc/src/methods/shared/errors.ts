import {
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
  return new RpcAppError(-32602, message);
}

export async function mapMemoryError<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ValidationError) throw new RpcAppError(-32602, err.message);
    throw err;
  }
}

export function toDataAppError(err: unknown): RpcAppError {
  if (err instanceof VersionConflictError) {
    return new RpcAppError(409, "version conflict", {
      code: "version_conflict",
      currentVersion: err.currentVersion,
    });
  }
  if (err instanceof UnknownEntryError) {
    return new RpcAppError(404, err.message, { code: "unknown_entry", validNames: err.validNames });
  }
  if (err instanceof ManifestStaleError) {
    return new RpcAppError(409, err.message, { code: "manifest_stale", validNames: err.validNames });
  }
  if (err instanceof DataValidationError) {
    return new RpcAppError(400, err.message, { code: "validation_failed", fields: err.fields });
  }
  if (err instanceof DataFileCorruptedError) {
    return new RpcAppError(422, err.message, { code: "file_corrupted" });
  }
  if (err instanceof ForbiddenKeyError) {
    return new RpcAppError(400, err.message, { code: "forbidden_key" });
  }
  const message = err instanceof Error ? err.message : String(err);
  return new RpcAppError(400, message, { code: "bad_request" });
}
