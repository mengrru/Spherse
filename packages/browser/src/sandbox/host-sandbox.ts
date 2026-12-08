import type {
  PreviewResourceResult,
  PreviewSandboxHostApi,
  SandboxCardDescriptor,
} from "@spherse/app/host-bridge";
import { resolveSandboxConfig, type ResolvedSandboxConfig } from "./config.js";
import { readOpfsPreviewResource } from "./opfs-preview.js";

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
  configOverride?: ResolvedSandboxConfig | null,
): PreviewSandboxHostApi {
  const config = configOverride !== undefined ? configOverride : resolveSandboxConfig();
  const hostId = generateId();
  const cards = new Map<string, StoredCard>();

  let degraded = config === null;
  let readyPromise: Promise<boolean> | null = null;
  let bridgeIframe: HTMLIFrameElement | null = null;
  let activePort: MessagePort | null = null;

  function buildProjectPreviewPrefix(projectId: string): string {
    if (!config) return "";
    return `${config.sandboxBaseUrl}__host/${hostId}/api/projects/${encodeURIComponent(projectId)}/preview/`;
  }

  function bindHostPort(port: MessagePort): void {
    if (activePort) {
      try {
        activePort.close();
      } catch {
        /* ignore */
      }
    }
    activePort = port;
    port.onmessage = (event: MessageEvent) => {
      const req = event.data as PortRequestMessage | null;
      if (!req || typeof req.id !== "string" || typeof req.projectId !== "string") return;

      void (async () => {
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

        const res = await readOpfsPreviewResource(req.projectId, req.relPath ?? "", {
          range: req.range ?? null,
          ifNoneMatch: req.ifNoneMatch ?? null,
        });
        const transferableBody = res.body.slice(0);
        port.postMessage(
          {
            id: req.id,
            status: res.status,
            headers: res.headers,
            body: transferableBody,
          },
          [transferableBody],
        );
      })();
    };
    port.start();
  }

  function sendFreshPortToBridge(): void {
    if (!config || !bridgeIframe?.contentWindow) return;
    const channel = new MessageChannel();
    bindHostPort(channel.port1);
    bridgeIframe.contentWindow.postMessage(
      { type: "spherse:sandbox-port", hostId },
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
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!ok) {
          degraded = true;
          bridgeIframe?.remove();
          bridgeIframe = null;
        }
        resolve(ok);
      };

      const timer = setTimeout(() => finish(false), BRIDGE_READY_TIMEOUT_MS);

      const onMessage = (event: MessageEvent) => {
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
      const res = await readOpfsPreviewResource(projectId, relPath, options);
      return {
        status: res.status,
        contentType: res.contentType,
        body: res.body,
        headers: res.headers,
      };
    },
  };
}
