import { useCallback, useMemo } from "react";
import { useNavigate, type NavigateFunction } from "react-router";
import { useHostBridge } from "../../context/host-bridge-context";
import { useProjectCtx } from "../../context/project-context";
import { getFeatureEnv, isFeatureEnabled, type FeatureEnv } from "../../lib/feature-registry";
import { useConnection } from "../../lib/use-connection";
import { useBrowserStore } from "./store";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);

export function isAllowedExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

function effectivePort(url: URL): string {
  if (url.port) return url.port;
  return url.protocol === "https:" ? "443" : "80";
}

function collectExcludedLoopbackPorts(excludedOrigins?: readonly (string | null | undefined)[]): Set<string> {
  const ports = new Set<string>();
  if (!excludedOrigins) return ports;
  for (const raw of excludedOrigins) {
    if (!raw) continue;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
      if (!LOOPBACK_HOSTS.has(hostname)) continue;
      ports.add(effectivePort(parsed));
    } catch {
      continue;
    }
  }
  return ports;
}

export function isLoopbackUrl(
  url: string,
  excludedOrigins?: readonly (string | null | undefined)[],
): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (!LOOPBACK_HOSTS.has(hostname)) return false;
    const excludedPorts = collectExcludedLoopbackPorts(excludedOrigins);
    if (excludedPorts.has(effectivePort(parsed))) return false;
    return true;
  } catch {
    return false;
  }
}

export function useExcludedBrowserOrigins(): readonly string[] {
  const { baseUrl } = useConnection();
  return useMemo(() => {
    const origins: string[] = [];
    if (typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null") {
      origins.push(window.location.origin);
    }
    if (baseUrl) origins.push(baseUrl);
    return origins;
  }, [baseUrl]);
}

export interface OpenExternalUrlOptions {
  projectId: string;
  featureEnv: FeatureEnv;
  navigate: NavigateFunction;
  openExternal: (url: string) => Promise<void>;
  excludedOrigins?: readonly (string | null | undefined)[];
}

export function openExternalUrl(url: string, opts: OpenExternalUrlOptions): void {
  if (!isAllowedExternalUrl(url)) return;
  if (isLoopbackUrl(url, opts.excludedOrigins)) {
    if (isFeatureEnabled("floating-browser", opts.featureEnv)) {
      useBrowserStore.getState().openFloat(opts.projectId, url);
      return;
    }
    if (isFeatureEnabled("browser", opts.featureEnv)) {
      opts.navigate(`/project/${opts.projectId}/browser?url=${encodeURIComponent(url)}`);
      return;
    }
  }
  void opts.openExternal(url);
}

export function useOpenExternalLink(): (url: string) => void {
  const bridge = useHostBridge();
  const navigate = useNavigate();
  const { projectId } = useProjectCtx();
  const excludedOrigins = useExcludedBrowserOrigins();
  return useCallback(
    (url: string) =>
      openExternalUrl(url, {
        projectId,
        featureEnv: getFeatureEnv(bridge.surface),
        navigate,
        openExternal: bridge.openExternal,
        excludedOrigins,
      }),
    [bridge.surface, bridge.openExternal, navigate, projectId, excludedOrigins],
  );
}
