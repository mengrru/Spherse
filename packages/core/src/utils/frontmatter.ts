import YAML from "yaml";

export interface FrontmatterResult {
  data: Record<string, unknown>;
  content: string;
}

const OPEN_DELIM_RE = /^---[ \t]*(?:\r?\n|$)/;
const CLOSE_DELIM_RE = /^(?:---|\.\.\.)[ \t]*$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function stripUndefined(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item));
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry !== undefined) {
        out[key] = stripUndefined(entry);
      }
    }
    return out;
  }
  return value;
}

function ensureTrailingNewline(text: string): string {
  if (!text) return "";
  return text.endsWith("\n") ? text : `${text}\n`;
}

export function parseFrontmatter(raw: string): FrontmatterResult {
  const input = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
  const openMatch = OPEN_DELIM_RE.exec(input);
  if (!openMatch) {
    return { data: {}, content: input };
  }

  const afterOpen = openMatch[0].length;
  if (afterOpen >= input.length) {
    return { data: {}, content: input };
  }

  let cursor = afterOpen;
  while (cursor <= input.length) {
    const newlineIdx = input.indexOf("\n", cursor);
    const lineEnd = newlineIdx === -1 ? input.length : newlineIdx;
    const rawLine = input.slice(cursor, lineEnd);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;

    if (CLOSE_DELIM_RE.test(line)) {
      const yamlBlock = input.slice(afterOpen, cursor);
      const content = newlineIdx === -1 ? "" : input.slice(newlineIdx + 1);
      if (!yamlBlock.trim()) {
        return { data: {}, content };
      }
      const parsed: unknown = YAML.parse(yamlBlock);
      return {
        data: isPlainObject(parsed) ? parsed : {},
        content,
      };
    }

    if (newlineIdx === -1) break;
    cursor = newlineIdx + 1;
  }

  return { data: {}, content: input };
}

export function stringifyFrontmatter(
  content: string,
  data: Record<string, unknown>,
): string {
  const cleaned = stripUndefined(data) as Record<string, unknown>;
  const body = ensureTrailingNewline(content);
  if (Object.keys(cleaned).length === 0) {
    return body;
  }
  const yamlStr = YAML.stringify(cleaned, { lineWidth: 0 });
  const normalizedYaml = yamlStr.endsWith("\n") ? yamlStr : `${yamlStr}\n`;
  return `---\n${normalizedYaml}---\n${body}`;
}
