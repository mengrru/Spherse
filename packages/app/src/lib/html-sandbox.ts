import { SDK_FILENAME, SDK_MARK, injectHeadScript } from "@spherse/sdk";
import { SDK_SOURCE } from "@spherse/sdk/source";
import type { PreviewSandboxHostApi } from "./host-bridge";

const SCROLLABLE_MARKER = "data-spherse-card-scroll";
const SCROLLABLE_STYLE = `<style ${SCROLLABLE_MARKER}>html,body{overflow-y:auto!important}</style>`;
const RUNTIME_MARKER = "data-spherse-runtime";
const FETCH_PROXY_MARKER = "data-spherse-fetch-proxy";

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "svg", "ico", "webp"]);

export const OPAQUE_IFRAME_SANDBOX = "allow-scripts allow-forms";
export const CROSS_ORIGIN_SANDBOX_IFRAME_SANDBOX = "allow-scripts allow-same-origin allow-forms";

export interface HtmlRuntimeContext {
  sessionId: string;
  agentId?: string;
  projectId?: string;
}

export function isImageFile(filePath: string): boolean {
  const ext = filePath.slice(filePath.lastIndexOf(".") + 1).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
}

export function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function serializeInlineScriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function ensureCharset(html: string): string {
  if (html.includes("charset")) return html;
  const meta = `<meta charset="UTF-8">`;
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (match) => `${match}${meta}`);
  }
  if (/<html[^>]*>/i.test(html)) {
    return html.replace(/<html[^>]*>/i, (match) => `${match}${meta}`);
  }
  return `${meta}${html}`;
}

export function ensureScrollable(html: string): string {
  if (html.includes(SCROLLABLE_MARKER)) return html;
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, (match) => `${SCROLLABLE_STYLE}${match}`);
  }
  if (/<\/html>/i.test(html)) {
    return html.replace(/<\/html>/i, (match) => `${SCROLLABLE_STYLE}${match}`);
  }
  return `${html}${SCROLLABLE_STYLE}`;
}

export function ensureSdk(html: string): string {
  const tag = `<script ${SDK_MARK}>${SDK_SOURCE}</script>`;
  return injectHeadScript(html, tag, SDK_MARK);
}

export function injectRuntimeScript(html: string, runtime?: HtmlRuntimeContext | null): string {
  if (!runtime || !runtime.sessionId) return html;
  const serialized = serializeInlineScriptJson(runtime);
  const tag = `<script ${RUNTIME_MARKER}>window.__SPHERSE__=${serialized};</script>`;
  return injectHeadScript(html, tag, RUNTIME_MARKER);
}

export function injectFetchProxyConfig(html: string, baseDir: string): string {
  const serialized = serializeInlineScriptJson({ baseDir });
  const tag = `<script ${FETCH_PROXY_MARKER}>window.__SPHERSE_FETCH_PROXY__=${serialized};</script>`;
  return injectHeadScript(html, tag, FETCH_PROXY_MARKER);
}

export function injectBase(html: string, baseUrl: string): string {
  if (!baseUrl) return html;
  const baseTag = `<base href="${escapeHtmlAttr(baseUrl)}">`;
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (match) => `${match}${baseTag}`);
  }
  return `${baseTag}${html}`;
}

export function directoryOfPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const lastSlash = normalized.lastIndexOf("/");
  return lastSlash >= 0 ? normalized.slice(0, lastSlash + 1) : "";
}

export function buildFileSrcDoc(
  html: string,
  previewUrl: string,
  runtime?: HtmlRuntimeContext | null,
): string {
  const withCharset = ensureCharset(html);
  const scrollable = ensureScrollable(withCharset);
  const withSdk = ensureSdk(scrollable);
  const withRuntime = injectRuntimeScript(withSdk, runtime);
  const lastSlash = previewUrl.lastIndexOf("/");
  const dirUrl = lastSlash >= 0 ? previewUrl.slice(0, lastSlash) : previewUrl;
  return injectBase(withRuntime, dirUrl ? `${dirUrl}/` : "");
}

