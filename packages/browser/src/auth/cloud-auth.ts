import type {
  AuthHostApi,
  CloudAuthCallbackNotice,
  CloudAuthProvider,
  CloudAuthState,
  CloudCreditsState,
} from "@spherse/app/host-bridge";
import { parseCloudAuthMeResponse, parseCloudCreditsBalanceResponse } from "@spherse/contracts";
import { assetBase, storageKeyScope } from "../storage-scope.js";

const AUTH_REQUEST_TIMEOUT_MS = 10_000;
const VISIBILITY_REFRESH_COOLDOWN_MS = 30_000;
const PROVIDERS: readonly CloudAuthProvider[] = ["github"];

export interface BrowserAuthOptions {
  apiBaseUrl?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  navigate?: (url: string) => void;
  stopNavigation?: () => void;
  onBeforeOAuthNavigate?: () => Promise<void>;
  onCancelOAuthNavigate?: () => void;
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
  onSyncAuthToRuntime?: (authenticated: boolean) => Promise<void>;
  onRuntimeReopen?: (listener: () => void) => () => void;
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
    if (authErrorParam === "upstream_timeout") return { kind: "error", code: "upstream_timeout" };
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
  const stopNavigation =
    options.stopNavigation ??
    (() => {
      if (typeof window !== "undefined" && typeof window.stop === "function") {
        window.stop();
      }
    });
  const onBeforeOAuthNavigate = options.onBeforeOAuthNavigate;
  const onCancelOAuthNavigate = options.onCancelOAuthNavigate;
  const now = options.now ?? (() => Date.now());
  const scope = storageKeyScope(options.baseUrl);
  const normalizedBase = assetBase(options.baseUrl);
  const onSyncAuthToRuntime = options.onSyncAuthToRuntime;

  let pendingNotice: CloudAuthCallbackNotice | null = parseAndStripCallbackNotice(loc, replaceUrl);
  let pendingBroadcastOnSignIn = pendingNotice?.kind === "signed-in";
  let currentState: CloudAuthState = { status: "loading" };
  let pendingRefresh: Promise<CloudAuthState> | null = null;
  let pendingSilent = true;
  let lastCheckedAt = 0;
  let authGen = 0;
  let oauthNavGen = 0;
  let runtimeEpoch = 0;
  let desiredAuth: boolean | null = null;
  let syncedRuntimeEpoch = -1;
  let syncedAuth: boolean | null = null;
  let syncLoopPromise: Promise<boolean> | null = null;
  const listeners = new Set<(state: CloudAuthState) => void>();

  let creditsState: CloudCreditsState = { status: "idle" };
  let creditsEpoch = 0;
  let pendingCreditsRefresh: { epoch: number; promise: Promise<CloudCreditsState> } | null = null;
  const creditsListeners = new Set<(state: CloudCreditsState) => void>();
  let disposed = false;

  const emit = (next: CloudAuthState) => {
    if (disposed) return;
    currentState = next;
    for (const listener of [...listeners]) {
      listener(next);
    }
  };

  const emitCredits = (next: CloudCreditsState) => {
    if (disposed) return;
    creditsState = next;
    for (const listener of [...creditsListeners]) {
      listener(next);
    }
  };

