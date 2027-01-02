import { RpcCallError } from "@spherse/rpc";
import { normalizePolicySegment } from "../../lib/policy-path";
import { registerAction } from "../registry";
import { respond } from "../respond";
import type { ActionContext } from "../types";

const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

function validateFileParam(file: unknown): string | null {
  if (typeof file !== "string" || !file) return null;
  if (file.startsWith("/") || file.includes("\\") || /^[a-zA-Z]:/.test(file)) return null;
  const segments = file.split("/");
  if (segments.length === 0) return null;
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") return null;
  }
  if (normalizePolicySegment(segments[0]) === ".spherse") return null;
  if (!file.endsWith(".data.json")) return null;
  return file;
}

function validateKeyParam(key: unknown): string | null {
  if (typeof key !== "string" || !key) return null;
  return key;
}

function isReservedKey(key: string): boolean {
  return key.startsWith("$") || FORBIDDEN_PROTO_KEYS.has(key);
}

function hasForbiddenPrototypeKey(value: unknown, seen = new WeakSet<object>()): boolean {
  if (typeof value !== "object" || value === null) return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenPrototypeKey(item, seen));
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) return true;
    if (hasForbiddenPrototypeKey((value as Record<string, unknown>)[key], seen)) return true;
  }
  return false;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!isPlainObject(value)) return false;
  return Object.values(value).every((v) => typeof v === "string");
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

function validateIfVersionParam(
  value: unknown,
): { ok: true; value: string | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value === "string" && value.length >= 8) return { ok: true, value };
  return { ok: false };
}

function validateWithVersionParam(
  value: unknown,
): { ok: true; value: boolean } | { ok: false } {
  if (value === undefined) return { ok: true, value: false };
  if (typeof value === "boolean") return { ok: true, value };
  return { ok: false };
}

function respondDataError(ctx: ActionContext, err: unknown): void {
  if (err instanceof RpcCallError && isPlainObject(err.data)) {
    const code = err.data.code;
    if (code === "version_conflict") {
      respond(ctx, false, {
        error: "version_conflict",
        ...(typeof err.data.currentVersion === "string"
          ? { currentVersion: err.data.currentVersion }
          : {}),
      });
      return;
    }
    if (code === "validation_failed") {
      respond(ctx, false, {
        error: "validation_failed",
        ...(isStringRecord(err.data.fields) ? { fields: err.data.fields } : {}),
        detail: err.message,
      });
      return;
    }
    if (code === "unknown_entry" || code === "manifest_stale") {
      respond(ctx, false, {
        error: code,
        ...(isStringArray(err.data.validNames) ? { validNames: err.data.validNames } : {}),
        detail: err.message,
      });
      return;
    }
    if (code === "file_corrupted" || code === "forbidden_key") {
      respond(ctx, false, { error: code, detail: err.message });
      return;
    }
    if (code === "access_denied" || code === "bad_request") {
      respond(ctx, false, { error: code });
      return;
    }
  }
  respond(ctx, false, { error: "data_error" });
}