export function buildInlineSrcDoc(
  html: string,
  previewBaseUrl: string,
  runtime?: HtmlRuntimeContext | null,
): string {
  const withCharset = ensureCharset(html);
  const scrollable = ensureScrollable(withCharset);
  const withSdk = ensureSdk(scrollable);
  const withRuntime = injectRuntimeScript(withSdk, runtime);
  return injectBase(withRuntime, previewBaseUrl);
}

function isRelativeAssetUrl(raw: string | null): raw is string {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return false;
  return true;
}

function resolveProjectRelativeAsset(rawUrl: string, baseDir: string): string | null {
  const clean = rawUrl.trim().split("#", 1)[0].split("?", 1)[0];
  if (!clean) return null;
  const normalizedBase = baseDir.replace(/^\/+/, "").replace(/\/+$/, "");
  const base = normalizedBase ? `https://spherse.invalid/${normalizedBase}/` : "https://spherse.invalid/";
  try {
    const resolved = new URL(clean, base);
    if (resolved.origin !== "https://spherse.invalid") return null;
    const segments = resolved.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (segments.length === 0) return null;
    if (segments.some((seg) => seg === "." || seg === ".." || seg.includes("/") || seg.includes("\\"))) {
      return null;
    }
    return segments.join("/");
  } catch {
    return null;
  }
}

export async function buildOpaqueFallbackSrcDoc(options: {
  html: string;
  projectId: string;
  baseDir: string;
  sandbox: PreviewSandboxHostApi;
  runtime?: HtmlRuntimeContext | null;
  scrollable?: boolean;
}): Promise<{ srcDoc: string; blobUrls: string[] }> {
  const { projectId, baseDir, sandbox, runtime, scrollable = false } = options;
  const blobUrls: string[] = [];
  let rewritten = options.html;

  if (typeof DOMParser !== "undefined" && typeof URL.createObjectURL === "function") {
    try {
      const doc = new DOMParser().parseFromString(options.html, "text/html");
      const targets: Array<{ el: Element; attr: "src" | "href" }> = [];
      for (const el of Array.from(doc.querySelectorAll("img[src], audio[src], video[src], source[src], script[src]"))) {
        const src = el.getAttribute("src");
        if (src && src.split("?", 1)[0].endsWith(SDK_FILENAME)) {
          el.remove();
          continue;
        }
        if (isRelativeAssetUrl(src)) targets.push({ el, attr: "src" });
      }
      for (const el of Array.from(doc.querySelectorAll('link[rel~="stylesheet"][href]'))) {
        const href = el.getAttribute("href");
        if (isRelativeAssetUrl(href)) targets.push({ el, attr: "href" });
      }

      const urlCache = new Map<string, string>();
      await Promise.all(
        targets.map(async ({ el, attr }) => {
          const raw = el.getAttribute(attr);
          if (!raw) return;
          const relPath = resolveProjectRelativeAsset(raw, baseDir);
          if (!relPath) return;
          let blobUrl = urlCache.get(relPath);
          if (!blobUrl) {
            try {
              const res = await sandbox.readPreviewResource(projectId, relPath);
              if (res.status !== 200) return;
              const blob = new Blob([res.body], { type: res.contentType });
              blobUrl = URL.createObjectURL(blob);
              urlCache.set(relPath, blobUrl);
              blobUrls.push(blobUrl);
            } catch {
              return;
            }
          }
          el.setAttribute(attr, blobUrl);
        }),
      );

      rewritten = `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;
    } catch {
      rewritten = options.html;
    }
  }

  let out = ensureCharset(rewritten);
  if (scrollable) out = ensureScrollable(out);
  out = ensureSdk(out);
  out = injectRuntimeScript(out, runtime);
  out = injectFetchProxyConfig(out, baseDir);
  return { srcDoc: out, blobUrls };
}