  const fetchCredits = async (epoch: number): Promise<CloudCreditsState> => {
    const prevBalance = "balance" in creditsState ? creditsState.balance : undefined;
    emitCredits(prevBalance ? { status: "loading", balance: prevBalance } : { status: "loading" });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AUTH_REQUEST_TIMEOUT_MS);
    try {
      const res = await fetchImpl(`${apiBase}/v1/credits/balance`, {
        method: "GET",
        credentials: "include",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (epoch !== creditsEpoch || disposed) {
        return creditsState;
      }
      if (res.status === 401) {
        const idle: CloudCreditsState = { status: "idle" };
        emitCredits(idle);
        return idle;
      }
      if (!res.ok) {
        const errState: CloudCreditsState = prevBalance
          ? { status: "error", balance: prevBalance }
          : { status: "error" };
        emitCredits(errState);
        return errState;
      }
      const parsed = parseCloudCreditsBalanceResponse(await res.json());
      if (epoch !== creditsEpoch || disposed) {
        return creditsState;
      }
      const loaded: CloudCreditsState = { status: "loaded", balance: parsed };
      emitCredits(loaded);
      return loaded;
    } catch {
      if (epoch !== creditsEpoch || disposed) {
        return creditsState;
      }
      const errState: CloudCreditsState = prevBalance
        ? { status: "error", balance: prevBalance }
        : { status: "error" };
      emitCredits(errState);
      return errState;
    } finally {
      clearTimeout(timer);
    }
  };

  const refreshCredits = (): Promise<CloudCreditsState> => {
    const epoch = creditsEpoch;
    if (!pendingCreditsRefresh || pendingCreditsRefresh.epoch !== epoch) {
      const entry = {
        epoch,
        promise: fetchCredits(epoch).finally(() => {
          if (pendingCreditsRefresh === entry) {
            pendingCreditsRefresh = null;
          }
        }),
      };
      pendingCreditsRefresh = entry;
    }
    return pendingCreditsRefresh.promise;
  };

  const needsRuntimeSync = (): boolean =>
    desiredAuth !== null && (syncedRuntimeEpoch !== runtimeEpoch || syncedAuth !== desiredAuth);

  const ensureRuntimeSynced = (): Promise<boolean> => {
    if (disposed) return Promise.resolve(false);
    if (!onSyncAuthToRuntime || !needsRuntimeSync()) {
      return Promise.resolve(true);
    }
    if (!syncLoopPromise) {
      const run = (async (): Promise<boolean> => {
        let ok = true;
        while (!disposed && needsRuntimeSync()) {
          const targetEpoch = runtimeEpoch;
          const targetAuth = desiredAuth!;
          try {
            await onSyncAuthToRuntime(targetAuth);
            if (disposed) return false;
            if (runtimeEpoch === targetEpoch && desiredAuth === targetAuth) {
              syncedRuntimeEpoch = targetEpoch;
              syncedAuth = targetAuth;
              ok = true;
            }
          } catch {
            if (disposed) return false;
            if (runtimeEpoch !== targetEpoch || desiredAuth !== targetAuth) {
              continue;
            }
            ok = false;
            break;
          }
        }
        return !disposed && ok;
      })().finally(() => {
        if (syncLoopPromise === run) {
          syncLoopPromise = null;
        }
      });
      syncLoopPromise = run;
    }
    return syncLoopPromise;
  };

  const syncRuntimeAndEmit = async (next: CloudAuthState, expectedGen: number) => {
    if (disposed || expectedGen !== authGen) return;
    if (next.status === "signed-in" || next.status === "signed-out") {
      const authenticated = next.status === "signed-in";
      desiredAuth = authenticated;
      await ensureRuntimeSynced();
      if (disposed || expectedGen !== authGen) return;
      if (authenticated) {
        void refreshCredits();
      } else {
        creditsEpoch += 1;
        pendingCreditsRefresh = null;
        emitCredits({ status: "idle" });
      }
    }
    emit(next);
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
    const startGen = authGen;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, AUTH_REQUEST_TIMEOUT_MS);
    try {
      const res = await fetchImpl(`${apiBase}/v1/auth/me`, {
        method: "GET",
        credentials: "include",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (disposed || startGen !== authGen) {
        clearTimeout(timer);
        return currentState;
      }
      lastCheckedAt = now();
      if (!res.ok) {
        clearTimeout(timer);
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
      } catch (readErr) {
        clearTimeout(timer);
        if (timedOut) {
          throw readErr;
        }
        if (disposed || startGen !== authGen) {
          return currentState;
        }
        if (pendingSilent && currentState.status === "signed-in") {
          return currentState;
        }
        const errState: CloudAuthState = { status: "error", code: "invalid_response" };
        emit(errState);
        return errState;
      }
      clearTimeout(timer);
      let parsed;
      try {
        parsed = parseCloudAuthMeResponse(json);
      } catch {
        if (disposed || startGen !== authGen) {
          return currentState;
        }
        if (pendingSilent && currentState.status === "signed-in") {
          return currentState;
        }
        const errState: CloudAuthState = { status: "error", code: "invalid_response" };
        emit(errState);
        return errState;
      }
      if (disposed || startGen !== authGen) {
        return currentState;
      }
      const next: CloudAuthState = parsed.authenticated
        ? { status: "signed-in", user: parsed.user }
        : { status: "signed-out" };
      await syncRuntimeAndEmit(next, startGen);
      if (disposed || startGen !== authGen) {
        return currentState;
      }
      if (pendingBroadcastOnSignIn && next.status === "signed-in") {
        pendingBroadcastOnSignIn = false;
        broadcastSync();
      }
      return next;
    } catch {
      clearTimeout(timer);
      if (disposed || startGen !== authGen) {
        return currentState;
      }
      lastCheckedAt = now();
      if (pendingSilent && currentState.status === "signed-in") {
        return currentState;
      }
      const errState: CloudAuthState = { status: "error", code: timedOut ? "timeout" : "network" };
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

  const emitSyncedStateIfStable = () => {
    if (disposed) return;
    if (
      (currentState.status === "signed-in" && desiredAuth === true) ||
      (currentState.status === "signed-out" && desiredAuth === false)
    ) {
      emit(currentState);
    }
  };

  const handleRuntimeReopen = async () => {
    if (disposed) return;
    runtimeEpoch += 1;
    if (desiredAuth !== null) {
      const ok = await ensureRuntimeSynced();
      if (ok) emitSyncedStateIfStable();
      return;
    }
    void runRefresh(true);
  };

  const unsubscribeRuntimeReopen = options.onRuntimeReopen?.(() => {
    void handleRuntimeReopen();
  });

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

  let hasBeenHidden = false;

  const handleForegroundResume = () => {
    if (disposed) return;
    if (needsRuntimeSync()) {
      void ensureRuntimeSynced().then((ok) => {
        if (ok) emitSyncedStateIfStable();
      });
    }
    if (listeners.size === 0 && currentState.status === "loading") return;
    if (now() - lastCheckedAt < VISIBILITY_REFRESH_COOLDOWN_MS) return;
    void runRefresh(true);
  };

  const handleVisibilityChange = () => {
    if (disposed) return;
    if (document.visibilityState === "hidden") {
      hasBeenHidden = true;
      return;
    }
    if (document.visibilityState !== "visible") return;
    hasBeenHidden = false;
    handleForegroundResume();
  };

  const handlePageHide = () => {
    if (disposed) return;
    hasBeenHidden = true;
  };

  const handlePageShow = (event: PageTransitionEvent) => {
    if (disposed) return;
    if (!event.persisted && !hasBeenHidden) return;
    hasBeenHidden = false;
    handleForegroundResume();
  };

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", handleVisibilityChange);
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("pageshow", handlePageShow);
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
      oauthNavGen += 1;
      const navGen = oauthNavGen;
      if (!onBeforeOAuthNavigate) {
        navigate(loginUrl);
        return;
      }
      void onBeforeOAuthNavigate()
        .catch(() => {})
        .finally(() => {
          if (disposed || navGen !== oauthNavGen) return;
          navigate(loginUrl);
        });
    },
    cancelOAuthSignIn() {
      oauthNavGen += 1;
      try {
        stopNavigation();
      } catch {
        void 0;
      }
      onCancelOAuthNavigate?.();
    },
    async signOut() {
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, AUTH_REQUEST_TIMEOUT_MS);
      try {
        const res = await fetchImpl(`${apiBase}/v1/auth/logout`, {
          method: "POST",
          credentials: "include",
          headers: { "X-Spherse-Client": "browser" },
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!res.ok) {
          throw new Error(`logout failed with status ${res.status}`);
        }
        lastCheckedAt = now();
        authGen += 1;
        const signOutGen = authGen;
        await syncRuntimeAndEmit({ status: "signed-out" }, signOutGen);
        if (!disposed && signOutGen === authGen) {
          broadcastSync();
        }
      } catch (err) {
        clearTimeout(timer);
        if (timedOut) {
          const timeoutErr = new Error("Sign out request timed out");
          timeoutErr.name = "TimeoutError";
          throw timeoutErr;
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    },
    consumeCallbackNotice() {
      const notice = pendingNotice;
      pendingNotice = null;
      return notice;
    },
    getCreditsState() {
      return creditsState;
    },
    refreshCredits,
    onCreditsStateChange(callback) {
      creditsListeners.add(callback);
      return () => {
        creditsListeners.delete(callback);
      };
    },
    dispose() {
      disposed = true;
      creditsEpoch += 1;
      pendingCreditsRefresh = null;
      listeners.clear();
      creditsListeners.clear();
      unsubscribeRuntimeReopen?.();
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("pagehide", handlePageHide);
        window.removeEventListener("pageshow", handlePageShow);
      }
      if (channel) {
        channel.onmessage = null;
        try {
          channel.close();
        } catch {
          void 0;
        }
        channel = null;
      }
    },
  };
}
