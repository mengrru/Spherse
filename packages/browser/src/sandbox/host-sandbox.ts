import type {
  PreviewResourceResult,
  PreviewSandboxHostApi,
  SandboxCardDescriptor,
} from "@spherse/app/host-bridge";
import { resolveSandboxConfig, type ResolvedSandboxConfig } from "./config.js";
import type { OpfsPreviewResponse, ReadOpfsPreviewOptions } from "./opfs-preview.js";

export type PreviewResourceReader = (
  projectId: string,
  relPath: string,
  options?: ReadOpfsPreviewOptions,
) => Promise<OpfsPreviewResponse>;

export interface BrowserPreviewSandboxOptions {
  readonly readPreview: PreviewResourceReader;
  readonly configOverride?: ResolvedSandboxConfig | null;
}

const BRIDGE_READY_TIMEOUT_MS = 5_000;
const encoder = new TextEncoder();

interface PortRequestMessage {
  id: string;
  kind: "card" | "file";
  projectId: string;
  cardId?: string;
  relPath?: string;
  range?: string | null;
  ifNoneMatch?: string | null;
  head?: boolean;
}

interface StoredCard extends SandboxCardDescriptor {
  id: string;
}

function encodeFreshBuffer(text: string): ArrayBuffer {
  const bytes = encoder.encode(text);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function injectCardBase(html: string, baseHref: string): string {
  const baseTag = `<base href="${escapeHtmlAttr(baseHref)}">`;
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (match) => `${match}${baseTag}`);
  }
  return `${baseTag}${html}`;
}

function encodePathSegments(relPath: string): string {
  return relPath
    .replace(/\\/g, "/")
    .split("/")
    .map(encodeURIComponent)
    .join("/");
}

function generateId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replace(/-/g, "");
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

