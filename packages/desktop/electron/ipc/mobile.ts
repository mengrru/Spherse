import type { BrowserWindow } from "electron";
import type { MobileAccessEvent, MobileAccessState, MobileTunnelMode } from "@spherse/app/host-bridge";
import { getTunnelManager } from "../tunnel/manager.js";
import { getMobileAccess, setMobileAccess, getServerToken, setServerToken, generateAccessToken } from "../settings.js";
import { ensureServer, restartServer, syncAllowedHosts, getServerPort } from "../server.js";
import { handleMainFrameIpc } from "./guard.js";

const MOBILE_EVENT_CHANNEL = "mobile-access:event";

function safeServerPort(): number | null {
  try {
    return getServerPort();
  } catch {
    return null;
  }
}

function normalizeDomain(input: string | undefined): string {
  const trimmed = (input ?? "").trim();
  if (!trimmed) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed.replace(/\/+$/, "");
  return `https://${trimmed}`.replace(/\/+$/, "");
}

export { normalizeDomain };

export function buildState(): MobileAccessState {
  const mobile = getMobileAccess();
  const mode = mobile.mode ?? "quick";
  const serverPort = safeServerPort();
  const manualDomain = mobile.publicDomain?.trim() ? normalizeDomain(mobile.publicDomain) : null;

  if (mode === "manual") {
    return {
      enabled: mobile.enabled,
      token: getServerToken(),
      mode,
      serverPort,
      manualDomain,
      tunnel: {
        status: "stopped",
        publicUrl: manualDomain,
        startedAt: null,
        error: null,
      },
    };
  }

  const tunnel = getTunnelManager().getState();
  return {
    enabled: mobile.enabled,
    token: getServerToken(),
    mode,
    serverPort,
    manualDomain,
    tunnel: {
      status: tunnel.status,
      publicUrl: tunnel.publicUrl,
      startedAt: tunnel.startedAt,
      error: tunnel.error,
    },
  };
}

function makeBroadcaster(getWindow: () => BrowserWindow | null) {
  return (state: MobileAccessState): void => {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    const event: MobileAccessEvent = { type: "state", state };
    win.webContents.send(MOBILE_EVENT_CHANNEL, event);
  };
}

let mutationChain: Promise<unknown> = Promise.resolve();
function serialize<T>(task: () => Promise<T>): Promise<T> {
  const next = mutationChain.then(task, task);
  mutationChain = next.catch(() => undefined);
  return next;
}

export function registerMobileAccessIpc(getWindow: () => BrowserWindow | null): void {
  const broadcast = makeBroadcaster(getWindow);

  getTunnelManager().onStateChange(() => {
    syncAllowedHosts();
    if (getMobileAccess().mode !== "manual") {
      broadcast(buildState());
    }
  });

  handleMainFrameIpc("mobile-access:get-state", getWindow, async (): Promise<MobileAccessState> => {
    return buildState();
  });

  handleMainFrameIpc(
    "mobile-access:enable",
    getWindow,
    async (_evt, options?: { mode?: MobileTunnelMode; publicDomain?: string }): Promise<MobileAccessState> => {
      return serialize(async () => {
        const mode = options?.mode ?? "quick";
        const publicDomain = mode === "manual" ? normalizeDomain(options?.publicDomain) : undefined;
        setMobileAccess({ enabled: true, mode, publicDomain });
        await ensureServer();
        syncAllowedHosts();
        if (mode === "quick") {
          await getTunnelManager().start(getServerPort());
        } else {
          await getTunnelManager().stop();
        }
        return buildState();
      });
    },
  );

  handleMainFrameIpc("mobile-access:disable", getWindow, async (): Promise<MobileAccessState> => {
    return serialize(async () => {
      setMobileAccess({ enabled: false });
      await getTunnelManager().stop();
      syncAllowedHosts();
      return buildState();
    });
  });

  handleMainFrameIpc("mobile-access:regenerate-token", getWindow, async (): Promise<MobileAccessState> => {
    return serialize(async () => {
      const current = getMobileAccess();
      setServerToken(generateAccessToken());
      await restartServer();
      await ensureServer();
      if (current.enabled && current.mode === "quick") {
        await getTunnelManager().restart(getServerPort());
      }
      return buildState();
    });
  });

  handleMainFrameIpc("mobile-access:restart-tunnel", getWindow, async (): Promise<MobileAccessState> => {
    return serialize(async () => {
      const current = getMobileAccess();
      if (!current.enabled || current.mode !== "quick") {
        return buildState();
      }
      await getTunnelManager().restart(getServerPort());
      return buildState();
    });
  });

  handleMainFrameIpc(
    "mobile-access:set-mode",
    getWindow,
    async (_evt, mode: MobileTunnelMode): Promise<MobileAccessState> => {
      return serialize(async () => {
        setMobileAccess({ mode });
        if (mode === "manual") {
          await getTunnelManager().stop();
        } else {
          const current = getMobileAccess();
          if (current.enabled) {
            await getTunnelManager().start(getServerPort());
          } else {
            await getTunnelManager().stop();
          }
        }
        syncAllowedHosts();
        return buildState();
      });
    },
  );

  handleMainFrameIpc(
    "mobile-access:set-public-domain",
    getWindow,
    async (_evt, domain: string): Promise<MobileAccessState> => {
      return serialize(async () => {
        setMobileAccess({ publicDomain: normalizeDomain(domain) });
        syncAllowedHosts();
        return buildState();
      });
    },
  );
}

export { MOBILE_EVENT_CHANNEL };
