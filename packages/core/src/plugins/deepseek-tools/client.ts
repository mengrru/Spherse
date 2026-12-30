export const DEEPSEEK_TOOLS_BASE_URL = "https://api.deepseek.com/v1/tools";
export const DEEPSEEK_KEY_PROVIDER = "deepseek";
export const MAX_HTTP_URL_LENGTH = 8192;
export const ERROR_BODY_LIMIT = 500;

const MIN_SCRUB_LENGTH = 8;
const AUTHORITY_AT_RE = /^https?:[/\\]{2}[^/?#\\]*@/i;

function hasControlOrSpace(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function scrubApiKey(text: string, apiKey: string): string {
  if (apiKey.length < MIN_SCRUB_LENGTH) return text;
  return text.split(apiKey).join("[redacted]");
}

export function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  if (maxLen <= 1) return text.slice(0, maxLen);
  let cut = maxLen - 1;
  const lastCode = text.charCodeAt(cut - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    cut -= 1;
  }
  return `${text.slice(0, cut)}…`;
}

export function collapseInlineText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function escapeLinkText(text: string): string {
  return collapseInlineText(text).replace(/[[\]]/g, "\\$&");
}

export function escapeLinkUrl(url: string): string {
  return url.replace(/[()\s]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
}

function isPrivateOrLocalIPv4(a: number, b: number): boolean {
  if (a === 0 || a === 10 || a === 127 || a >= 240) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function parseIPv4Octets(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function isBlockedIPv6(rawHost: string): boolean {
  const host = rawHost.toLowerCase();
  if (host === "::" || host === "::1" || host === "0:0:0:0:0:0:0:0" || host === "0:0:0:0:0:0:0:1") {
    return true;
  }
  if (/^fe[89ab][0-9a-f]:/.test(host) || /^f[cd][0-9a-f]{2}:/.test(host)) {
    return true;
  }
  const mappedDotted = /^::ffff:(?:0:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(host);
  if (mappedDotted) {
    const octets = parseIPv4Octets(mappedDotted[1]);
    return octets ? isPrivateOrLocalIPv4(octets[0], octets[1]) : true;
  }
  const mappedHex = /^::(?:ffff:(?:0:)?)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const a = (hi >> 8) & 0xff;
    const b = hi & 0xff;
    return isPrivateOrLocalIPv4(a, b);
  }
  const compatDotted = /^::(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(host);
  if (compatDotted) {
    const octets = parseIPv4Octets(compatDotted[1]);
    return octets ? isPrivateOrLocalIPv4(octets[0], octets[1]) : true;
  }
  return false;
}

function isBlockedHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.+$/, "");
  if (!normalized) return true;
  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local")
  ) {
    return true;
  }
  if (normalized.startsWith("[") && normalized.endsWith("]")) {
    return isBlockedIPv6(normalized.slice(1, -1));
  }
  if (normalized.includes(":")) {
    return isBlockedIPv6(normalized);
  }
  const ipv4 = parseIPv4Octets(normalized);
  if (ipv4) {
    return isPrivateOrLocalIPv4(ipv4[0], ipv4[1]);
  }
  return false;
}

export function validateHttpUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("URL must not be empty.");
  }
  if (hasControlOrSpace(trimmed)) {
    throw new Error("URL must not contain whitespace or control characters.");
  }
  if (AUTHORITY_AT_RE.test(trimmed)) {
    throw new Error("URL must not contain credentials.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid URL format.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("URL must use http:// or https:// protocol.");
  }
  if (!parsed.hostname) {
    throw new Error("URL must include a hostname.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URL must not contain credentials.");
  }
  if (isBlockedHostname(parsed.hostname)) {
    throw new Error("URL targeting localhost or private network addresses is not allowed.");
  }
  const normalized = parsed.toString();
  if (normalized.length > MAX_HTTP_URL_LENGTH) {
    throw new Error(`URL exceeds maximum length of ${MAX_HTTP_URL_LENGTH} characters.`);
  }
  return normalized;
}

export function sanitizeExternalUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || hasControlOrSpace(trimmed)) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  if (!parsed.hostname) return undefined;
  const normalized = parsed.toString();
  if (normalized.length > MAX_HTTP_URL_LENGTH) return undefined;
  return normalized;
}

