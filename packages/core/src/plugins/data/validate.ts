import type { ManifestFieldRule, ManifestMutation, ManifestParam, ManifestQuery } from "./types.js";
import { DataValidationError } from "./types.js";
import { findForbiddenPrototypeKey, isPrototypeKey, isReservedSegment } from "./dot-path.js";

type FieldType = ManifestFieldRule["type"];

function checkValueType(value: unknown, type: FieldType, values?: string[]): string | null {
  switch (type) {
    case "string":
      return typeof value === "string" ? null : "expected string";
    case "integer":
      return typeof value === "number" && Number.isInteger(value) ? null : "expected integer";
    case "number":
      return typeof value === "number" ? null : "expected number";
    case "boolean":
      return typeof value === "boolean" ? null : "expected boolean";
    case "enum":
      if (typeof value !== "string") return "expected string (enum)";
      if (values && !values.includes(value)) return `value must be one of: ${values.join(", ")}`;
      return null;
    default:
      return "unsupported field type";
  }
}

function errorsMapToRecord(errors: Map<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of errors.entries()) {
    Object.defineProperty(out, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

export interface ValidatedFields {
  value: Record<string, unknown>;
}

export function validateMutationArgs(
  mutation: ManifestMutation,
  args: Record<string, unknown>,
): ValidatedFields {
  const errors = new Map<string, string>();
  const value: Record<string, unknown> = {};

  const fields = mutation.fields ?? {};
  const auto = mutation.auto ?? {};

  for (const [name, rule] of Object.entries(fields)) {
    if (isPrototypeKey(name)) {
      errors.set(name, "reserved prototype key is forbidden");
      continue;
    }
    if (Object.hasOwn(auto, name)) {
      errors.set(name, "field is declared both in fields and auto");
      continue;
    }
    const raw = Object.hasOwn(args, name) ? args[name] : undefined;
    if (raw === undefined) {
      if (rule.default !== undefined) {
        if (findForbiddenPrototypeKey(rule.default) !== null) {
          errors.set(name, "default value contains reserved prototype key");
          continue;
        }
        value[name] = rule.default;
        continue;
      }
      if (rule.required) {
        errors.set(name, "required field missing");
      }
      continue;
    }
    if (findForbiddenPrototypeKey(raw) !== null) {
      errors.set(name, "value contains reserved prototype key");
      continue;
    }
    const err = checkValueType(raw, rule.type, rule.values);
    if (err) errors.set(name, err);
    else value[name] = raw;
  }

  for (const name of Object.keys(auto)) {
    if (isPrototypeKey(name)) {
      errors.set(name, "reserved prototype key is forbidden");
      continue;
    }
    if (name === mutation.match) continue;
    if (Object.hasOwn(args, name) && args[name] !== undefined) {
      errors.set(name, "auto field must not be provided (it is generated)");
    }
  }

  if (mutation.match) {
    if (isPrototypeKey(mutation.match)) {
      errors.set(mutation.match, "reserved prototype key is forbidden");
    } else {
      const matchValue = Object.hasOwn(args, mutation.match) ? args[mutation.match] : undefined;
      if (matchValue === undefined || matchValue === null || matchValue === "") {
        errors.set(mutation.match, `identity field "${mutation.match}" is required for ${mutation.op}`);
      } else if (typeof matchValue !== "string" && typeof matchValue !== "number") {
        errors.set(mutation.match, "identity field must be string or number");
      } else {
        value[mutation.match] = matchValue;
      }
      if (Object.hasOwn(fields, mutation.match)) {
        errors.set(mutation.match, "identity field must not be redeclared in fields");
      }
    }
  }

  const known = new Set<string>([...Object.keys(fields), ...Object.keys(auto)]);
  if (mutation.match) known.add(mutation.match);
  for (const name of Object.keys(args)) {
    if (isPrototypeKey(name)) {
      errors.set(name, `reserved key "${name}" is forbidden`);
      continue;
    }
    if (!known.has(name)) {
      errors.set(name, `unknown field "${name}" (allowed: ${[...known].join(", ") || "none"})`);
    }
  }

  if (errors.size > 0) {
    const detail = [...errors.entries()].map(([k, v]) => `${k}: ${v}`).join("; ");
    throw new DataValidationError(`mutation args validation failed (${mutation.op}): ${detail}`, errorsMapToRecord(errors));
  }
  return { value };
}

export interface ValidatedQueryParams {
  values: Record<string, string | number | boolean>;
  identityValue?: string | number;
}

export function validateQueryParams(
  query: ManifestQuery,
  params: Record<string, unknown>,
): ValidatedQueryParams {
  const errors = new Map<string, string>();
  const values: Record<string, string | number | boolean> = {};
  let identityValue: string | number | undefined;

  const declared = query.params ?? {};
  const known = new Set<string>(Object.keys(declared).filter((k) => !isPrototypeKey(k)));
  if (query.identity && !isPrototypeKey(query.identity)) known.add(query.identity);

  if (query.identity && isPrototypeKey(query.identity)) {
    errors.set(query.identity, "reserved prototype key is forbidden");
  }

  for (const [name, raw] of Object.entries(params)) {
    if (isPrototypeKey(name)) {
      errors.set(name, `reserved param "${name}" is forbidden`);
      continue;
    }
    if (raw === undefined || raw === null) continue;
    if (query.identity && name === query.identity) {
      if (typeof raw !== "string" && typeof raw !== "number") {
        errors.set(name, "identity filter must be string or number");
      } else {
        identityValue = raw;
      }
      continue;
    }
    const rule: ManifestParam | undefined = Object.hasOwn(declared, name) ? declared[name] : undefined;
    if (!rule) {
      errors.set(name, `unknown param "${name}" (allowed: ${[...known].join(", ") || "none"})`);
      continue;
    }
    if (rule.type === "integer") {
      if (typeof raw !== "number" || !Number.isInteger(raw)) {
        errors.set(name, "expected integer");
        continue;
      }
      values[name] = raw;
      continue;
    }
    if (rule.type === "boolean") {
      if (typeof raw !== "boolean") {
        errors.set(name, "expected boolean");
        continue;
      }
      values[name] = raw;
      continue;
    }
    if (typeof raw !== "string") {
      errors.set(name, "expected string");
      continue;
    }
    if (rule.type === "field" && isReservedSegment(raw)) {
      errors.set(name, `reserved field "${raw}" is forbidden`);
      continue;
    }
    if (rule.type === "enum" && rule.values && !rule.values.includes(raw)) {
      errors.set(name, `value must be one of: ${rule.values.join(", ")}`);
      continue;
    }
    values[name] = raw;
  }

  for (const [name, rule] of Object.entries(declared)) {
    if (isPrototypeKey(name)) continue;
    if (typeof rule.default !== "string" || Object.hasOwn(values, name)) continue;
    if (rule.type === "integer" || rule.type === "boolean") continue;
    if (rule.type === "field" && isReservedSegment(rule.default)) continue;
    values[name] = rule.default;
  }

  if (errors.size > 0) {
    const detail = [...errors.entries()].map(([k, v]) => `${k}: ${v}`).join("; ");
    throw new DataValidationError(`query params validation failed: ${detail}`, errorsMapToRecord(errors));
  }
  return { values, identityValue };
}
