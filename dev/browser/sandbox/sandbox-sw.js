(() => {
  const REQUEST_TIMEOUT_MS = 15e3;
  const PORT_WAIT_TIMEOUT_MS = 5e3;
  const NULL_BODY_STATUSES = /* @__PURE__ */ new Set([101, 204, 205, 304]);
  const swScope = self;
  const portsByHostId = /* @__PURE__ */ new Map();
  const secretsByHostId = /* @__PURE__ */ new Map();
  const pendingRequests = /* @__PURE__ */ new Map();
  const pendingPortWaiters = /* @__PURE__ */ new Map();
  const pendingPortPromises = /* @__PURE__ */ new Map();
  let reqCounter = 0;
  function expectedBridgeUrl(hostId) {
    const base = new URL("bridge.html", swScope.registration.scope).href;
    return `${base}#hostId=${encodeURIComponent(hostId)}`;
  }
  function nextRequestId() {
    reqCounter += 1;
    return `r${Date.now().toString(36)}_${reqCounter}`;
  }
  function attachPortListeners(hostId, port) {
    port.onmessage = (ev) => {
      const data = ev.data;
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
  function resolvePortWaiters(hostId, port) {
    const waiters = pendingPortWaiters.get(hostId);
    if (!waiters) return;
    pendingPortWaiters.delete(hostId);
    for (const resolve of waiters) resolve(port);
  }
  async function handleIncomingPort(hostId, bridgeSecret, port, clientId, ackPort) {
    const replyAck = (ok) => {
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
  async function requestPortFromBridge(hostId) {
    const existingEntry = portsByHostId.get(hostId);
    if (existingEntry) return existingEntry.port;
    const inflight = pendingPortPromises.get(hostId);
    if (inflight) return inflight;
    const promise = (async () => {
      const allClients = await swScope.clients.matchAll({
        type: "window",
        includeUncontrolled: true
      });
      const targetUrl = expectedBridgeUrl(hostId);
      const bridgeClient = allClients.find((client) => client.url === targetUrl);
      if (!bridgeClient) return null;
      const portPromise = new Promise((resolve) => {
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
        function onPort(port) {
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
  function parseSandboxUrl(urlStr) {
    let url;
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
    let projectId;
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
  function sendPortRequest(port, payload) {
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
  async function handleSandboxFetch(request, parsed) {
    const port = await requestPortFromBridge(parsed.hostId);
    if (!port) {
      return new Response("Sandbox host disconnected", {
        status: 503,
        headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" }
      });
    }
    try {
      const res = await sendPortRequest(port, {
        kind: parsed.kind,
        projectId: parsed.projectId,
        cardId: parsed.cardId,
        relPath: parsed.relPath,
        range: request.headers.get("range"),
        ifNoneMatch: request.headers.get("if-none-match")
      });
      const status = typeof res.status === "number" ? res.status : 500;
      const body = NULL_BODY_STATUSES.has(status) ? null : res.body;
      return new Response(body, { status, headers: res.headers });
    } catch {
      if (portsByHostId.get(parsed.hostId)?.port === port) {
        portsByHostId.delete(parsed.hostId);
      }
      return new Response("Sandbox preview unavailable", {
        status: 502,
        headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" }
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
    const data = event.data;
    if (!data || data.type !== "spherse:sw-port" || typeof data.hostId !== "string" || typeof data.bridgeSecret !== "string" || data.bridgeSecret.length < 16) {
      return;
    }
    const port = event.ports[0];
    const ackPort = event.ports[1];
    if (!port) return;
    const source = event.source;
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
})();
