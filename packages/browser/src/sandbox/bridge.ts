declare const __SPHERSE_SANDBOX_ALLOWED_HOST_ORIGINS__: string;

(function bootstrapSandboxBridge() {
  if (window.parent === window) return;

  const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const hostId = hashParams.get("hostId") ?? "";
  if (!hostId || !/^[a-zA-Z0-9_-]{8,128}$/.test(hostId)) return;

  const allowedOriginsRaw =
    typeof __SPHERSE_SANDBOX_ALLOWED_HOST_ORIGINS__ === "string"
      ? __SPHERSE_SANDBOX_ALLOWED_HOST_ORIGINS__.trim()
      : "";
  const allowedHostOrigins = allowedOriginsRaw
    ? new Set(
        allowedOriginsRaw
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
      )
    : null;

  let lockedHostOrigin: string | null = null;
  let activeRegistration: ServiceWorkerRegistration | null = null;

  function isValidHostOrigin(origin: string): boolean {
    if (!origin || origin === "null") return false;
    if (!/^https?:\/\//i.test(origin)) return false;
    if (origin === window.location.origin) return false;
    if (allowedHostOrigins && !allowedHostOrigins.has(origin)) return false;
    return true;
  }

  function getActiveWorker(): ServiceWorker | null {
    return navigator.serviceWorker.controller ?? activeRegistration?.active ?? null;
  }

  async function waitForController(reg: ServiceWorkerRegistration): Promise<ServiceWorker | null> {
    if (navigator.serviceWorker.controller) return navigator.serviceWorker.controller;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        navigator.serviceWorker.removeEventListener("controllerchange", onChange);
        resolve(navigator.serviceWorker.controller ?? reg.active ?? null);
      }, 1_500);
      function onChange() {
        clearTimeout(timer);
        navigator.serviceWorker.removeEventListener("controllerchange", onChange);
        resolve(navigator.serviceWorker.controller ?? reg.active ?? null);
      }
      navigator.serviceWorker.addEventListener("controllerchange", onChange);
    });
  }

  window.addEventListener("message", (event: MessageEvent) => {
    if (event.source !== window.parent) return;
    if (!isValidHostOrigin(event.origin)) return;
    const data = event.data as { type?: unknown; hostId?: unknown; bridgeSecret?: unknown } | null;
    if (
      !data
      || data.type !== "spherse:sandbox-port"
      || data.hostId !== hostId
      || typeof data.bridgeSecret !== "string"
      || data.bridgeSecret.length < 16
    ) {
      return;
    }
    if (lockedHostOrigin && lockedHostOrigin !== event.origin) return;
    const port = event.ports[0];
    if (!port) return;
    const worker = getActiveWorker();
    if (!worker) return;

    lockedHostOrigin = event.origin;
    const ackChannel = new MessageChannel();
    const replyOrigin = lockedHostOrigin;
    const ackTimer = setTimeout(() => {
      ackChannel.port1.close();
    }, 5_000);
    ackChannel.port1.onmessage = (ackEvent: MessageEvent) => {
      clearTimeout(ackTimer);
      ackChannel.port1.close();
      const ackData = ackEvent.data as { ok?: unknown } | null;
      if (ackData && ackData.ok === true) {
        window.parent.postMessage({ type: "spherse:sandbox-port-ack", hostId }, replyOrigin);
      }
    };
    ackChannel.port1.start();
    worker.postMessage(
      { type: "spherse:sw-port", hostId, bridgeSecret: data.bridgeSecret },
      [port, ackChannel.port2],
    );
  });

  if (!("serviceWorker" in navigator) || !navigator.serviceWorker) return;

  navigator.serviceWorker.addEventListener("message", (event: MessageEvent) => {
    const data = event.data as { type?: unknown; hostId?: unknown } | null;
    if (!data || data.type !== "spherse:sw-need-port" || data.hostId !== hostId) return;
    if (!lockedHostOrigin) return;
    window.parent.postMessage({ type: "spherse:sandbox-need-port", hostId }, lockedHostOrigin);
  });

  void (async () => {
    try {
      const reg = await navigator.serviceWorker.register("./sandbox-sw.js", { scope: "./" });
      activeRegistration = await navigator.serviceWorker.ready;
      const worker = await waitForController(activeRegistration ?? reg);
      if (!worker) return;
      window.parent.postMessage({ type: "spherse:sandbox-bridge-ready", hostId }, "*");
    } catch {
      return;
    }
  })();
})();
