interface HostPortEntry {
  port: MessagePort;
  clientId: string;
}

interface PendingRequest {
  resolve: (res: PortResponseMessage) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PortResponseMessage {
  id: string;
  status: number;
  headers: Record<string, string>;
  body: ArrayBuffer;
}

const REQUEST_TIMEOUT_MS = 15_000;
const PORT_WAIT_TIMEOUT_MS = 5_000;
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

const swScope = self as unknown as ServiceWorkerGlobalScope;
const portsByHostId = new Map<string, HostPortEntry>();
const secretsByHostId = new Map<string, string>();
const pendingRequests = new Map<string, PendingRequest>();
const pendingPortWaiters = new Map<string, Array<(port: MessagePort | null) => void>>();
const pendingPortPromises = new Map<string, Promise<MessagePort | null>>();

let reqCounter = 0;

function expectedBridgeUrl(hostId: string): string {
  const base = new URL("bridge.html", swScope.registration.scope).href;
  return `${base}#hostId=${encodeURIComponent(hostId)}`;
}

function nextRequestId(): string {
  reqCounter += 1;
  return `r${Date.now().toString(36)}_${reqCounter}`;
}

function attachPortListeners(hostId: string, port: MessagePort): void {
  port.onmessage = (ev: MessageEvent) => {
    const data = ev.data as PortResponseMessage | null;
    if (!data || typeof data.id !== "string") return;
    const pending = pendingRequests.get(data.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingRequests.delete(data.id);
    pending.resolve(data);
  };
  port.onmessageerror = () => {
    if (portsByHostId.get(hostId)?.port === port) {
      portsByHostId.delete(hostId);
    }
  };
  port.start();
}

function resolvePortWaiters(hostId: string, port: MessagePort | null): void {
  const waiters = pendingPortWaiters.get(hostId);
  if (!waiters) return;
  pendingPortWaiters.delete(hostId);
  for (const resolve of waiters) resolve(port);
}

async function handleIncomingPort(
  hostId: string,
  bridgeSecret: string,
  port: MessagePort,
  clientId: string,
  ackPort?: MessagePort,
): Promise<void> {
  const replyAck = (ok: boolean) => {
    if (!ackPort) return;
    try {
      ackPort.postMessage({ ok });
      ackPort.close();
    } catch {
      return;
    }
  };

  const knownSecret = secretsByHostId.get(hostId);
  if (knownSecret && knownSecret !== bridgeSecret) {
    port.close();
    replyAck(false);
    return;
  }

  const existing = portsByHostId.get(hostId);
  if (existing && existing.clientId !== clientId && !knownSecret) {
    const stillAlive = await swScope.clients.get(existing.clientId);
    if (stillAlive) {
      port.close();
      replyAck(false);
      return;
    }
  }

  if (!knownSecret) {
    secretsByHostId.set(hostId, bridgeSecret);
  }
  portsByHostId.set(hostId, { port, clientId });
  attachPortListeners(hostId, port);
  resolvePortWaiters(hostId, port);
  replyAck(true);
}

async function requestPortFromBridge(hostId: string): Promise<MessagePort | null> {
  const existingEntry = portsByHostId.get(hostId);
  if (existingEntry) return existingEntry.port;

  const inflight = pendingPortPromises.get(hostId);
  if (inflight) return inflight;

  const promise = (async () => {
    const allClients = await swScope.clients.matchAll({
      type: "window",
      includeUncontrolled: true,
    });
    const targetUrl = expectedBridgeUrl(hostId);
    const bridgeClient = allClients.find((client) => client.url === targetUrl);
    if (!bridgeClient) return null;

    const portPromise = new Promise<MessagePort | null>((resolve) => {
      const list = pendingPortWaiters.get(hostId) ?? [];
      const timer = setTimeout(() => {
        const cur = pendingPortWaiters.get(hostId);
        if (cur) {
          const next = cur.filter((fn) => fn !== onPort);
          if (next.length === 0) pendingPortWaiters.delete(hostId);
          else pendingPortWaiters.set(hostId, next);
        }
        resolve(null);
      }, PORT_WAIT_TIMEOUT_MS);
      function onPort(port: MessagePort | null) {
        clearTimeout(timer);
        resolve(port);
      }
      list.push(onPort);
      pendingPortWaiters.set(hostId, list);
    });

    bridgeClient.postMessage({ type: "spherse:sw-need-port", hostId });
    return portPromise;
  })().finally(() => {
    pendingPortPromises.delete(hostId);
  });

  pendingPortPromises.set(hostId, promise);
  return promise;
}

interface ParsedSandboxPreview {
  hostId: string;
  projectId: string;
  kind: "card" | "file";
  cardId?: string;
  relPath?: string;
}

function parseSandboxUrl(urlStr: string): ParsedSandboxPreview | null {
  let url: URL;
  try {
    url = new URL(urlStr);
  } catch {
    return null;
  }
  if (url.origin !== swScope.location.origin) return null;

  const scopePath = new URL(swScope.registration.scope).pathname;
  const normalizedScope = scopePath.endsWith("/") ? scopePath : `${scopePath}/`;
  if (!url.pathname.startsWith(normalizedScope)) return null;
  const withinScope = url.pathname.slice(normalizedScope.length);

  const match = /^__host\/([^/]+)\/api\/projects\/([^/]+)\/preview\/(.*)$/.exec(withinScope);
  if (!match) return null;
  const hostId = match[1];
  const rawProjectId = match[2];
  const tail = match[3];
  if (!hostId || !rawProjectId) return null;

  let projectId: string;
  try {
    projectId = decodeURIComponent(rawProjectId);
  } catch {
    return null;
  }

  const cardMatch = /^__card\/([^/]+)$/.exec(tail);
  if (cardMatch) {
    return { hostId, projectId, kind: "card", cardId: cardMatch[1] };
  }
  return { hostId, projectId, kind: "file", relPath: tail };
}

function sendPortRequest(
  port: MessagePort,
  payload: Record<string, unknown>,
): Promise<PortResponseMessage> {
  const id = nextRequestId();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(id);
      reject(new Error("sandbox request timeout"));
    }, REQUEST_TIMEOUT_MS);
    pendingRequests.set(id, { resolve, reject, timer });
    port.postMessage({ ...payload, id });
  });
}

