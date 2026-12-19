const $="data-spherse-sdk",A="__spherse-sdk.js";function X(e,t,r){return e.includes(r)?e:/<head[^>]*>/i.test(e)?e.replace(/<head[^>]*>/i,n=>`${n}${t}`):/<html[^>]*>/i.test(e)?e.replace(/<html[^>]*>/i,n=>`${n}<head>${t}</head>`):`${t}${e}`}const Y=`"use strict";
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
`;class _e extends Error{constructor(t){super(t),this.name="ValidationError"}}class h extends Error{constructor(t){super(t),this.name="AccessDeniedError"}}class Ee extends Error{constructor(t){super(t),this.name="ConflictError"}}function S(e){if(typeof e!="string")throw new TypeError(`Path must be a string. Received ${JSON.stringify(e)}`)}function Z(e){return S(e),e.length>0&&e.charCodeAt(0)===47}function F(e){if(S(e),e.length===0)return".";const t=e.charCodeAt(0)===47,r=e.charCodeAt(e.length-1)===47,n=[];for(const i of e.split("/"))if(!(i===""||i===".")){if(i===".."){n.length>0&&n[n.length-1]!==".."?n.pop():t||n.push("..");continue}n.push(i)}let s=n.join("/");return t&&(s=`/${s}`),r&&s.length>0&&s.charCodeAt(s.length-1)!==47&&(s+="/"),s.length===0?t?"/":".":s}function R(...e){let t="";for(const n of e)S(n),n.length!==0&&(n.charCodeAt(0)===47?t=n:t=t.length>0?`${t}/${n}`:n);const r=F(t);return r==="."||r==="./"?"/":r.charCodeAt(0)===47?r:`/${r}`}function L(e,t){S(e),S(t);const r=R(e),n=R(t);if(r===n)return"";const s=r.split("/").filter(a=>a.length>0),i=n.split("/").filter(a=>a.length>0);let o=0;for(;o<s.length&&o<i.length&&s[o]===i[o];)o+=1;const l=[];for(let a=o;a<s.length;a+=1)l.push("..");return l.push(...i.slice(o)),l.length>0?l.join("/"):"."}const c=".spherse",N={rootIndex:"AGENTS.md",projectConfig:`${c}/project.yaml`,projectTheme:`${c}/theme.css`,generatedImages:`${c}/generated-images/**`,attachments:`${c}/attachments/**`,skills:`${c}/skills/**`,agentsRoot:`${c}/agents`,agentProfile:`${c}/agents/*/profile.md`,agentTheme:`${c}/agents/*/theme.css`,agentMcp:`${c}/agents/*/mcp.json`,agentMemory:`${c}/agents/*/memory/**`,agentSessions:[`${c}/agents/*/sessions/**`,`${c}/agents/*/sessions.migrating/**`,`${c}/agents/*/sessions.db*`],agentSkills:`${c}/agents/*/skills/**`,agentAssets:`${c}/agents/*/assets/**`,agentTriggers:`${c}/agents/*/triggers/index.yml`,agentTriggerLogs:`${c}/agents/*/triggers/logs.jsonl`,toolOutputs:[`${c}/tmp`,`${c}/tmp/tool-outputs/**`],spherseMetaDir:c,spherseOther:`${c}/**`},J=new Set(["rootIndex"]),Q=Object.keys(N);function ee(e,t){const r=B(e);for(const n of Q){const s=N[n],i=J.has(n);if(typeof s=="string"){if(j(s,i).test(r))return n}else for(const o of s)if(j(o,i).test(r))return n}return"userFiles"}function te(e,t){return B(e),null}const H=new Map;function j(e,t=!1){const r=t?`${e}#i`:e;let n=H.get(r);if(!n){const s=e.replace(/[.+^${}()|[\]\\]/g,"\\$&").replace(/\/\*\*/g,"::SUBTREE::").replace(/\*/g,"[^/]*").replace(/::SUBTREE::/g,"(/.*)?");n=new RegExp(`^${s}$`,t?"i":void 0),H.set(r,n)}return n}function B(e){return F(e.replace(/\\/g,"/")).replace(/^\.\/+/,"")}const ne=/^[a-zA-Z]:\//;function b(e){const t=R(e);return t.length>1&&t.endsWith("/")?t.slice(0,-1):t}function re(e,t){const r=b(e),n=b(t),s=L(r,n);return s===""||!s.startsWith("..")&&!Z(s)}function se(e,t,r){const n=b(t);if(!re(e,n))throw new h(`Path traversal denied: ${r}`);return n}function ae(e,t){const r=b(R(e,t.replace(/\\/g,"/"))),n=L(e,se(e,r,t));if(ne.test(n))throw new h(`Path traversal denied: ${t}`);return n}function q(e,t){return ae(b(e),t)}const P={read:"read",write:"write",transferDest:"transfer destination",moveSource:"move source"},ie=new Set(["userFiles","rootIndex","projectTheme","generatedImages","attachments","skills","agentTheme","agentSkills","agentAssets"]),x=new Set(["userFiles","rootIndex","projectTheme","attachments","skills","agentSkills"]);function y(e,t,r,n,s,i){const o=q(e,n);for(const p of r)if(o===p||o.startsWith(`${p}/`))throw new h(`Access denied: ${P[s]} of "${n}" is blocked by denied path "${p}"`);const l=te(o);if(l){if(!(s==="read"?l.llm.read:l.llm.write))throw new h(`Access denied: ${P[s]} of "${n}" (category "${l.category}") is not permitted`);return}const a=ee(o);if(!t.has(a))throw new h(`Access denied: ${P[s]} of "${n}" (category "${a}") is not permitted`)}function oe(e,t,r,n,s,i,o){const l=(a,p,I)=>{try{return y(e,a,i,p,I,o),!0}catch(u){if(u instanceof h)return!1;throw u}};return{assertRead:a=>y(e,t,i,a,"read"),assertWrite:a=>y(e,r,i,a,"write"),assertTransferDest:a=>y(e,n,i,a,"transferDest"),assertMoveSource:a=>y(e,s,i,a,"moveSource"),canRead:a=>l(t,a,"read"),canWrite:a=>l(r,a,"write"),canTransferDest:a=>l(n,a,"transferDest"),canMoveSource:a=>l(s,a,"moveSource")}}function le(e){return oe(e,ie,x,x,x,[])}const ce=[20,40,80,160,320];function ue(e){return(e==null?void 0:e.name)==="NoModificationAllowedError"}function W(e){const t=e==null?void 0:e.name;return t==="NoModificationAllowedError"||t==="NotReadableError"}async function z(e,t=ce,r=ue){let n=0;for(;;)try{return await e()}catch(s){if(!r(s)||n>=t.length)throw s;const i=t[n++];await new Promise(o=>setTimeout(o,i))}}const g={html:"text/html",htm:"text/html",css:"text/css",js:"application/javascript",json:"application/json",png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",gif:"image/gif",svg:"image/svg+xml",ico:"image/x-icon",webp:"image/webp",woff:"font/woff",woff2:"font/woff2",ttf:"font/ttf",eot:"application/vnd.ms-fontobject",mp3:"audio/mpeg",wav:"audio/wav",ogg:"audio/ogg",oga:"audio/ogg",flac:"audio/flac",m4a:"audio/mp4",aac:"audio/aac",opus:"audio/opus",mp4:"video/mp4",m4v:"video/mp4",webm:"video/webm",mov:"video/quicktime",ogv:"video/ogg",avi:"video/x-msvideo",mkv:"video/x-matroska"},de=new Set(Object.keys(g)),pe=new TextEncoder;function fe(){return`${"/dev/browser/".split("/").filter(Boolean).join("-")}/`}let _=null,E=null;async function ge(e){return _&&_.scope===e?_.data:(E||(E=(async()=>{try{const t=await navigator.storage.getDirectory(),r=`${e}spherse-registry.json`.split("/").filter(l=>l.length>0);let n=t;for(const l of r.slice(0,-1))n=await n.getDirectoryHandle(l);const s=await n.getFileHandle(r[r.length-1]),i=await z(async()=>(await s.getFile()).text(),void 0,W),o=JSON.parse(i);return _={scope:e,data:o},o}catch{return null}finally{E=null}})()),E)}function k(){_=null,E=null}async function D(e,t){const r=await ge(t);if(!r)return null;const n=r.projects.find(s=>s.id===e);return(n==null?void 0:n.dirName)??null}async function M(e,t,r){const n=await D(e,r);if(!n)return null;let i=await navigator.storage.getDirectory();for(const a of`${r}projects/${n}`.split("/"))a&&(i=await i.getDirectoryHandle(a));const o=t.split("/").filter(a=>a.length>0&&a!==".");if(o.length===0)return null;for(const a of o)if(a==="..")return null;const l=o[o.length-1];for(const a of o.slice(0,-1))i=await i.getDirectoryHandle(a);return i.getFileHandle(l)}function he(e,t){const r=/^bytes=(\d*)-(\d*)$/.exec(e);if(!r)return null;const[,n,s]=r;let i,o;if(n&&s)i=parseInt(n,10),o=parseInt(s,10);else if(n)i=parseInt(n,10),o=t-1;else if(s){const l=parseInt(s,10);i=Math.max(0,t-l),o=t-1}else return null;return i>o||i<0||i>=t?null:{start:i,end:Math.min(o,t-1)}}function O(e){const t=pe.encode(e),r=new Uint8Array(t.byteLength);return r.set(t),r.buffer}function f(e,t){return{status:e,contentType:"text/plain; charset=utf-8",body:O(t),headers:{"Content-Type":"text/plain; charset=utf-8","X-Content-Type-Options":"nosniff"}}}function me(e,t=!1){let r;if(t)try{r=decodeURIComponent(e)}catch{return null}else r=e;if(r.startsWith("__auth/")){const n=r.slice(7),s=n.indexOf("/");r=s===-1?"":n.slice(s+1)}else if(r.startsWith("__ticket/")){const n=r.slice(9),s=n.indexOf("/");r=s===-1?"":n.slice(s+1)}return r.startsWith("__auth/")||r.startsWith("__ticket/")?null:r}function ve(e){for(const t of e.split("/"))try{const r=decodeURIComponent(t);if(r.includes("/")||r.includes("\\"))return!0}catch{return!1}return!1}async function Se(e,t,r={}){const n=r.storageScopePrefix??fe(),s=me(t,r.urlEncoded===!0);if(s===null)return f(400,"Invalid path encoding");if(r.urlEncoded===!0&&ve(t))return f(403,"Access denied");if(s.replace(/\\/g,"/").split("/").pop()===A)return{status:200,contentType:"application/javascript",body:O(Y),headers:{"Content-Type":"application/javascript","Cache-Control":"no-cache","X-Content-Type-Options":"nosniff"}};let o=await D(e,n);o||(k(),o=await D(e,n));const l=`/${n}projects/${o??`unknown-${e}`}`;let a;try{a=q(l,s),le(l).assertRead(a)}catch{return f(403,"Access denied")}const p=a.split("/").pop()??"",I=p.lastIndexOf("."),u=I>0?p.slice(I+1).toLowerCase():"";if(!u||!de.has(u))return f(403,"File type not allowed");let m;try{if(m=await M(e,a,n),!m)throw new Error("missing")}catch{k();try{if(m=await M(e,a,n),!m)throw new Error("missing")}catch{return f(404,"Not found")}}const K=m;try{return await z(async()=>{const d=await K.getFile(),T=`"${d.size}-${d.lastModified}"`;if(r.ifNoneMatch&&r.ifNoneMatch===T)return{status:304,contentType:g[u],body:new ArrayBuffer(0),headers:{"Cache-Control":"no-cache",ETag:T,"X-Content-Type-Options":"nosniff"}};if(u==="html"||u==="htm"){const v=await d.text(),w=X(v,`<script src="${A}" ${$}><\/script>`,$);return{status:200,contentType:g[u],body:O(w),headers:{"Content-Type":g[u],"Cache-Control":"no-cache",ETag:T,"X-Content-Type-Options":"nosniff"}}}const C={"Content-Type":g[u],"Cache-Control":"no-cache",ETag:T,"Accept-Ranges":"bytes","X-Content-Type-Options":"nosniff"};u==="svg"&&(C["Content-Security-Policy"]="sandbox");const U=r.range?he(r.range,d.size):null;if(U){const{start:v,end:w}=U,G=await d.slice(v,w+1).arrayBuffer();return{status:206,contentType:g[u],body:G,headers:{...C,"Content-Range":`bytes ${v}-${w}/${d.size}`,"Content-Length":String(w-v+1)}}}const V=await d.arrayBuffer();return{status:200,contentType:g[u],body:V,headers:C}},void 0,W)}catch(d){return(d==null?void 0:d.name)==="NotFoundError"?f(404,"Not found"):f(503,"Resource temporarily unavailable")}}export{Ee as C,A as S,_e as V,$ as a,Y as b,z as c,W as d,X as i,Se as r};
