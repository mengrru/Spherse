import { readOpfsPreviewResource } from "../sandbox/opfs-preview.js";
import {
  cleanupOldNavCaches,
  handleAppNavigation,
  isAppEntryNavigation,
  normalizeAssetBase,
} from "./navigation.js";

const BLOCKED_DESTINATIONS = new Set(["document", "iframe", "frame", "object", "embed"]);
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

function assetBase(): string {
  return normalizeAssetBase(import.meta.env.BASE_URL);
}

interface ParsedPreviewRequest {
  projectId: string;
  rawRelPath: string;
}

function parsePreviewUrl(pathname: string): ParsedPreviewRequest | null {
  const prefix = `${assetBase()}api/projects/`;
  if (!pathname.startsWith(prefix)) return null;
  const rest = pathname.slice(prefix.length);
  const marker = "/preview/";
  const idx = rest.indexOf(marker);
  if (idx === -1) return null;
  const projectId = rest.slice(0, idx);
  if (!projectId) return null;
  return { projectId, rawRelPath: rest.slice(idx + marker.length) };
}

function isDocumentLikeRequest(request: Request): boolean {
  return request.mode === "navigate" || BLOCKED_DESTINATIONS.has(request.destination);
}

async function handlePreviewRequest(request: Request): Promise<Response> {
  const parsed = parsePreviewUrl(new URL(request.url).pathname);
  if (!parsed) return fetch(request);

  if (isDocumentLikeRequest(request)) {
    return new Response("Preview documents must load in the isolated sandbox origin", {
      status: 403,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  const res = await readOpfsPreviewResource(parsed.projectId, parsed.rawRelPath, {
    range: request.headers.get("range"),
    ifNoneMatch: request.headers.get("if-none-match"),
    urlEncoded: true,
  });
  const body = NULL_BODY_STATUSES.has(res.status) ? null : res.body;
  return new Response(body, { status: res.status, headers: res.headers });
}

const swScope = self as unknown as ServiceWorkerGlobalScope;

function getAvailableCaches(): CacheStorage | null {
  try {
    return typeof caches !== "undefined" ? caches : null;
  } catch {
    return null;
  }
}

swScope.addEventListener("install", (event) => {
  event.waitUntil(swScope.skipWaiting());
});

swScope.addEventListener("activate", (event) => {
  event.waitUntil(Promise.all([cleanupOldNavCaches(getAvailableCaches(), assetBase()), swScope.clients.claim()]));
});

swScope.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== swScope.location.origin) return;
  const base = assetBase();
  if (url.pathname.startsWith(`${base}api/projects/`)) {
    event.respondWith(handlePreviewRequest(event.request));
    return;
  }
  if (isAppEntryNavigation(event.request, url, swScope.location.origin, base)) {
    const navPromise = handleAppNavigation({
      request: event.request,
      origin: swScope.location.origin,
      base,
      caches: getAvailableCaches(),
    });
    event.respondWith(navPromise.then((result) => result.response));
    event.waitUntil(navPromise.then((result) => result.cacheWrite).catch(() => {}));
  }
});

export {};