export function toBlobPart(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function extractEmbeddedError(parsed: unknown): string | undefined {
  if (!isRecord(parsed) || parsed.error === undefined || parsed.error === null) return undefined;
  if (typeof parsed.error === "string") {
    const trimmed = parsed.error.trim();
    return trimmed || "Unknown API error";
  }
  if (isRecord(parsed.error)) {
    if (typeof parsed.error.message === "string" && parsed.error.message.trim()) {
      return parsed.error.message.trim();
    }
    if (typeof parsed.error.code === "string" && parsed.error.code.trim()) {
      return parsed.error.code.trim();
    }
    return "Unknown API error";
  }
  return "Unknown API error";
}

function statusHint(status: number): string {
  switch (status) {
    case 400:
      return "Invalid request parameters or content rejected";
    case 401:
      return "Invalid or missing DeepSeek API Key";
    case 402:
      return "Insufficient DeepSeek account balance";
    case 403:
      return "Request rejected by security policy";
    case 404:
      return "Target resource could not be fetched or extracted";
    case 408:
      return "Request upload timed out";
    case 413:
      return "Request payload exceeds size limit";
    case 429:
      return "DeepSeek rate or concurrency limit exceeded";
    case 500:
      return "DeepSeek internal server error";
    case 503:
      return "DeepSeek service temporarily busy";
    case 504:
      return "Downstream request timed out";
    default:
      return "";
  }
}

function formatHttpError(label: string, status: number, rawBody: string, apiKey: string): Error {
  let detail = "";
  if (rawBody.trim()) {
    try {
      const parsed: unknown = JSON.parse(rawBody);
      detail = extractEmbeddedError(parsed) ?? rawBody.trim();
    } catch {
      detail = rawBody.trim();
    }
  }
  const scrubbed = scrubApiKey(detail, apiKey).slice(0, ERROR_BODY_LIMIT);
  const hint = statusHint(status);
  const suffix = scrubbed || hint;
  return new Error(`${label} failed (HTTP ${status})${suffix ? `: ${suffix}` : ""}`);
}

export interface DeepSeekRequestOptions {
  readonly path: string;
  readonly apiKey: string;
  readonly fetch: typeof fetch;
  readonly signal?: AbortSignal;
  readonly timeoutMs: number;
  readonly label: string;
}

export interface DeepSeekJsonRequestOptions extends DeepSeekRequestOptions {
  readonly body: unknown;
}

export interface DeepSeekMultipartRequestOptions extends DeepSeekRequestOptions {
  readonly formData: FormData;
}

async function executeDeepSeekRequest(
  options: DeepSeekRequestOptions,
  init: Omit<RequestInit, "signal">,
): Promise<unknown> {
  const { path, apiKey, fetch: doFetch, signal, timeoutMs, label } = options;
  if (signal?.aborted) {
    throw new Error(`${label} was aborted.`);
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });

  const fail = (err: unknown, prefix: string): Error => {
    if (signal?.aborted) return new Error(`${label} was aborted.`);
    if (timedOut) return new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s.`);
    const message = err instanceof Error ? err.message : String(err);
    return new Error(scrubApiKey(`${prefix}: ${message}`, apiKey).slice(0, ERROR_BODY_LIMIT));
  };

  try {
    let response: Response;
    try {
      response = await doFetch(`${DEEPSEEK_TOOLS_BASE_URL}${path}`, {
        ...init,
        signal: controller.signal,
      });
    } catch (err) {
      throw fail(err, `${label} request failed`);
    }

    let rawText: string;
    try {
      rawText = await response.text();
    } catch (err) {
      if (signal?.aborted) {
        throw fail(err, `${label} failed while reading response`);
      }
      if (!response.ok) {
        throw formatHttpError(label, response.status, "", apiKey);
      }
      throw fail(err, `${label} failed while reading response`);
    }

    if (!response.ok) {
      throw formatHttpError(label, response.status, rawText, apiKey);
    }

    const trimmed = rawText.trim();
    if (!trimmed) {
      throw new Error(`${label} failed: empty response (connection closed before completion).`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw fail(err, `${label} failed: invalid JSON response`);
    }

    const embeddedError = extractEmbeddedError(parsed);
    if (embeddedError) {
      throw new Error(
        `${label} failed: ${scrubApiKey(embeddedError, apiKey).slice(0, ERROR_BODY_LIMIT)}`,
      );
    }

    return parsed;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export function postDeepSeekJson(options: DeepSeekJsonRequestOptions): Promise<unknown> {
  return executeDeepSeekRequest(options, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${options.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(options.body),
  });
}

export function postDeepSeekMultipart(options: DeepSeekMultipartRequestOptions): Promise<unknown> {
  return executeDeepSeekRequest(options, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${options.apiKey}`,
    },
    body: options.formData,
  });
}
