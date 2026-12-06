import type {
  AuthHostApi,
  CloudAuthCallbackNotice,
  CloudAuthProvider,
  CloudAuthState,
} from "@spherse/app/host-bridge";
import { parseCloudAuthMeResponse } from "@spherse/contracts";
import { assetBase, storageKeyScope } from "../storage-scope.js";

const AUTH_REQUEST_TIMEOUT_MS = 10_000;
const VISIBILITY_REFRESH_COOLDOWN_MS = 30_000;
const PROVIDERS: readonly CloudAuthProvider[] = ["github"];

export interface BrowserAuthOptions {
  apiBaseUrl?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  navigate?: (url: string) => void;
  location?: {
    origin: string;
    pathname: string;
    search: string;
    hash: string;
  };
  replaceUrl?: (url: string) => void;
  now?: () => number;
  createChannel?: (name: string) => Pick<BroadcastChannel, "postMessage" | "close"> & {
    onmessage: ((event: MessageEvent) => void) | null;
  };
}

function parseAndStripCallbackNotice(
  loc: { pathname: string; search: string; hash: string },
  replaceUrl: (url: string) => void,
): CloudAuthCallbackNotice | null {
  if (!loc.search) return null;
  const params = new URLSearchParams(loc.search);
  const authParam = params.get("auth");
  const authErrorParam = params.get("auth_error");
  if (authParam === null && authErrorParam === null) return null;

  params.delete("auth");
  params.delete("auth_error");
  const remaining = params.toString();
  const cleanUrl = `${loc.pathname}${remaining ? `?${remaining}` : ""}${loc.hash}`;
  try {
    replaceUrl(cleanUrl);
  } catch {
    void 0;
  }

  if (authErrorParam !== null) {
    if (authErrorParam === "cancelled") return { kind: "error", code: "cancelled" };
    if (authErrorParam === "session_expired") return { kind: "error", code: "session_expired" };
    return { kind: "error", code: "oauth_failed" };
  }
  if (authParam === "signed_in") {
    return { kind: "signed-in" };
  }
  return null;
}

