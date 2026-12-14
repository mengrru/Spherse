import type { TranslationKey } from "@spherse/i18n";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const VALID_PROJECT_PATH_RE = /^\/project\/[^/]+(?:\/.*)?$/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export type BaseUrlValidationError =
  | "invalid-url"
  | "insecure-http"
  | "embedded-credentials";

export type BaseUrlValidationResult =
  | { ok: true; normalizedUrl: string }
  | { ok: false; reason: BaseUrlValidationError };

export function validateConnectBaseUrl(raw: unknown): BaseUrlValidationResult {
  if (typeof raw !== "string") {
    return { ok: false, reason: "invalid-url" };
  }
  const trimmed = raw.trim();
  if (trimmed === "" || hasControlChar(trimmed)) {
    return { ok: false, reason: "invalid-url" };
  }
  if (trimmed.includes("?") || trimmed.includes("#")) {
    return { ok: false, reason: "invalid-url" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "invalid-url" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, reason: "invalid-url" };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, reason: "embedded-credentials" };
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    return { ok: false, reason: "invalid-url" };
  }
  if (parsed.protocol === "http:") {
    const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (!LOOPBACK_HOSTS.has(hostname)) {
      return { ok: false, reason: "insecure-http" };
    }
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  return {
    ok: true,
    normalizedUrl: `${parsed.origin}${normalizedPath}`,
  };
}

export function baseUrlErrorTranslationKey(reason: BaseUrlValidationError): TranslationKey {
  switch (reason) {
    case "insecure-http":
      return "mobile-connect.insecureHttp";
    case "embedded-credentials":
      return "mobile-connect.embeddedCredentials";
    case "invalid-url":
      return "mobile-connect.invalidBaseUrl";
  }
}

export function sanitizeTargetPath(raw: string | null | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (
    trimmed === "" ||
    hasControlChar(trimmed) ||
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\")
  ) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed, "https://spherse.invalid");
  } catch {
    return undefined;
  }
  if (parsed.origin !== "https://spherse.invalid") {
    return undefined;
  }
  if (!VALID_PROJECT_PATH_RE.test(parsed.pathname)) {
    return undefined;
  }
  return `${parsed.pathname}${parsed.search}`;
}