export function createBrowserPreviewSandbox(
  options: BrowserPreviewSandboxOptions,
): PreviewSandboxHostApi {
  const { readPreview } = options;
  const config = options.configOverride !== undefined ? options.configOverride : resolveSandboxConfig();
  const hostId = generateId();
  const bridgeSecret = generateId();
  const cards = new Map<string, StoredCard>();

  let degraded = config === null;
  let readyPromise: Promise<boolean> | null = null;
  let bridgeIframe: HTMLIFrameElement | null = null;
  let activePortHandle: { retire: () => void } | null = null;

  function buildProjectPreviewPrefix(projectId: string): string {
    if (!config) return "";
    return `${config.sandboxBaseUrl}__host/${hostId}/api/projects/${encodeURIComponent(projectId)}/preview/`;
  }

  function bindHostPort(port: MessagePort): void {
    activePortHandle?.retire();
    let inFlight = 0;
    let retired = false;
    let closed = false;
    let closeTimer: ReturnType<typeof setTimeout> | null = null;

    const closePort = () => {
      if (closed) return;
      closed = true;
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
      try {
        port.close();
      } catch {
        return;
      }
    };

    const handle = {
      retire() {
        retired = true;
        if (inFlight <= 0) {
          closePort();
        } else if (!closeTimer) {
          closeTimer = setTimeout(closePort, 5_000);
        }
      },
    };
    activePortHandle = handle;

    port.onmessage = (event: MessageEvent) => {
      const req = event.data as PortRequestMessage | null;
      if (!req || typeof req.id !== "string" || typeof req.projectId !== "string") return;

      inFlight += 1;
      void (async () => {
        try {
          if (req.kind === "card") {
            const card = req.cardId ? cards.get(req.cardId) : undefined;
            if (!card || card.projectId !== req.projectId) {
              const body = encodeFreshBuffer("Not found");
              port.postMessage(
                {
                  id: req.id,
                  status: 404,
                  headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" },
                  body,
                },
                [body],
              );
              return;
            }
            const normalizedBaseDir = card.baseDir
              ? `${encodePathSegments(card.baseDir.replace(/^\/+|\/+$/g, ""))}/`
              : "";
            const baseHref = `${buildProjectPreviewPrefix(card.projectId)}${normalizedBaseDir}`;
            const htmlWithBase = injectCardBase(card.html, baseHref);
            const body = encodeFreshBuffer(htmlWithBase);
            port.postMessage(
              {
                id: req.id,
                status: 200,
                headers: {
                  "Content-Type": "text/html; charset=utf-8",
                  "Cache-Control": "no-cache",
                  "X-Content-Type-Options": "nosniff",
                },
                body,
              },
              [body],
            );
            return;
          }

          const res = await readPreview(req.projectId, req.relPath ?? "", {
            range: req.range ?? null,
            ifNoneMatch: req.ifNoneMatch ?? null,
            urlEncoded: true,
            ...(req.head === true ? { head: true } : {}),
          });
          const transferableBody =
            res.body instanceof ArrayBuffer ? res.body : new Uint8Array(res.body).buffer;
          if (transferableBody.byteLength > 0) {
            port.postMessage(
              {
                id: req.id,
                status: res.status,
                headers: res.headers,
                body: transferableBody,
              },
              [transferableBody],
            );
          } else {
            port.postMessage({
              id: req.id,
              status: res.status,
              headers: res.headers,
              body: transferableBody,
            });
          }
        } catch {
          try {
            const body = encodeFreshBuffer("Resource temporarily unavailable");
            port.postMessage(
              {
                id: req.id,
                status: 503,
                headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" },
                body,
              },
              [body],
            );
          } catch {
            return;
          }
        } finally {
          inFlight -= 1;
          if (retired && inFlight <= 0) {
            closePort();
          }
        }
      })();
    };
    port.start();
  }

  function sendFreshPortToBridge(): void {
    if (!config || !bridgeIframe?.contentWindow) return;
    const channel = new MessageChannel();
    bindHostPort(channel.port1);
    bridgeIframe.contentWindow.postMessage(
      { type: "spherse:sandbox-port", hostId, bridgeSecret },
      config.sandboxOrigin,
      [channel.port2],
    );
  }

  function ensureReady(): Promise<boolean> {
    if (degraded || !config || typeof document === "undefined") {
      return Promise.resolve(false);
    }
    if (readyPromise) return readyPromise;

    readyPromise = new Promise<boolean>((resolve) => {
      let settled = false;
      let onMessage: ((event: MessageEvent) => void) | null = null;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!ok) {
          degraded = true;
          if (onMessage) {
            window.removeEventListener("message", onMessage);
            onMessage = null;
          }
          activePortHandle?.retire();
          activePortHandle = null;
          bridgeIframe?.remove();
          bridgeIframe = null;
        }
        resolve(ok);
      };

      const timer = setTimeout(() => finish(false), BRIDGE_READY_TIMEOUT_MS);

      onMessage = (event: MessageEvent) => {
        if (event.origin !== config.sandboxOrigin) return;
        if (!bridgeIframe || event.source !== bridgeIframe.contentWindow) return;
        const data = event.data as { type?: unknown; hostId?: unknown } | null;
        if (!data || data.hostId !== hostId) return;

        if (data.type === "spherse:sandbox-bridge-ready") {
          sendFreshPortToBridge();
          return;
        }
        if (data.type === "spherse:sandbox-port-ack") {
          finish(true);
          return;
        }
        if (data.type === "spherse:sandbox-need-port") {
          sendFreshPortToBridge();
        }
      };

      window.addEventListener("message", onMessage);

      const iframe = document.createElement("iframe");
      iframe.src = `${config.sandboxBaseUrl}bridge.html#hostId=${hostId}`;
      iframe.style.display = "none";
      iframe.setAttribute("aria-hidden", "true");
      iframe.tabIndex = -1;
      bridgeIframe = iframe;
      document.body.appendChild(iframe);
    });

    return readyPromise;
  }

  return {
    sandboxOrigin: config?.sandboxOrigin ?? null,
    getActiveSandboxOrigin() {
      return degraded || !config ? null : config.sandboxOrigin;
    },
    ensureReady,
    getFileFrameUrl(projectId: string, relPath: string, reloadKey?: number): string | null {
      if (degraded || !config) return null;
      const base = `${buildProjectPreviewPrefix(projectId)}${encodePathSegments(relPath)}`;
      return reloadKey !== undefined && reloadKey > 0 ? `${base}?r=${reloadKey}` : base;
    },
    registerCard(card: SandboxCardDescriptor) {
      if (degraded || !config) return null;
      const cardId = generateId();
      cards.set(cardId, { ...card, id: cardId });
      const url = `${buildProjectPreviewPrefix(card.projectId)}__card/${cardId}`;
      return {
        url,
        dispose() {
          cards.delete(cardId);
        },
      };
    },
    async readPreviewResource(
      projectId: string,
      relPath: string,
      options?: { range?: string | null; ifNoneMatch?: string | null },
    ): Promise<PreviewResourceResult> {
      const res = await readPreview(projectId, relPath, options);
      return {
        status: res.status,
        contentType: res.contentType,
        body: res.body,
        headers: res.headers,
      };
    },
  };
}