export function createBrowserAuthApi(options: BrowserAuthOptions = {}): AuthHostApi | undefined {
  const env = import.meta.env as { readonly VITE_CLOUD_API_BASE_URL?: string };
  const rawBase = options.apiBaseUrl ?? env.VITE_CLOUD_API_BASE_URL ?? "";
  const apiBase = rawBase.trim().replace(/\/+$/, "");
  if (!apiBase) return undefined;

  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const loc = options.location ?? window.location;
  const replaceUrl =
    options.replaceUrl ??
    ((url: string) => {
      window.history.replaceState(window.history.state, "", url);
    });
  const navigate =
    options.navigate ??
    ((url: string) => {
      window.location.assign(url);
    });
  const now = options.now ?? (() => Date.now());
  const scope = storageKeyScope(options.baseUrl);
  const normalizedBase = assetBase(options.baseUrl);

  let pendingNotice: CloudAuthCallbackNotice | null = parseAndStripCallbackNotice(loc, replaceUrl);
  let pendingBroadcastOnSignIn = pendingNotice?.kind === "signed-in";
  let currentState: CloudAuthState = { status: "loading" };
  let pendingRefresh: Promise<CloudAuthState> | null = null;
  let pendingSilent = true;
  let lastCheckedAt = 0;
  const listeners = new Set<(state: CloudAuthState) => void>();

  const emit = (next: CloudAuthState) => {
    currentState = next;
    for (const listener of [...listeners]) {
      listener(next);
    }
  };

  let channel: (Pick<BroadcastChannel, "postMessage" | "close"> & {
    onmessage: ((event: MessageEvent) => void) | null;
  }) | null = null;

  const broadcastSync = () => {
    try {
      channel?.postMessage({ type: "sync" });
    } catch {
      void 0;
    }
  };

  const fetchAuthState = async (): Promise<CloudAuthState> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AUTH_REQUEST_TIMEOUT_MS);
    try {
      const res = await fetchImpl(`${apiBase}/v1/auth/me`, {
        method: "GET",
        credentials: "include",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      lastCheckedAt = now();
      if (!res.ok) {
        if (pendingSilent && currentState.status === "signed-in") {
          return currentState;
        }
        const errState: CloudAuthState = { status: "error", code: "server" };
        emit(errState);
        return errState;
      }
      let json: unknown;
      try {
        json = await res.json();
      } catch {
        if (pendingSilent && currentState.status === "signed-in") {
          return currentState;
        }
        const errState: CloudAuthState = { status: "error", code: "invalid_response" };
        emit(errState);
        return errState;
      }
      let parsed;
      try {
        parsed = parseCloudAuthMeResponse(json);
      } catch {
        if (pendingSilent && currentState.status === "signed-in") {
          return currentState;
        }
        const errState: CloudAuthState = { status: "error", code: "invalid_response" };
        emit(errState);
        return errState;
      }
      const next: CloudAuthState = parsed.authenticated
        ? { status: "signed-in", user: parsed.user }
        : { status: "signed-out" };
      emit(next);
      if (pendingBroadcastOnSignIn && next.status === "signed-in") {
        pendingBroadcastOnSignIn = false;
        broadcastSync();
      }
      return next;
    } catch {
      lastCheckedAt = now();
      if (pendingSilent && currentState.status === "signed-in") {
        return currentState;
      }
      const errState: CloudAuthState = { status: "error", code: "network" };
      emit(errState);
      return errState;
    } finally {
      clearTimeout(timer);
    }
  };

  const runRefresh = (silent: boolean): Promise<CloudAuthState> => {
    if (!pendingRefresh) {
      pendingSilent = silent;
      pendingRefresh = fetchAuthState().finally(() => {
        pendingRefresh = null;
        pendingSilent = true;
      });
    } else if (!silent) {
      pendingSilent = false;
    }
    return pendingRefresh;
  };

  try {
    const channelName = `spherse:cloud-auth${scope}`;
    if (options.createChannel) {
      channel = options.createChannel(channelName);
    } else if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(channelName);
    }
    if (channel) {
      channel.onmessage = () => {
        void runRefresh(true);
      };
    }
  } catch {
    channel = null;
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      if (listeners.size === 0 && currentState.status === "loading") return;
      if (now() - lastCheckedAt < VISIBILITY_REFRESH_COOLDOWN_MS) return;
      void runRefresh(true);
    });
  }

  return {
    providers: PROVIDERS,
    async getAuthState() {
      if (currentState.status === "loading" || currentState.status === "error") {
        return runRefresh(false);
      }
      return currentState;
    },
    async refreshAuthState() {
      return runRefresh(false);
    },
    onAuthStateChange(callback) {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
    signInWithOAuth(provider) {
      const safeHash = loc.hash.startsWith("#/") ? loc.hash : "";
      const returnTo = `${loc.origin}${normalizedBase}${safeHash}`;
      const loginUrl = `${apiBase}/v1/auth/login?provider=${encodeURIComponent(provider)}&return_to=${encodeURIComponent(returnTo)}`;
      navigate(loginUrl);
    },
    async signOut() {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), AUTH_REQUEST_TIMEOUT_MS);
      try {
        const res = await fetchImpl(`${apiBase}/v1/auth/logout`, {
          method: "POST",
          credentials: "include",
          headers: { "X-Spherse-Client": "browser" },
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(`logout failed with status ${res.status}`);
        }
        lastCheckedAt = now();
        emit({ status: "signed-out" });
        broadcastSync();
      } finally {
        clearTimeout(timer);
      }
    },
    consumeCallbackNotice() {
      const notice = pendingNotice;
      pendingNotice = null;
      return notice;
    },
  };
}
