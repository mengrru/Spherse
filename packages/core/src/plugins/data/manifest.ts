import { Type, type Static } from "@sinclair/typebox";
import type {
  Manifest,
  ManifestFieldRule,
  ManifestHealth,
  ManifestMutation,
  ManifestParam,
  ManifestQuery,
} from "./types.js";
import {
  findForbiddenPrototypeKey,
  getByDotPath,
  isPrototypeKey,
  isReservedSegment,
  splitDotPath,
} from "./dot-path.js";

const manifestParamSchema = Type.Object({
  type: Type.Union([Type.Literal("enum"), Type.Literal("field"), Type.Literal("string"), Type.Literal("integer"), Type.Literal("boolean")]),
  values: Type.Optional(Type.Array(Type.String(), { maxItems: 32 })),
  default: Type.Optional(Type.String()),
  desc: Type.Optional(Type.String()),
});

const manifestFieldRuleSchema = Type.Object({
  type: Type.Union([
    Type.Literal("string"),
    Type.Literal("integer"),
    Type.Literal("number"),
    Type.Literal("boolean"),
    Type.Literal("enum"),
  ]),
  values: Type.Optional(Type.Array(Type.String(), { maxItems: 32 })),
  required: Type.Optional(Type.Boolean()),
  default: Type.Optional(Type.Unknown()),
  desc: Type.Optional(Type.String()),
});

const manifestQuerySchema = Type.Object({
  desc: Type.Optional(Type.String()),
  path: Type.String({ minLength: 1 }),
  identity: Type.Optional(Type.String({ minLength: 1 })),
  params: Type.Optional(Type.Record(Type.String(), manifestParamSchema)),
  defaultLimit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
});

const manifestMutationSchema = Type.Object({
  desc: Type.Optional(Type.String()),
  op: Type.Union([Type.Literal("append"), Type.Literal("update"), Type.Literal("remove"), Type.Literal("set")]),
  path: Type.String({ minLength: 1 }),
  match: Type.Optional(Type.String({ minLength: 1 })),
  fields: Type.Optional(Type.Record(Type.String(), manifestFieldRuleSchema)),
  auto: Type.Optional(Type.Record(Type.String(), Type.Union([Type.Literal("uuid"), Type.Literal("nowIso")]))),
});

export const dataManifestSchema = Type.Object({
  version: Type.Integer({ minimum: 1 }),
  desc: Type.Optional(Type.String()),
  queries: Type.Optional(Type.Record(Type.String(), manifestQuerySchema)),
  mutations: Type.Optional(Type.Record(Type.String(), manifestMutationSchema)),
});

type ManifestShape = Static<typeof dataManifestSchema>;

const MANIFEST_SUPPORTED_VERSION = 1;
const VALID_PARAM_TYPES: ReadonlySet<string> = new Set(["enum", "field", "string", "integer", "boolean"]);
const VALID_FIELD_TYPES: ReadonlySet<string> = new Set(["string", "integer", "number", "boolean", "enum"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function sanitizeParams(raw: unknown): Record<string, ManifestParam> | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) return undefined;
  const out: Record<string, ManifestParam> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (isPrototypeKey(k) || !isPlainObject(v)) continue;
    if (typeof v.type !== "string" || !VALID_PARAM_TYPES.has(v.type)) continue;
    if (v.values !== undefined && !isStringArray(v.values)) continue;
    const param: ManifestParam = {
      type: v.type as ManifestParam["type"],
      ...(v.values !== undefined ? { values: v.values } : {}),
      ...(typeof v.desc === "string" ? { desc: v.desc } : {}),
    };
    if (typeof v.default === "string" && !(param.type === "field" && isReservedSegment(v.default))) {
      param.default = v.default;
    }
    out[k] = param;
  }
  return out;
}

function sanitizeFields(raw: unknown): { ok: true; value: Record<string, ManifestFieldRule> | undefined } | { ok: false } {
  if (raw === undefined) return { ok: true, value: undefined };
  if (!isPlainObject(raw)) return { ok: false };
  const out: Record<string, ManifestFieldRule> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (isPrototypeKey(k)) return { ok: false };
    if (!isPlainObject(v)) return { ok: false };
    if (typeof v.type !== "string" || !VALID_FIELD_TYPES.has(v.type)) return { ok: false };
    if (v.values !== undefined && !isStringArray(v.values)) return { ok: false };
    const rule = v as unknown as ManifestFieldRule;
    if (rule.default !== undefined && findForbiddenPrototypeKey(rule.default) !== null) {
      return { ok: false };
    }
    out[k] = rule;
  }
  return { ok: true, value: out };
}

