import type { ReleaseChannel } from "@spherse/app/host-bridge";
import { isLoopbackHostname } from "@spherse/app/shell-utils";
import { assetBase } from "./storage-scope.js";

declare const __SPHERSE_BROWSER_ENV__: string | undefined;

export function resolveBrowserChannel(options?: {
  mode?: string;
  hostname?: string;
  baseUrl?: string;
  buildEnv?: string;
}): ReleaseChannel {
  const mode = options?.mode ?? import.meta.env.MODE;
  const hostname =
    options?.hostname ?? (typeof globalThis.location !== "undefined" ? globalThis.location.hostname : "");
  if (mode === "development" || isLoopbackHostname(hostname)) {
    return "local";
  }
  const buildEnv =
    options?.buildEnv ?? (typeof __SPHERSE_BROWSER_ENV__ !== "undefined" ? __SPHERSE_BROWSER_ENV__ : "");
  if (buildEnv === "dev" || assetBase(options?.baseUrl).startsWith("/dev/")) {
    return "dev";
  }
  return "prod";
}
