export interface FetchProxyConfig {
  baseDir?: string;
}

declare global {
  interface Window {
    __SPHERSE_FETCH_PROXY__?: FetchProxyConfig | boolean;
  }
}

interface PreviewFetchResponseMessage {
  type: "spherse:preview-fetch-response";
  requestId: string;
  ok: boolean;
  status: number;
  headers?: Record<string, string>;
  body?: ArrayBuffer | null;
  error?: string;
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
const DEFAULT_TIMEOUT = 15_000;

function genId(): string {
  return "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function isRelativeRequestUrl(raw: string): boolean {
  if (!raw) return false;
  if (raw.startsWith("//")) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) return false;
  return true;
}

export function resolveRelativePath(input: string, baseDir: string): string | null {
  const cleanInput = input.split("#", 1)[0].split("?", 1)[0];
  if (!cleanInput) return null;
  const normalizedBase = baseDir.replace(/^\/+/, "").replace(/\/+$/, "");
  const baseUrl = normalizedBase
    ? "https://spherse.invalid/" + normalizedBase + "/"
    : "https://spherse.invalid/";
  let resolved: URL;
  try {
    resolved = new URL(cleanInput, baseUrl);
  } catch {
    return null;
  }
  if (resolved.origin !== "https://spherse.invalid") return null;
  const segments = resolved.pathname.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  try {
    const decoded = segments.map((segment) => decodeURIComponent(segment));
    if (decoded.some((segment) => segment === "." || segment === ".." || segment.includes("/") || segment.includes("\\"))) {
      return null;
    }
    return decoded.join("/");
  } catch {
    return null;
  }
}

export function getFetchProxyBaseDir(): string | null {
  const cfg = window.__SPHERSE_FETCH_PROXY__;
  if (!cfg) return null;
  if (typeof cfg === "object" && typeof cfg.baseDir === "string") {
    return cfg.baseDir;
  }
  return "";
}

export function installFetchProxy(): void {
  const cfg = window.__SPHERSE_FETCH_PROXY__;
  if (!cfg) return;
  if (typeof window.fetch !== "function") return;

  const nativeFetch = window.fetch.bind(window);
  const baseDir = getFetchProxyBaseDir() ?? "";
  const pending = new Map<string, (msg: PreviewFetchResponseMessage) => void>();

  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window.parent) return;
    const data = event.data as PreviewFetchResponseMessage | null;
    if (!data || data.type !== "spherse:preview-fetch-response" || typeof data.requestId !== "string") {
      return;
    }
    const resolver = pending.get(data.requestId);
    if (!resolver) return;
    pending.delete(data.requestId);
    resolver(data);
  });

  window.fetch = function patchedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    let rawUrl: string;
    let method = init?.method;
    let rangeHeader: string | null = null;

    if (typeof input === "string") {
      rawUrl = input;
    } else if (input instanceof URL) {
      rawUrl = input.href;
    } else if (input && typeof input === "object" && "url" in input) {
      rawUrl = input.url;
      method = method ?? input.method;
      try {
        rangeHeader = input.headers?.get("range") ?? null;
      } catch {
        rangeHeader = null;
      }
    } else {
      return nativeFetch(input, init);
    }

    if (init?.headers && !rangeHeader) {
      try {
        rangeHeader = new Headers(init.headers).get("range");
      } catch {
        rangeHeader = null;
      }
    }

    if (!isRelativeRequestUrl(rawUrl)) {
      return nativeFetch(input, init);
    }

    const upperMethod = (method ?? "GET").toUpperCase();
    if (upperMethod !== "GET" && upperMethod !== "HEAD") {
      return Promise.reject(new TypeError("Preview fetch proxy only supports GET/HEAD"));
    }

    const relPath = resolveRelativePath(rawUrl, baseDir);
    if (!relPath) {
      return Promise.reject(new TypeError("Invalid relative preview path: " + rawUrl));
    }

    return new Promise<Response>((resolve, reject) => {
      const requestId = genId();
      const timer = setTimeout(() => {
        if (!pending.has(requestId)) return;
        pending.delete(requestId);
        reject(new TypeError("spherse:preview-fetch-timeout"));
      }, DEFAULT_TIMEOUT);

      pending.set(requestId, (msg) => {
        clearTimeout(timer);
        if (!msg.ok && msg.error) {
          reject(new TypeError(msg.error));
          return;
        }
        const status = typeof msg.status === "number" ? msg.status : 500;
        const headers = new Headers(msg.headers ?? {});
        const responseBody = NULL_BODY_STATUSES.has(status) || upperMethod === "HEAD"
          ? null
          : (msg.body ?? new ArrayBuffer(0));
        resolve(new Response(responseBody, { status, headers }));
      });

      window.parent.postMessage(
        {
          type: "spherse:preview-fetch",
          requestId,
          path: rawUrl,
          range: rangeHeader,
        },
        "*",
      );
    });
  };
}
