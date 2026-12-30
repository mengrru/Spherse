import { registerAction } from "../registry";
import { respond } from "../respond";

const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

function normalizeMetaSegment(segment: string): string {
  const colonIdx = segment.indexOf(":");
  const withoutStream = colonIdx === -1 ? segment : segment.slice(0, colonIdx);
  const stripped = withoutStream.replace(/[. ]+$/, "");
  return (stripped.length > 0 ? stripped : segment).toLowerCase();
}

function validateFileParam(file: unknown): string | null {
  if (typeof file !== "string" || !file) return null;
  if (file.startsWith("/") || file.includes("\\") || /^[a-zA-Z]:/.test(file)) return null;
  const segments = file.split("/");
  if (segments.length === 0) return null;
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") return null;
  }
  if (normalizeMetaSegment(segments[0]) === ".spherse") return null;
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
  } catch {
    respond(ctx, false, { error: "data_error" });
  }
});

registerAction("data.set", async (params, ctx) => {
  const { file, key, value } = params as { file: unknown; key: unknown; value: unknown };
  const validFile = validateFileParam(file);
  const validKey = validateKeyParam(key);
  if (!validFile || !validKey || value === undefined || !ctx.rpc) {
    respond(ctx, false, { error: "bad_request" });
    return;
  }
  if (isReservedKey(validKey) || hasForbiddenPrototypeKey(value)) {
    respond(ctx, false, { error: "forbidden_key" });
    return;
  }

  try {
    await ctx.rpc.call("data.rawSet", { file: validFile, key: validKey, value });
    respond(ctx, true, value);
  } catch {
    respond(ctx, false, { error: "data_error" });
  }
});

registerAction("data.delete", async (params, ctx) => {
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
    await ctx.rpc.call("data.rawDelete", { file: validFile, key: validKey });
    respond(ctx, true, true);
  } catch {
    respond(ctx, false, { error: "data_error" });
  }
});

registerAction("data.mutate", async (params, ctx) => {
  const { file, name, args, idempotencyKey } = params as {
    file: unknown;
    name: unknown;
    args?: unknown;
    idempotencyKey?: unknown;
  };
  const validFile = validateFileParam(file);
  if (!validFile || typeof name !== "string" || !name || !ctx.rpc) {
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
    });
    respond(ctx, true, r.result);
  } catch {
    respond(ctx, false, { error: "data_error" });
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
  if (limit !== undefined && (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 100)) {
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
      ...(limit !== undefined ? { limit: limit as number } : {}),
      ...(after !== undefined ? { after: after as string } : {}),
    });
    respond(ctx, true, r);
  } catch {
    respond(ctx, false, { error: "data_error" });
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
  } catch {
    respond(ctx, false, { error: "data_error" });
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
  } catch {
    respond(ctx, false, { error: "data_error" });
  }
});
