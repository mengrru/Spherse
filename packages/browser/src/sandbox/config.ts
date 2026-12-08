import { assetBase } from "../storage-scope.js";

export interface ResolvedSandboxConfig {
  sandboxOrigin: string;
  sandboxBaseUrl: string;
}

export interface ResolveSandboxOptions {
  configuredOrigin?: string;
  currentLocation?: {
    origin: string;
    protocol: string;
    hostname: string;
    port: string;
  };
  baseUrl?: string;
}

function normalizeTrailingSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}

export function resolveSandboxConfig(
  options: ResolveSandboxOptions = {},
): ResolvedSandboxConfig | null {
  const env = import.meta.env as { readonly VITE_SANDBOX_ORIGIN?: string } | undefined;
  const rawConfigured = (options.configuredOrigin ?? env?.VITE_SANDBOX_ORIGIN ?? "").trim();
  const loc =
    options.currentLocation ??
    (typeof window !== "undefined" ? window.location : null);
  if (!loc) return null;

  if (rawConfigured) {
    let parsed: URL;
    try {
      parsed = new URL(rawConfigured);
    } catch {
      console.warn("[sandbox] invalid VITE_SANDBOX_ORIGIN, falling back to opaque mode");
      return null;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      console.warn("[sandbox] unsupported protocol in VITE_SANDBOX_ORIGIN, falling back to opaque mode");
      return null;
    }
    if (parsed.origin === loc.origin) {
      console.warn("[sandbox] VITE_SANDBOX_ORIGIN must differ from host origin, falling back to opaque mode");
      return null;
    }
    const basePath = parsed.pathname && parsed.pathname !== "/" ? normalizeTrailingSlash(parsed.pathname) : "/";
    return {
      sandboxOrigin: parsed.origin,
      sandboxBaseUrl: `${parsed.origin}${basePath}`,
    };
  }

  const host = loc.hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1") {
    const peerHost = host === "localhost" ? "127.0.0.1" : "localhost";
    const portSuffix = loc.port ? `:${loc.port}` : "";
    const peerOrigin = `${loc.protocol}//${peerHost}${portSuffix}`;
    const base = assetBase(options.baseUrl);
    return {
      sandboxOrigin: peerOrigin,
      sandboxBaseUrl: `${peerOrigin}${base}sandbox/`,
    };
  }

  return null;
}
