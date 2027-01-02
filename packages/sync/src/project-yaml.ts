import YAML from "yaml";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export type ProjectYamlCanonicalResult =
  | { ok: true; bytes: Uint8Array; name?: string }
  | { ok: false; reason: string };

export type ProjectYamlHydrateResult =
  | { ok: true; yaml: string; bytes: Uint8Array; name?: string }
  | { ok: false; reason: string };

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value !== null && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(rec).sort()) {
      sorted[key] = sortKeysDeep(rec[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalizeProjectYamlForSync(rawBytes: Uint8Array): ProjectYamlCanonicalResult {
  let text: string;
  try {
    text = textDecoder.decode(rawBytes);
  } catch {
    return { ok: false, reason: "project.yaml is not valid UTF-8" };
  }

  let parsed: unknown;
  try {
    parsed = YAML.parse(text);
  } catch (err) {
    return { ok: false, reason: `project.yaml parse failed: ${(err as Error).message}` };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "project.yaml root must be a YAML mapping" };
  }

  const copy = { ...(parsed as Record<string, unknown>) };
  delete copy.id;
  const canonical = YAML.stringify(sortKeysDeep(copy));
  const name = typeof copy.name === "string" && copy.name.trim() ? copy.name.trim() : undefined;
  return {
    ok: true,
    bytes: textEncoder.encode(canonical),
    ...(name ? { name } : {}),
  };
}

export function injectLocalProjectId(
  remoteBytes: Uint8Array,
  localProjectId: string,
): ProjectYamlHydrateResult {
  let text: string;
  try {
    text = textDecoder.decode(remoteBytes);
  } catch {
    return { ok: false, reason: "remote project.yaml is not valid UTF-8" };
  }

  let parsed: unknown;
  try {
    parsed = YAML.parse(text);
  } catch (err) {
    return { ok: false, reason: `remote project.yaml parse failed: ${(err as Error).message}` };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "remote project.yaml root must be a YAML mapping" };
  }

  const rec: Record<string, unknown> = { ...(parsed as Record<string, unknown>), id: localProjectId };
  const yaml = YAML.stringify(rec);
  const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : undefined;
  return {
    ok: true,
    yaml,
    bytes: textEncoder.encode(yaml),
    ...(name ? { name } : {}),
  };
}
