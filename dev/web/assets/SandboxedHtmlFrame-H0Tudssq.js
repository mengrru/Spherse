import{r as f,j as I}from"./vendor-react-Bu_TEntx.js";import{y as Y,j as G,a1 as V}from"./index-DA_Nly-7.js";const L=new WeakMap;function C(e,t){L.set(e,t)}function B(e){L.delete(e)}function Z(e){if(e)return L.get(e)}function fe(e,t){const r=Z(e);return r!==void 0&&r.projectId===t}function J(e,t){const r=f.useRef(null);return f.useEffect(()=>{r.current&&C(r.current,{projectId:e,baseDir:t})},[e,t]),f.useEffect(()=>()=>{r.current&&(B(r.current),r.current=null)},[]),f.useCallback(n=>{r.current&&(B(r.current),r.current=null),n!=null&&n.contentWindow&&(r.current=n.contentWindow,C(n.contentWindow,{projectId:e,baseDir:t}))},[e,t])}const M="data-spherse-sdk",Q="__spherse-sdk.js";function O(e,t,r){return e.includes(r)?e:/<head[^>]*>/i.test(e)?e.replace(/<head[^>]*>/i,n=>`${n}${t}`):/<html[^>]*>/i.test(e)?e.replace(/<html[^>]*>/i,n=>`${n}<head>${t}</head>`):`${t}${e}`}const ee=`"use strict";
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

  // src/runtime/actions.ts
  var UPLOAD_TIMEOUT_MS = 6e4;
  var asPath = (value) => typeof value === "string" ? { path: value } : value;
  var asUrl = (value) => typeof value === "string" ? { url: value } : value;
  var asSession = (value) => typeof value === "string" ? { sessionId: value } : value;
  var actions = {
    createSession: (params) => call("createSession", params),
    sendMessage: (params) => call("sendMessage", params),
    uploadFile: (params) => call("uploadFile", params, UPLOAD_TIMEOUT_MS),
    openFile: (value) => fire("openFile", asPath(value)),
    openExternalLink: (value) => fire("openExternalLink", asUrl(value)),
    openSession: (value) => fire("openSession", asSession(value)),
    floatSession: (value) => fire("floatSession", asSession(value)),
    unfloatSession: () => fire("unfloatSession", {}),
    floatContent: (value) => fire("floatContent", asPath(value)),
    unfloatContent: (value) => fire("unfloatContent", asPath(value)),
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
    mutate: (params) => call("data.mutate", params)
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
      messages: (agentId, id) => apiCall("sessions.messages", { agentId, id }),
      status: (agentId, id) => apiCall("sessions.status", { agentId, id })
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
  function resolveEventPath(input, baseUri) {
    if (!input.startsWith("./") && !input.startsWith("../")) return input;
    if (baseUri === "about:srcdoc") {
      const proxyBaseDir = getFetchProxyBaseDir();
      if (proxyBaseDir !== null) {
        return resolveRelativePath(input, proxyBaseDir);
      }
      return null;
    }
    let resolved;
    try {
      resolved = new URL(input, baseUri);
    } catch {
      return null;
    }
    const segments = resolved.pathname.split("/").filter(Boolean);
    const previewIndex = segments.lastIndexOf("preview");
    if (previewIndex < 0) return null;
    let projectSegments = segments.slice(previewIndex + 1);
    if (projectSegments[0] === "__auth" || projectSegments[0] === "__ticket") {
      if (projectSegments.length < 3) return null;
      projectSegments = projectSegments.slice(2);
    }
    if (projectSegments.length === 0) return null;
    try {
      const decoded = projectSegments.map((segment) => decodeURIComponent(segment));
      if (decoded.some((segment) => segment.includes("/") || segment.includes("\\\\"))) return null;
      return decoded.join("/");
    } catch {
      return null;
    }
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
      if (!filter || typeof filter.path !== "string" || !filter.path.trim()) {
        throw new Error("spherse:invalid_event_filter");
      }
      if (typeof maybeHandler !== "function") throw new Error("spherse:invalid_event_handler");
      const path = resolveEventPath(filter.path, document.baseURI);
      if (!path) throw new Error("spherse:invalid_event_filter");
      return registerSubscription({
        event,
        filter: { path },
        handler: maybeHandler
      });
    }
    if (event === "navigate") {
      if (typeof filterOrHandler !== "function") throw new Error("spherse:invalid_event_handler");
      return registerSubscription({
        event,
        handler: filterOrHandler
      });
    }
    throw new Error("spherse:unsupported_event");
  }
  function installEventListener() {
    window.addEventListener("message", (event) => {
      const data2 = event.data;
      if (!data2 || data2.type !== "spherse:event" || data2.event !== "file:update" && data2.event !== "navigate") {
        return;
      }
      const subscription = subscriptions.get(data2.subscriptionId);
      if (!subscription) return;
      if (subscription.event !== data2.event) return;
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
      ...actions,
      data,
      api,
      events
    };
    window.spherse = spherse;
    if (!window.Spherse) window.Spherse = spherse;
  }
})();
`,W="data-spherse-card-scroll",U=`<style ${W}>html,body{overflow-y:auto!important}</style>`,$="data-spherse-runtime",k="data-spherse-fetch-proxy",te=new Set(["png","jpg","jpeg","gif","svg","ico","webp"]),F="allow-scripts allow-forms",re="allow-scripts allow-same-origin allow-forms";function me(e){const t=e.slice(e.lastIndexOf(".")+1).toLowerCase();return te.has(t)}function ne(e){return e.replace(/&/g,"&amp;").replace(/"/g,"&quot;").replace(/</g,"&lt;").replace(/>/g,"&gt;")}function N(e){return JSON.stringify(e).replace(/</g,"\\u003c").replace(/>/g,"\\u003e").replace(/&/g,"\\u0026").replace(/\u2028/g,"\\u2028").replace(/\u2029/g,"\\u2029")}function P(e){if(e.includes("charset"))return e;const t='<meta charset="UTF-8">';return/<head[^>]*>/i.test(e)?e.replace(/<head[^>]*>/i,r=>`${r}${t}`):/<html[^>]*>/i.test(e)?e.replace(/<html[^>]*>/i,r=>`${r}${t}`):`${t}${e}`}function D(e){return e.includes(W)?e:/<\/body>/i.test(e)?e.replace(/<\/body>/i,t=>`${U}${t}`):/<\/html>/i.test(e)?e.replace(/<\/html>/i,t=>`${U}${t}`):`${e}${U}`}function j(e){const t=`<script ${M}>${ee}<\/script>`;return O(e,t,M)}function A(e,t){if(!t||!t.sessionId)return e;const r=N(t),n=`<script ${$}>window.__SPHERSE__=${r};<\/script>`;return O(e,n,$)}function se(e,t){const r=N({baseDir:t}),n=`<script ${k}>window.__SPHERSE_FETCH_PROXY__=${r};<\/script>`;return O(e,n,k)}function z(e,t){if(!t)return e;const r=`<base href="${ne(t)}">`;return/<head[^>]*>/i.test(e)?e.replace(/<head[^>]*>/i,n=>`${n}${r}`):`${r}${e}`}function ie(e){const t=e.replace(/\\/g,"/"),r=t.lastIndexOf("/");return r>=0?t.slice(0,r+1):""}function ge(e,t,r){const n=P(e),i=D(n),c=j(i),s=A(c,r),o=t.lastIndexOf("/"),a=o>=0?t.slice(0,o):t;return z(s,a?`${a}/`:"")}function he(e,t,r){const n=P(e),i=D(n),c=j(i),s=A(c,r);return z(s,t)}function H(e){if(!e)return!1;const t=e.trim();return!(!t||t.startsWith("#")||t.startsWith("//")||/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(t))}function ae(e,t){const r=e.trim().split("#",1)[0].split("?",1)[0];if(!r)return null;const n=t.replace(/^\/+/,"").replace(/\/+$/,""),i=n?`https://spherse.invalid/${n}/`:"https://spherse.invalid/";try{const c=new URL(r,i);if(c.origin!=="https://spherse.invalid")return null;const s=c.pathname.split("/").filter(Boolean).map(decodeURIComponent);return s.length===0||s.some(o=>o==="."||o===".."||o.includes("/")||o.includes("\\"))?null:s.join("/")}catch{return null}}const oe=new Set(["application/javascript","text/javascript","application/mjs"]);function le(e){return e.split(";",1)[0].trim().toLowerCase()}function q(e){const t=new Uint8Array(e);let r="";const n=32768;for(let i=0;i<t.length;i+=n)r+=String.fromCharCode(...t.subarray(i,i+n));return btoa(r)}function ue(e,t,r){const n=le(t);return e==="img"?n==="image/svg+xml"?{url:`data:image/svg+xml;base64,${q(r)}`,isBlob:!1}:n.startsWith("image/")?{url:URL.createObjectURL(new Blob([r],{type:n})),isBlob:!0}:null:e==="stylesheet"?n==="text/css"?{url:URL.createObjectURL(new Blob([r],{type:"text/css"})),isBlob:!0}:null:e==="script"?oe.has(n)?{url:URL.createObjectURL(new Blob([r],{type:"application/javascript"})),isBlob:!0}:null:e==="audio"?n.startsWith("audio/")?{url:URL.createObjectURL(new Blob([r],{type:n})),isBlob:!0}:null:e==="video"?n.startsWith("video/")||n.startsWith("audio/")?{url:URL.createObjectURL(new Blob([r],{type:n})),isBlob:!0}:null:e==="source"?n==="image/svg+xml"?{url:`data:image/svg+xml;base64,${q(r)}`,isBlob:!1}:n.startsWith("audio/")||n.startsWith("video/")||n.startsWith("image/")?{url:URL.createObjectURL(new Blob([r],{type:n})),isBlob:!0}:null:null}async function ce(e){const{projectId:t,baseDir:r,sandbox:n,runtime:i,scrollable:c=!1}=e,s=[];let o=e.html;if(typeof DOMParser<"u"&&typeof URL.createObjectURL=="function")try{const l=new DOMParser().parseFromString(e.html,"text/html"),w=[];for(const u of Array.from(l.querySelectorAll("img[src], audio[src], video[src], source[src], script[src]"))){const d=u.getAttribute("src");if(d&&d.split("?",1)[0].endsWith(Q)){u.remove();continue}if(H(d)){const h=u.tagName.toLowerCase();w.push({el:u,attr:"src",kind:h})}}for(const u of Array.from(l.querySelectorAll('link[rel~="stylesheet"][href]'))){const d=u.getAttribute("href");H(d)&&w.push({el:u,attr:"href",kind:"stylesheet"})}const S=new Map;await Promise.all(w.map(async({el:u,attr:d,kind:h})=>{const b=u.getAttribute(d);if(!b)return;const m=ae(b,r);if(!m)return;const p=`${h}:${m}`;let v=S.get(p);if(!v)try{const g=await n.readPreviewResource(t,m);if(g.status!==200)return;const _=ue(h,g.contentType,g.body);if(!_)return;v=_.url,S.set(p,v),_.isBlob&&s.push(v)}catch{return}u.setAttribute(d,v)})),o=`<!DOCTYPE html>
${l.documentElement.outerHTML}`}catch{o=e.html}let a=P(o);return c&&(a=D(a)),a=j(a),a=A(a,i),a=se(a,r),{srcDoc:a,blobUrls:s}}function ve({projectId:e,filePath:t,title:r,reloadKey:n=0,className:i,style:c,onError:s,onLoad:o}){const a=Y(),l=a==null?void 0:a.previewSandbox,w=G(e),{ready:S,readyEpoch:u}=V(e),d=f.useMemo(()=>ie(t),[t]),h=J(e,d),[b,m]=f.useState({kind:"loading"}),p=f.useRef(s);f.useEffect(()=>{p.current=s},[s]),f.useEffect(()=>{if(!l)return;let g=!1,_=[];return m({kind:"loading"}),(async()=>{var T,x;const R=await l.ensureReady().catch(()=>!1);if(!g){if(R){const y=l.getFileFrameUrl(e,t,n);if(y){m({kind:"sandbox-url",url:y});return}}try{const y=await l.readPreviewResource(e,t);if(g)return;if(y.status!==200){m({kind:"error"}),(T=p.current)==null||T.call(p);return}const K=new TextDecoder().decode(y.body),E=await ce({html:K,projectId:e,baseDir:d,sandbox:l});if(g){E.blobUrls.forEach(X=>URL.revokeObjectURL(X));return}_=E.blobUrls,m({kind:"opaque-srcdoc",srcDoc:E.srcDoc})}catch{g||(m({kind:"error"}),(x=p.current)==null||x.call(p))}}})(),()=>{g=!0,_.forEach(R=>URL.revokeObjectURL(R))}},[l,e,t,d,n]);const v=f.useMemo(()=>l||!S||!w?"":w.getPreviewUrl(t),[l,S,u,w,t,n]);return l?b.kind==="sandbox-url"?I.jsx("iframe",{ref:h,src:b.url,className:i,style:c,title:r,sandbox:re,onError:s,onLoad:o},n):b.kind==="opaque-srcdoc"?I.jsx("iframe",{ref:h,srcDoc:b.srcDoc,className:i,style:c,title:r,sandbox:F,onError:s,onLoad:o},n):null:v?I.jsx("iframe",{ref:h,src:v,className:i,style:c,title:r,sandbox:F,onError:s,onLoad:o},`${n}-${u}`):null}export{re as C,F as O,ve as S,me as a,A as b,D as c,ie as d,j as e,P as f,Z as g,ce as h,fe as i,ge as j,he as k,ae as r,J as u};