function sanitizeAuto(raw: unknown): { ok: true; value: Record<string, "uuid" | "nowIso"> | undefined } | { ok: false } {
  if (raw === undefined) return { ok: true, value: undefined };
  if (!isPlainObject(raw)) return { ok: false };
  const out: Record<string, "uuid" | "nowIso"> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (isPrototypeKey(k)) return { ok: false };
    if (v !== "uuid" && v !== "nowIso") return { ok: false };
    out[k] = v;
  }
  return { ok: true, value: out };
}

export function parseManifest(value: unknown): Manifest | null {
  if (!isPlainObject(value)) return null;
  const shape = value as Partial<ManifestShape>;
  if (typeof shape.version !== "number" || shape.version > MANIFEST_SUPPORTED_VERSION) return null;
  if (shape.queries !== undefined && !isPlainObject(shape.queries)) return null;
  if (shape.mutations !== undefined && !isPlainObject(shape.mutations)) return null;

  const queries: Record<string, ManifestQuery> = {};
  for (const [name, q] of Object.entries(shape.queries ?? {})) {
    if (isReservedSegment(name)) continue;
    if (!isPlainObject(q) || typeof q.path !== "string" || !q.path) continue;
    if (q.identity !== undefined && (typeof q.identity !== "string" || !q.identity || isReservedSegment(q.identity))) {
      continue;
    }
    if (q.params !== undefined && !isPlainObject(q.params)) continue;
    queries[name] = {
      desc: q.desc,
      path: q.path,
      identity: q.identity,
      params: sanitizeParams(q.params),
      defaultLimit: q.defaultLimit,
    };
  }

  const mutations: Record<string, ManifestMutation> = {};
  for (const [name, m] of Object.entries(shape.mutations ?? {})) {
    if (isReservedSegment(name)) continue;
    if (!isPlainObject(m) || typeof m.path !== "string" || !m.path) continue;
    if (m.op !== "append" && m.op !== "update" && m.op !== "remove" && m.op !== "set") continue;
    if (m.op === "set" && m.path === ".") continue;
    if (m.match !== undefined && (typeof m.match !== "string" || !m.match || isReservedSegment(m.match))) {
      continue;
    }
    const fields = sanitizeFields(m.fields);
    if (!fields.ok) continue;
    const auto = sanitizeAuto(m.auto);
    if (!auto.ok) continue;
    mutations[name] = {
      desc: m.desc,
      op: m.op,
      path: m.path,
      match: m.match,
      fields: fields.value,
      auto: auto.value,
    };
  }

  return {
    version: shape.version,
    desc: shape.desc,
    queries,
    mutations,
  };
}

export function readManifestFromDoc(doc: Record<string, unknown>): Manifest | null {
  const raw = Object.hasOwn(doc, "$manifest") ? doc.$manifest : undefined;
  if (raw === undefined) return null;
  return parseManifest(raw);
}

export function checkManifestHealth(doc: Record<string, unknown>, manifest: Manifest | null): ManifestHealth {
  if (!manifest) {
    const rawPresent = Object.hasOwn(doc, "$manifest") && doc.$manifest !== undefined;
    return {
      status: rawPresent ? "invalid" : "absent",
      staleQueries: [],
      staleMutations: [],
    };
  }
  const staleQueries: string[] = [];
  const staleMutations: string[] = [];
  for (const [name, q] of Object.entries(manifest.queries)) {
    if (getByDotPath(doc, q.path).missing) staleQueries.push(name);
  }
  for (const [name, m] of Object.entries(manifest.mutations)) {
    if (m.op === "set" && splitDotPath(m.path) === null) {
      staleMutations.push(name);
      continue;
    }
    if (getByDotPath(doc, m.path).missing) staleMutations.push(name);
  }
  return {
    status: staleQueries.length > 0 || staleMutations.length > 0 ? "stale" : "healthy",
    staleQueries,
    staleMutations,
  };
}