async function handleSandboxFetch(request: Request, parsed: ParsedSandboxPreview): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: {
        Allow: "GET, HEAD",
        "Content-Type": "text/plain; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  const isHead = request.method === "HEAD";
  const port = await requestPortFromBridge(parsed.hostId);
  if (!port) {
    return new Response(isHead ? null : "Sandbox host disconnected", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" },
    });
  }

  try {
    const res = await sendPortRequest(port, {
      kind: parsed.kind,
      projectId: parsed.projectId,
      cardId: parsed.cardId,
      relPath: parsed.relPath,
      range: request.headers.get("range"),
      ifNoneMatch: request.headers.get("if-none-match"),
      ...(isHead ? { head: true } : {}),
    });
    const status = typeof res.status === "number" ? res.status : 500;
    const body = isHead || NULL_BODY_STATUSES.has(status) ? null : res.body;
    return new Response(body, { status, headers: res.headers });
  } catch {
    if (portsByHostId.get(parsed.hostId)?.port === port) {
      portsByHostId.delete(parsed.hostId);
    }
    return new Response(isHead ? null : "Sandbox preview unavailable", {
      status: 502,
      headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" },
    });
  }
}

swScope.addEventListener("install", () => {
  void swScope.skipWaiting();
});

swScope.addEventListener("activate", (event) => {
  event.waitUntil(swScope.clients.claim());
});

swScope.addEventListener("message", (event) => {
  const data = event.data as { type?: unknown; hostId?: unknown; bridgeSecret?: unknown } | null;
  if (
    !data
    || data.type !== "spherse:sw-port"
    || typeof data.hostId !== "string"
    || typeof data.bridgeSecret !== "string"
    || data.bridgeSecret.length < 16
  ) {
    return;
  }
  const port = event.ports[0];
  const ackPort = event.ports[1];
  if (!port) return;
  const source = event.source as Client | null;
  const clientId = source && "id" in source ? source.id : "";
  const clientUrl = source && "url" in source ? source.url : "";
  if (!clientId || clientUrl !== expectedBridgeUrl(data.hostId)) {
    port.close();
    if (ackPort) {
      try {
        ackPort.postMessage({ ok: false });
        ackPort.close();
      } catch {
        return;
      }
    }
    return;
  }
  event.waitUntil(handleIncomingPort(data.hostId, data.bridgeSecret, port, clientId, ackPort));
});

swScope.addEventListener("fetch", (event) => {
  const parsed = parseSandboxUrl(event.request.url);
  if (!parsed) return;
  event.respondWith(handleSandboxFetch(event.request, parsed));
});

export {};
