const NAV_CACHE_PREFIX = "spherse-nav-";
const NAV_CACHE_VERSION = "v1";
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
const DEFAULT_HTML_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

export interface NavCache {
  match(request: RequestInfo | URL, options?: CacheQueryOptions): Promise<Response | undefined>;
  put(request: RequestInfo | URL, response: Response): Promise<void>;
}

export interface NavCacheStorage {
  open(cacheName: string): Promise<NavCache>;
  keys(): Promise<readonly string[]>;
  delete(cacheName: string): Promise<boolean>;
}

export interface HandleAppNavigationOptions {
  readonly request: Request;
  readonly origin: string;
  readonly base: string;
  readonly fetchImpl?: (input: Request) => Promise<Response>;
  readonly caches?: NavCacheStorage | null;
}

export interface HandleAppNavigationResult {
  readonly response: Response;
  readonly cacheWrite?: Promise<void>;
}

export function normalizeAssetBase(base: string | undefined): string {
  if (!base || base === "./") return "/";
  return base.endsWith("/") ? base : `${base}/`;
}

export function navCacheName(base: string): string {
  return `${NAV_CACHE_PREFIX}${NAV_CACHE_VERSION}:${normalizeAssetBase(base)}`;
}

export function isAppEntryNavigation(
  request: Pick<Request, "mode" | "method">,
  url: Pick<URL, "origin" | "pathname">,
  origin: string,
  base: string,
): boolean {
  if (request.mode !== "navigate" || request.method !== "GET") return false;
  if (url.origin !== origin) return false;
  const normalizedBase = normalizeAssetBase(base);
  if (url.pathname.startsWith(`${normalizedBase}api/projects/`)) return false;
  if (url.pathname.startsWith(`${normalizedBase}sandbox/`)) return false;
  return url.pathname === normalizedBase || url.pathname === `${normalizedBase}index.html`;
}

interface SanitizedResponse {
  readonly response: Response;
  readonly body: ArrayBuffer | null;
  readonly headers: Headers;
}

async function sanitizeNavigationResponse(res: Response): Promise<SanitizedResponse> {
  const headers = new Headers(res.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  const body = NULL_BODY_STATUSES.has(res.status) ? null : await res.arrayBuffer();
  const response = new Response(body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
  return { response, body, headers };
}

function isCacheableHtmlResponse(res: Response, body: ArrayBuffer | null, headers: Headers): boolean {
  if (res.status !== 200 || res.type === "opaque" || body === null || body.byteLength === 0) return false;
  const contentType = (headers.get("content-type") ?? "").toLowerCase();
  return contentType.includes("text/html");
}

async function readFallbackFromCache(
  caches: NavCacheStorage | null | undefined,
  cacheName: string,
  canonicalUrl: string,
): Promise<Response | undefined> {
  if (!caches) return undefined;
  try {
    const cache = await caches.open(cacheName);
    return await cache.match(canonicalUrl, { ignoreVary: true });
  } catch {
    return undefined;
  }
}

export async function handleAppNavigation(
  options: HandleAppNavigationOptions,
): Promise<HandleAppNavigationResult> {
  const normalizedBase = normalizeAssetBase(options.base);
  const cacheName = navCacheName(normalizedBase);
  const canonicalUrl = new URL(normalizedBase, options.origin).href;
  const fetchImpl = options.fetchImpl ?? ((req: Request) => fetch(req));
  const outbound = new Request(options.request.url, {
    method: "GET",
    cache: "no-store",
    credentials: "same-origin",
    redirect: "follow",
    headers: {
      Accept: options.request.headers.get("accept") || DEFAULT_HTML_ACCEPT,
    },
  });

  let networkResponse: Response;
  try {
    networkResponse = await fetchImpl(outbound);
  } catch (err) {
    const cached = await readFallbackFromCache(options.caches, cacheName, canonicalUrl);
    if (cached) return { response: cached };
    throw err;
  }

  if (networkResponse.ok) {
    let sanitized: SanitizedResponse;
    try {
      sanitized = await sanitizeNavigationResponse(networkResponse);
    } catch (err) {
      const cached = await readFallbackFromCache(options.caches, cacheName, canonicalUrl);
      if (cached) return { response: cached };
      throw err;
    }
    let cacheWrite: Promise<void> | undefined;
    if (options.caches && isCacheableHtmlResponse(networkResponse, sanitized.body, sanitized.headers)) {
      const cachedHeaders = new Headers(sanitized.headers);
      cachedHeaders.delete("vary");
      const cacheEntry = new Response(sanitized.body, {
        status: networkResponse.status,
        statusText: networkResponse.statusText,
        headers: cachedHeaders,
      });
      const cacheStorage = options.caches;
      cacheWrite = (async () => {
        try {
          const cache = await cacheStorage.open(cacheName);
          await cache.put(canonicalUrl, cacheEntry);
        } catch {
          void 0;
        }
      })();
    }
    return { response: sanitized.response, cacheWrite };
  }

  const cached = await readFallbackFromCache(options.caches, cacheName, canonicalUrl);
  if (cached) return { response: cached };

  if (networkResponse.redirected) {
    const sanitized = await sanitizeNavigationResponse(networkResponse);
    return { response: sanitized.response };
  }
  return { response: networkResponse };
}

export async function cleanupOldNavCaches(
  caches: NavCacheStorage | null | undefined,
  base: string,
): Promise<void> {
  if (!caches) return;
  const normalizedBase = normalizeAssetBase(base);
  const currentName = navCacheName(normalizedBase);
  const scopeSuffix = `:${normalizedBase}`;
  try {
    const names = await caches.keys();
    await Promise.all(
      names
        .filter((name) => name.startsWith(NAV_CACHE_PREFIX) && name.endsWith(scopeSuffix) && name !== currentName)
        .map((name) => caches.delete(name).catch(() => false)),
    );
  } catch {
    void 0;
  }
}