registerAction("data.read", async (params, ctx) => {
  const { file, key, path, offset, limit, ifVersion } = params as {
    file: unknown;
    key?: unknown;
    path?: unknown;
    offset?: unknown;
    limit?: unknown;
    ifVersion?: unknown;
  };
  const validFile = validateFileParam(file);
  const validIfVersion = validateIfVersionParam(ifVersion);
  if (!validFile || !validIfVersion.ok || !ctx.rpc) {
    respond(ctx, false, { error: "bad_request" });
    return;
  }
  if (key !== undefined && path !== undefined) {
    respond(ctx, false, { error: "bad_request" });
    return;
  }
  let validKey: string | undefined;
  if (key !== undefined) {
    const checked = validateKeyParam(key);
    if (!checked) {
      respond(ctx, false, { error: "bad_request" });
      return;
    }
    if (isReservedKey(checked)) {
      respond(ctx, false, { error: "forbidden_key" });
      return;
    }
    validKey = checked;
  }
  if (path !== undefined && (typeof path !== "string" || !path)) {
    respond(ctx, false, { error: "bad_request" });
    return;
  }
  if (offset !== undefined && (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)) {
    respond(ctx, false, { error: "bad_request" });
    return;
  }
  if (limit !== undefined && (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)) {
    respond(ctx, false, { error: "bad_request" });
    return;
  }

  try {
    const r = await ctx.rpc.call("data.read", {
      file: validFile,
      ...(validKey !== undefined ? { key: validKey } : {}),
      ...(path !== undefined ? { path } : {}),
      ...(offset !== undefined ? { offset } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(validIfVersion.value !== undefined ? { ifVersion: validIfVersion.value } : {}),
    });
    respond(ctx, true, r);
  } catch (err) {
    respondDataError(ctx, err);
  }
});

registerAction("data.get", async (params, ctx) => {
  const { file, key } = params as { file: unknown; key: unknown };
  const validFile = validateFileParam(file);
  const validKey = validateKeyParam(key);
  if (!validFile || !validKey || !ctx.rpc) {
    respond(ctx, false, { error: "bad_request" });
    return;
  }
  if (isReservedKey(validKey)) {
    respond(ctx, false, { error: "forbidden_key" });
    return;
  }

  try {
    const r = await ctx.rpc.call("data.read", { file: validFile, key: validKey });
    respond(ctx, true, r.value === undefined ? null : r.value);
  } catch (err) {
    respondDataError(ctx, err);
  }
});

registerAction("data.set", async (params, ctx) => {
  const { file, key, value, ifVersion, withVersion } = params as {
    file: unknown;
    key: unknown;
    value: unknown;
    ifVersion?: unknown;
    withVersion?: unknown;
  };
  const validFile = validateFileParam(file);
  const validKey = validateKeyParam(key);
  const validIfVersion = validateIfVersionParam(ifVersion);
  const validWithVersion = validateWithVersionParam(withVersion);
  if (!validFile || !validKey || value === undefined || !validIfVersion.ok || !validWithVersion.ok || !ctx.rpc) {
    respond(ctx, false, { error: "bad_request" });
    return;
  }
  if (isReservedKey(validKey) || hasForbiddenPrototypeKey(value)) {
    respond(ctx, false, { error: "forbidden_key" });
    return;
  }

  try {
    const r = await ctx.rpc.call("data.rawSet", {
      file: validFile,
      key: validKey,
      value,
      ...(validIfVersion.value !== undefined ? { ifVersion: validIfVersion.value } : {}),
    });
    respond(ctx, true, validWithVersion.value ? { version: r.version, value } : value);
  } catch (err) {
    respondDataError(ctx, err);
  }
});

registerAction("data.delete", async (params, ctx) => {
  const { file, key, ifVersion, withVersion } = params as {
    file: unknown;
    key: unknown;
    ifVersion?: unknown;
    withVersion?: unknown;
  };
  const validFile = validateFileParam(file);
  const validKey = validateKeyParam(key);
  const validIfVersion = validateIfVersionParam(ifVersion);
  const validWithVersion = validateWithVersionParam(withVersion);
  if (!validFile || !validKey || !validIfVersion.ok || !validWithVersion.ok || !ctx.rpc) {
    respond(ctx, false, { error: "bad_request" });
    return;
  }
  if (isReservedKey(validKey)) {
    respond(ctx, false, { error: "forbidden_key" });
    return;
  }

  try {
    const r = await ctx.rpc.call("data.rawDelete", {
      file: validFile,
      key: validKey,
      ...(validIfVersion.value !== undefined ? { ifVersion: validIfVersion.value } : {}),
    });
    respond(ctx, true, validWithVersion.value ? { version: r.version, deleted: true } : true);
  } catch (err) {
    respondDataError(ctx, err);
  }
});

registerAction("data.mutate", async (params, ctx) => {
  const { file, name, args, idempotencyKey, ifVersion, withVersion } = params as {
    file: unknown;
    name: unknown;
    args?: unknown;
    idempotencyKey?: unknown;
    ifVersion?: unknown;
    withVersion?: unknown;
  };
  const validFile = validateFileParam(file);
  const validIfVersion = validateIfVersionParam(ifVersion);
  const validWithVersion = validateWithVersionParam(withVersion);
  if (!validFile || typeof name !== "string" || !name || !validIfVersion.ok || !validWithVersion.ok || !ctx.rpc) {
    respond(ctx, false, { error: "bad_request" });
    return;
  }
  if (args !== undefined && !isPlainObject(args)) {
    respond(ctx, false, { error: "bad_request" });
    return;
  }

  try {
    const r = await ctx.rpc.call("data.mutate", {
      file: validFile,
      name,
      ...(args !== undefined ? { args } : {}),
      ...(typeof idempotencyKey === "string" && idempotencyKey ? { idempotencyKey } : {}),
      ...(validIfVersion.value !== undefined ? { ifVersion: validIfVersion.value } : {}),
    });
    respond(ctx, true, validWithVersion.value ? { version: r.version, result: r.result } : r.result);
  } catch (err) {
    respondDataError(ctx, err);
  }
});

registerAction("data.query", async (params, ctx) => {
  const { file, name, params: queryParams, limit, after } = params as {
    file: unknown;
    name: unknown;
    params?: unknown;
    limit?: unknown;
    after?: unknown;
  };
  const validFile = validateFileParam(file);
  if (!validFile || typeof name !== "string" || !name || !ctx.rpc) {
    respond(ctx, false, { error: "bad_request" });
    return;
  }
  if (queryParams !== undefined && !isPlainObject(queryParams)) {
    respond(ctx, false, { error: "bad_request" });
    return;
  }
  if (limit !== undefined && (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)) {
    respond(ctx, false, { error: "bad_request" });
    return;
  }
  if (after !== undefined && (typeof after !== "string" || !after)) {
    respond(ctx, false, { error: "bad_request" });
    return;
  }

  try {
    const r = await ctx.rpc.call("data.query", {
      file: validFile,
      name,
      ...(queryParams !== undefined ? { params: queryParams } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(after !== undefined ? { after } : {}),
    });
    respond(ctx, true, r);
  } catch (err) {
    respondDataError(ctx, err);
  }
});

registerAction("data.keys", async (params, ctx) => {
  const { file } = params as { file: unknown };
  const validFile = validateFileParam(file);
  if (!validFile || !ctx.rpc) {
    respond(ctx, false, { error: "bad_request" });
    return;
  }

  try {
    const r = await ctx.rpc.call("data.read", { file: validFile, path: "." });
    const doc = (r.value ?? {}) as Record<string, unknown>;
    respond(ctx, true, Object.keys(doc));
  } catch (err) {
    respondDataError(ctx, err);
  }
});

registerAction("data.entries", async (params, ctx) => {
  const { file } = params as { file: unknown };
  const validFile = validateFileParam(file);
  if (!validFile || !ctx.rpc) {
    respond(ctx, false, { error: "bad_request" });
    return;
  }

  try {
    const r = await ctx.rpc.call("data.read", { file: validFile, path: "." });
    respond(ctx, true, (r.value ?? {}) as Record<string, unknown>);
  } catch (err) {
    respondDataError(ctx, err);
  }
});
