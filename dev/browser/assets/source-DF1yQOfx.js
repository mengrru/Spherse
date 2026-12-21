const s="data-spherse-sdk",a="__spherse-sdk.js";function i(e,t,r){return e.includes(r)?e:/<head[^>]*>/i.test(e)?e.replace(/<head[^>]*>/i,n=>`${n}${t}`):/<html[^>]*>/i.test(e)?e.replace(/<html[^>]*>/i,n=>`${n}<head>${t}</head>`):`${t}${e}`}const o=`"use strict";
(() => {
  // src/meta.ts
  var SDK_VERSION = "1";

  // src/runtime/messaging.ts
  var pending = {};
  var DEFAULT_TIMEOUT = 1e4;
  function genId() {
    return "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
  function postAction(action, params, requestId) {
    const msg = {
      type: "spherse:action",
      action,
      params: params != null ? params : {},
      sdk: SDK_VERSION
    };
    if (requestId) msg.requestId = requestId;
    window.parent.postMessage(msg, "*");
  }
  function call(action, params, timeoutMs = DEFAULT_TIMEOUT) {
    return new Promise((resolve, reject) => {
      const id = genId();
      const timer = setTimeout(() => {
        if (!pending[id]) return;
        delete pending[id];
        reject(new Error("spherse:timeout"));
      }, timeoutMs);
      pending[id] = (ok, data2) => {
        var _a;
        clearTimeout(timer);
        delete pending[id];
        if (ok) resolve(data2);
        else reject(new Error((_a = data2 == null ? void 0 : data2.error) != null ? _a : "spherse:error"));
      };
      postAction(action, params, id);
    });
  }
  function fire(action, params) {
    postAction(action, params, null);
  }
  function installResponseListener() {
    window.addEventListener("message", (event) => {
      if (event.source !== window.parent) return;
      const data2 = event.data;
      if (!data2 || data2.type !== "spherse:response") return;
      const resolver = pending[data2.requestId];
      if (resolver) resolver(data2.ok, data2.data);
    });
  }

  // src/runtime/context.ts
  var runtime = null;
  var waiters = [];
  function applyRuntime(message) {
    if (!message.sessionId) return;
    runtime = {
      sessionId: message.sessionId,
      agentId: message.agentId,
      projectId: message.projectId
    };
    try {
      window.__SPHERSE__ = runtime;
    } catch {
    }
    const pending2 = waiters;
    waiters = [];
    for (const resolve of pending2) resolve(runtime);
  }
  function seedFromInjectedGlobal() {
    try {
      const injected = window.__SPHERSE__;
      if (injected && injected.sessionId) runtime = injected;
    } catch {
    }
  }
  function installRuntimeListener() {
    window.addEventListener("message", (event) => {
      if (event.source !== window.parent) return;
      const data2 = event.data;
      if (data2 && data2.type === "spherse:runtime") applyRuntime(data2);
    });
  }
  function getRuntime() {
    return new Promise((resolve) => {
      if (runtime) resolve(runtime);
      else waiters.push(resolve);
    });
  }
  function peekRuntime() {
    return runtime;
  }

  // src/runtime/host.ts
  var cachedHost = null;
  var hostRevision = 0;
  var inFlightHost = null;
  function applyHostUpdate(info) {
    hostRevision += 1;
    cachedHost = info;
  }
  function peekHost() {
    return cachedHost;
  }
  function getHost() {
    if (inFlightHost) return inFlightHost;
    const startRevision = hostRevision;
    const request = call("host.get", {}).then((info) => {
      if (hostRevision === startRevision) {
        cachedHost = info;
        return info;
      }
      return cachedHost != null ? cachedHost : info;
    });
    inFlightHost = request;
    const clear = () => {
      if (inFlightHost === request) inFlightHost = null;
    };
    request.then(clear, clear);
    return request;
  }

  // src/runtime/actions.ts
  var UPLOAD_TIMEOUT_MS = 6e4;
  var DOWNLOAD_TIMEOUT_MS = 6e4;
  var CONFIRM_TIMEOUT_MS = 3e5;
  var asPath = (value) => typeof value === "string" ? { path: value } : value;
  var asUrl = (value) => typeof value === "string" ? { url: value } : value;
  var asSession = (value) => typeof value === "string" ? { sessionId: value } : value;
  var clipboard = {
    writeText: (text) => call("clipboard.writeText", { text })
  };
  var ui = {
    confirm: (params) => call("ui.confirm", params, CONFIRM_TIMEOUT_MS)
  };
  var actions = {
    createSession: (params) => call("createSession", params),
    sendMessage: (params) => call("sendMessage", params),
    uploadFile: (params) => call("uploadFile", params, UPLOAD_TIMEOUT_MS),
    download: (params) => call("downloadFile", params, DOWNLOAD_TIMEOUT_MS),
    openFile: (value) => fire("openFile", asPath(value)),
    openExternalLink: (value) => fire("openExternalLink", asUrl(value)),
    openSession: (value) => fire("openSession", asSession(value)),
    floatSession: (value) => fire("floatSession", asSession(value)),
    unfloatSession: () => fire("unfloatSession", {}),
    floatContent: (value) => fire("floatContent", asPath(value)),
    unfloatContent: (value) => fire("unfloatContent", asPath(value)),
    splitContent: (value) => fire("splitContent", asPath(value)),
    unsplitContent: () => fire("unsplitContent", {}),
    emitAgentTriggerEvent: (params) => fire("emitAgentTriggerEvent", params),
    toast: (params) => fire("showToast", params)
  };

  // src/runtime/data.ts
  var data = {
    get: (params) => call("data.get", params),
    set: (params) => call("data.set", params),
    delete: (params) => call("data.delete", params),
    keys: (params) => call("data.keys", params),
    entries: (params) => call("data.entries", params),
    mutate: (params) => call("data.mutate", params),
    query: (params) => call("data.query", params)
  };

  // src/runtime/api.ts
  function apiCall(op, args = {}) {
    return call("api.call", { op, args });
  }
  var api = {
    call: apiCall,
    agents: {
      list: () => apiCall("agents.list"),
      get: (id) => apiCall("agents.get", { id })
    },
    sessions: {
      list: (agentId) => apiCall("sessions.list", { agentId }),
      listProject: (opts) => apiCall("sessions.listProject", opts ? { ...opts } : {}),
      get: (agentId, id) => apiCall("sessions.get", { agentId, id }),
      messages: (agentId, id) => apiCall("sessions.messages", { agentId, id }),
      messagesPage: (agentId, id, opts) => apiCall("sessions.messagesPage", { agentId, id, ...opts != null ? opts : {} }),
      status: (agentId, id) => apiCall("sessions.status", { agentId, id }),
      search: (q, opts) => apiCall("sessions.search", { q, ...opts != null ? opts : {} })
    },
    content: {
      get: (filePath) => apiCall("content.get", { path: filePath }),
      listDir: (dirPath) => apiCall("content.listDir", { path: dirPath }),
      stat: (filePath) => apiCall("content.stat", { path: filePath })
    },
    fileTree: () => apiCall("fileTree")
  };

  // src/runtime/fetch-proxy.ts
  var NULL_BODY_STATUSES = /* @__PURE__ */ new Set([101, 204, 205, 304]);
  var DEFAULT_TIMEOUT2 = 15e3;
  function genId2() {
    return "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
  function isRelativeRequestUrl(raw) {
    if (!raw) return false;
    if (raw.startsWith("//")) return false;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) return false;
    return true;
  }
  function resolveRelativePath(input, baseDir) {
    const cleanInput = input.split("#", 1)[0].split("?", 1)[0];
    if (!cleanInput) return null;
    const normalizedBase = baseDir.replace(/^\\/+/, "").replace(/\\/+$/, "");
    const baseUrl = normalizedBase ? "https://spherse.invalid/" + normalizedBase + "/" : "https://spherse.invalid/";
    let resolved;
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
      if (decoded.some((segment) => segment === "." || segment === ".." || segment.includes("/") || segment.includes("\\\\"))) {
        return null;
      }
      return decoded.join("/");
    } catch {
      return null;
    }
  }
  function getFetchProxyBaseDir() {
    const cfg = window.__SPHERSE_FETCH_PROXY__;
    if (!cfg) return null;
    if (typeof cfg === "object" && typeof cfg.baseDir === "string") {
      return cfg.baseDir;
    }
    return "";
  }
  function installFetchProxy() {
    var _a;
    const cfg = window.__SPHERSE_FETCH_PROXY__;
    if (!cfg) return;
    if (typeof window.fetch !== "function") return;
    const nativeFetch = window.fetch.bind(window);
    const baseDir = (_a = getFetchProxyBaseDir()) != null ? _a : "";
    const pending2 = /* @__PURE__ */ new Map();
    window.addEventListener("message", (event) => {
      if (event.source !== window.parent) return;
      const data2 = event.data;
      if (!data2 || data2.type !== "spherse:preview-fetch-response" || typeof data2.requestId !== "string") {
        return;
      }
      const resolver = pending2.get(data2.requestId);
      if (!resolver) return;
      pending2.delete(data2.requestId);
      resolver(data2);
    });
    window.fetch = function patchedFetch(input, init) {
      var _a2, _b;
      let rawUrl;
      let method = init == null ? void 0 : init.method;
      let rangeHeader = null;
      if (typeof input === "string") {
        rawUrl = input;
      } else if (input instanceof URL) {
        rawUrl = input.href;
      } else if (input && typeof input === "object" && "url" in input) {
        rawUrl = input.url;
        method = method != null ? method : input.method;
        try {
          rangeHeader = (_b = (_a2 = input.headers) == null ? void 0 : _a2.get("range")) != null ? _b : null;
        } catch {
          rangeHeader = null;
        }
      } else {
        return nativeFetch(input, init);
      }
      if ((init == null ? void 0 : init.headers) && !rangeHeader) {
        try {
          rangeHeader = new Headers(init.headers).get("range");
        } catch {
          rangeHeader = null;
        }
      }
      if (!isRelativeRequestUrl(rawUrl)) {
        return nativeFetch(input, init);
      }
      const upperMethod = (method != null ? method : "GET").toUpperCase();
      if (upperMethod !== "GET" && upperMethod !== "HEAD") {
        return Promise.reject(new TypeError("Preview fetch proxy only supports GET/HEAD"));
      }
      const relPath = resolveRelativePath(rawUrl, baseDir);
      if (!relPath) {
        return Promise.reject(new TypeError("Invalid relative preview path: " + rawUrl));
      }
      return new Promise((resolve, reject) => {
        const requestId = genId2();
        const timer = setTimeout(() => {
          if (!pending2.has(requestId)) return;
          pending2.delete(requestId);
          reject(new TypeError("spherse:preview-fetch-timeout"));
        }, DEFAULT_TIMEOUT2);
        pending2.set(requestId, (msg) => {
          var _a3, _b2;
          clearTimeout(timer);
          if (!msg.ok && msg.error) {
            reject(new TypeError(msg.error));
            return;
          }
          const status = typeof msg.status === "number" ? msg.status : 500;
          const headers = new Headers((_a3 = msg.headers) != null ? _a3 : {});
          const responseBody = NULL_BODY_STATUSES.has(status) || upperMethod === "HEAD" ? null : (_b2 = msg.body) != null ? _b2 : new ArrayBuffer(0);
          resolve(new Response(responseBody, { status, headers }));
        });
        window.parent.postMessage(
          {
            type: "spherse:preview-fetch",
            requestId,
            path: rawUrl,
            range: rangeHeader
          },
          "*"
        );
      });
    };
  }

  // src/runtime/events.ts
  var subscriptions = /* @__PURE__ */ new Map();
  function isProtectedMetaSegments(segments) {
    return segments.length > 0 && segments[0].toLowerCase() === ".spherse";
  }
  function decodeSegment(raw) {
    try {
      const decoded = decodeURIComponent(raw);
      if (decoded.includes("/") || decoded.includes("\\\\")) return null;
      return decoded;
    } catch {
      return null;
    }
  }
  function extractBaseDirSegments(baseUri) {
    if (baseUri === "about:srcdoc") {
      const proxyBaseDir = getFetchProxyBaseDir();
      if (proxyBaseDir === null) return null;
      const normalized = proxyBaseDir.replace(/\\\\/g, "/");
      const stack = [];
      for (const seg of normalized.split("/")) {
        if (!seg || seg === ".") continue;
        if (seg === "..") {
          if (stack.length === 0) return null;
          stack.pop();
          continue;
        }
        stack.push(seg);
      }
      return stack;
    }
    let parsed;
    try {
      parsed = new URL(baseUri);
    } catch {
      return null;
    }
    const pathname = parsed.pathname;
    const rawSegments = pathname.split("/").filter(Boolean);
    const previewIndex = rawSegments.lastIndexOf("preview");
    if (previewIndex < 0) return null;
    let projectSegments = rawSegments.slice(previewIndex + 1);
    if (projectSegments[0] === "__auth" || projectSegments[0] === "__ticket") {
      if (projectSegments.length < 2) return null;
      projectSegments = projectSegments.slice(2);
    }
    const isDir = pathname.endsWith("/");
    const dirSegments = isDir ? projectSegments : projectSegments.slice(0, -1);
    const decoded = [];
    for (const seg of dirSegments) {
      const d = decodeSegment(seg);
      if (d === null || d === "." || d === "..") return null;
      decoded.push(d);
    }
    return decoded;
  }
  function resolveProjectTarget(input, baseUri, options) {
    if (input.includes("\\\\") || input.startsWith("/") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(input)) {
      return null;
    }
    const cleanInput = input.split("#", 1)[0].split("?", 1)[0];
    if (cleanInput === "") {
      return options.allowEmpty ? "" : null;
    }
    const isDotRelative = cleanInput === "." || cleanInput === ".." || cleanInput.startsWith("./") || cleanInput.startsWith("../");
    const stack = [];
    if (isDotRelative) {
      const base = extractBaseDirSegments(baseUri);
      if (base === null) return null;
      stack.push(...base);
    }
    for (const rawSeg of cleanInput.split("/")) {
      if (!rawSeg || rawSeg === ".") continue;
      const seg = isDotRelative ? decodeSegment(rawSeg) : rawSeg;
      if (seg === null) return null;
      if (!seg || seg === ".") continue;
      if (seg === "..") {
        if (stack.length === 0) return null;
        stack.pop();
        continue;
      }
      if (seg.includes("/") || seg.includes("\\\\")) return null;
      stack.push(seg);
    }
    if (isProtectedMetaSegments(stack)) return null;
    if (stack.length === 0) return options.allowEmpty ? "" : null;
    return stack.join("/");
  }
  function resolveEventPath(input, baseUri) {
    return resolveProjectTarget(input, baseUri, { allowEmpty: false });
  }
  function resolveEventPrefix(input, baseUri) {
    return resolveProjectTarget(input, baseUri, { allowEmpty: true });
  }
  function genId3() {
    return "e" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
  function postControl(type, subscriptionId, subscription) {
    window.parent.postMessage(
      {
        type,
        subscriptionId,
        event: subscription == null ? void 0 : subscription.event,
        filter: (subscription == null ? void 0 : subscription.event) === "file:update" ? subscription.filter : void 0,
        sdk: SDK_VERSION
      },
      "*"
    );
  }
  function registerSubscription(subscription) {
    const subscriptionId = genId3();
    subscriptions.set(subscriptionId, subscription);
    postControl("spherse:event-subscribe", subscriptionId, subscription);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      subscriptions.delete(subscriptionId);
      postControl("spherse:event-unsubscribe", subscriptionId);
    };
  }
  function on(event, filterOrHandler, maybeHandler) {
    if (event === "file:update") {
      const filter = filterOrHandler;
      if (!filter || typeof filter !== "object") {
        throw new Error("spherse:invalid_event_filter");
      }
      const hasPath = filter.path !== void 0;
      const hasPrefix = filter.prefix !== void 0;
      if (hasPath === hasPrefix) {
        throw new Error("spherse:invalid_event_filter");
      }
      if (typeof maybeHandler !== "function") throw new Error("spherse:invalid_event_handler");
      if (hasPath) {
        if (typeof filter.path !== "string" || !filter.path.trim()) {
          throw new Error("spherse:invalid_event_filter");
        }
        const path = resolveEventPath(filter.path, document.baseURI);
        if (!path) throw new Error("spherse:invalid_event_filter");
        return registerSubscription({
          event,
          filter: { path },
          handler: maybeHandler
        });
      }
      if (typeof filter.prefix !== "string") {
        throw new Error("spherse:invalid_event_filter");
      }
      const prefix = resolveEventPrefix(filter.prefix, document.baseURI);
      if (prefix === null) throw new Error("spherse:invalid_event_filter");
      return registerSubscription({
        event,
        filter: { prefix },
        handler: maybeHandler
      });
    }
    if (event === "navigate" || event === "host:change" || event === "session:update" || event === "agent:update") {
      if (typeof filterOrHandler !== "function") throw new Error("spherse:invalid_event_handler");
      if (event === "navigate") {
        return registerSubscription({
          event,
          handler: filterOrHandler
        });
      }
      if (event === "host:change") {
        return registerSubscription({
          event,
          handler: filterOrHandler
        });
      }
      if (event === "session:update") {
        return registerSubscription({
          event,
          handler: filterOrHandler
        });
      }
      return registerSubscription({
        event,
        handler: filterOrHandler
      });
    }
    throw new Error("spherse:unsupported_event");
  }
  function installEventListener() {
    window.addEventListener("message", (event) => {
      if (event.source !== window.parent) return;
      const data2 = event.data;
      if (!data2 || data2.type !== "spherse:event" || data2.event !== "file:update" && data2.event !== "navigate" && data2.event !== "host:change" && data2.event !== "session:update" && data2.event !== "agent:update") {
        return;
      }
      const subscription = subscriptions.get(data2.subscriptionId);
      if (!subscription) return;
      if (subscription.event !== data2.event) return;
      if (data2.event === "host:change") {
        applyHostUpdate(data2.payload);
      }
      const handler = subscription.handler;
      try {
        void Promise.resolve(handler(data2.payload)).catch(() => void 0);
      } catch {
        return;
      }
    });
    window.addEventListener("pagehide", () => {
      for (const [subscriptionId] of subscriptions) {
        postControl("spherse:event-unsubscribe", subscriptionId);
      }
      subscriptions.clear();
    });
  }
  var events = { on };

  // src/runtime/index.ts
  if (!window.__SPHERSE_SDK__) {
    window.__SPHERSE_SDK__ = true;
    installResponseListener();
    installRuntimeListener();
    installEventListener();
    installFetchProxy();
    seedFromInjectedGlobal();
    const spherse = {
      version: SDK_VERSION,
      call,
      fire,
      getRuntime,
      get runtime() {
        return peekRuntime();
      },
      getHost,
      get host() {
        return peekHost();
      },
      ...actions,
      clipboard,
      ui,
      data,
      api,
      events
    };
    window.spherse = spherse;
    if (!window.Spherse) window.Spherse = spherse;
  }
})();
`;export{a as S,s as a,o as b,i};
