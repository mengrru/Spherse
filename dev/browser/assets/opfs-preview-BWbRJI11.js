const D="data-spherse-sdk",j="__spherse-sdk.js";function z(e,n,r){return e.includes(r)?e:/<head[^>]*>/i.test(e)?e.replace(/<head[^>]*>/i,t=>`${t}${n}`):/<html[^>]*>/i.test(e)?e.replace(/<html[^>]*>/i,t=>`${t}<head>${n}</head>`):`${n}${e}`}const V=`"use strict";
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
`;class ge extends Error{constructor(n){super(n),this.name="ValidationError"}}class h extends Error{constructor(n){super(n),this.name="AccessDeniedError"}}function E(e){if(typeof e!="string")throw new TypeError(`Path must be a string. Received ${JSON.stringify(e)}`)}function K(e){return E(e),e.length>0&&e.charCodeAt(0)===47}function L(e){if(E(e),e.length===0)return".";const n=e.charCodeAt(0)===47,r=e.charCodeAt(e.length-1)===47,t=[];for(const a of e.split("/"))if(!(a===""||a===".")){if(a===".."){t.length>0&&t[t.length-1]!==".."?t.pop():n||t.push("..");continue}t.push(a)}let s=t.join("/");return n&&(s=`/${s}`),r&&s.length>0&&s.charCodeAt(s.length-1)!==47&&(s+="/"),s.length===0?n?"/":".":s}function T(...e){let n="";for(const t of e)E(t),t.length!==0&&(t.charCodeAt(0)===47?n=t:n=n.length>0?`${n}/${t}`:t);const r=L(n);return r==="."||r==="./"?"/":r.charCodeAt(0)===47?r:`/${r}`}function k(e,n){E(e),E(n);const r=T(e),t=T(n);if(r===t)return"";const s=r.split("/").filter(o=>o.length>0),a=t.split("/").filter(o=>o.length>0);let i=0;for(;i<s.length&&i<a.length&&s[i]===a[i];)i+=1;const l=[];for(let o=i;o<s.length;o+=1)l.push("..");return l.push(...a.slice(i)),l.length>0?l.join("/"):"."}const u=".spherse",F={rootIndex:"AGENTS.md",projectConfig:`${u}/project.yaml`,projectTheme:`${u}/theme.css`,generatedImages:`${u}/generated-images/**`,attachments:`${u}/attachments/**`,skills:`${u}/skills/**`,agentsRoot:`${u}/agents`,agentProfile:`${u}/agents/*/profile.md`,agentTheme:`${u}/agents/*/theme.css`,agentMcp:`${u}/agents/*/mcp.json`,agentMemory:`${u}/agents/*/memory/**`,agentSessions:[`${u}/agents/*/sessions/**`,`${u}/agents/*/sessions.migrating/**`,`${u}/agents/*/sessions.db*`],agentSkills:`${u}/agents/*/skills/**`,agentAssets:`${u}/agents/*/assets/**`,agentTriggers:`${u}/agents/*/triggers/index.yml`,agentTriggerLogs:`${u}/agents/*/triggers/logs.jsonl`,spherseMetaDir:u,spherseOther:`${u}/**`},G=new Set(["rootIndex"]),X=Object.keys(F);function Y(e,n){const r=B(e);for(const t of X){const s=F[t],a=G.has(t);if(typeof s=="string"){if(O(s,a).test(r))return t}else for(const i of s)if(O(i,a).test(r))return t}return"userFiles"}function J(e,n){return B(e),null}const U=new Map;function O(e,n=!1){const r=n?`${e}#i`:e;let t=U.get(r);if(!t){const s=e.replace(/[.+^${}()|[\]\\]/g,"\\$&").replace(/\/\*\*/g,"::SUBTREE::").replace(/\*/g,"[^/]*").replace(/::SUBTREE::/g,"(/.*)?");t=new RegExp(`^${s}$`,n?"i":void 0),U.set(r,t)}return t}function B(e){return L(e.replace(/\\/g,"/")).replace(/^\.\/+/,"")}const Z=/^[a-zA-Z]:\//;function b(e){const n=T(e);return n.length>1&&n.endsWith("/")?n.slice(0,-1):n}function Q(e,n){const r=b(e),t=b(n),s=k(r,t);return s===""||!s.startsWith("..")&&!K(s)}function ee(e,n,r){const t=b(n);if(!Q(e,t))throw new h(`Path traversal denied: ${r}`);return t}function te(e,n){const r=b(T(e,n.replace(/\\/g,"/"))),t=k(e,ee(e,r,n));if(Z.test(t))throw new h(`Path traversal denied: ${n}`);return t}function N(e,n){return te(b(e),n)}const C={read:"read",write:"write",transferDest:"transfer destination",moveSource:"move source"},ne=new Set(["userFiles","rootIndex","projectTheme","generatedImages","attachments","skills","agentTheme","agentSkills","agentAssets"]),$=new Set(["userFiles","rootIndex","projectTheme","attachments","skills","agentSkills"]);function v(e,n,r,t,s,a){const i=N(e,t);for(const c of r)if(i===c||i.startsWith(`${c}/`))throw new h(`Access denied: ${C[s]} of "${t}" is blocked by denied path "${c}"`);const l=J(i);if(l){if(!(s==="read"?l.llm.read:l.llm.write))throw new h(`Access denied: ${C[s]} of "${t}" (category "${l.category}") is not permitted`);return}const o=Y(i);if(!n.has(o))throw new h(`Access denied: ${C[s]} of "${t}" (category "${o}") is not permitted`)}function re(e,n,r,t,s,a,i){const l=(o,c,S)=>{try{return v(e,o,a,c,S,i),!0}catch(d){if(d instanceof h)return!1;throw d}};return{assertRead:o=>v(e,n,a,o,"read"),assertWrite:o=>v(e,r,a,o,"write"),assertTransferDest:o=>v(e,t,a,o,"transferDest"),assertMoveSource:o=>v(e,s,a,o,"moveSource"),canRead:o=>l(n,o,"read"),canWrite:o=>l(r,o,"write"),canTransferDest:o=>l(t,o,"transferDest"),canMoveSource:o=>l(s,o,"moveSource")}}function se(e){return re(e,ne,$,$,$,[])}const f={html:"text/html",htm:"text/html",css:"text/css",js:"application/javascript",json:"application/json",png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",gif:"image/gif",svg:"image/svg+xml",ico:"image/x-icon",webp:"image/webp",woff:"font/woff",woff2:"font/woff2",ttf:"font/ttf",eot:"application/vnd.ms-fontobject",mp3:"audio/mpeg",wav:"audio/wav",ogg:"audio/ogg",oga:"audio/ogg",flac:"audio/flac",m4a:"audio/mp4",aac:"audio/aac",opus:"audio/opus",mp4:"video/mp4",m4v:"video/mp4",webm:"video/webm",mov:"video/quicktime",ogv:"video/ogg",avi:"video/x-msvideo",mkv:"video/x-matroska"},ae=new Set(Object.keys(f)),ie=new TextEncoder;function oe(){return`${"/dev/browser/".split("/").filter(Boolean).join("-")}/`}let y=null,_=null;async function le(e){return y&&y.scope===e?y.data:(_||(_=(async()=>{try{const n=await navigator.storage.getDirectory(),r=`${e}spherse-registry.json`.split("/").filter(l=>l.length>0);let t=n;for(const l of r.slice(0,-1))t=await t.getDirectoryHandle(l);const a=await(await t.getFileHandle(r[r.length-1])).getFile(),i=JSON.parse(await a.text());return y={scope:e,data:i},i}catch{return null}finally{_=null}})()),_)}function M(){y=null,_=null}async function A(e,n){const r=await le(n);if(!r)return null;const t=r.projects.find(s=>s.id===e);return(t==null?void 0:t.dirName)??null}async function H(e,n,r){const t=await A(e,r);if(!t)return null;let a=await navigator.storage.getDirectory();for(const c of`${r}projects/${t}`.split("/"))c&&(a=await a.getDirectoryHandle(c));const i=n.split("/").filter(c=>c.length>0&&c!==".");if(i.length===0)return null;for(const c of i)if(c==="..")return null;const l=i[i.length-1];for(const c of i.slice(0,-1))a=await a.getDirectoryHandle(c);return(await a.getFileHandle(l)).getFile()}function ce(e,n){const r=/^bytes=(\d*)-(\d*)$/.exec(e);if(!r)return null;const[,t,s]=r;let a,i;if(t&&s)a=parseInt(t,10),i=parseInt(s,10);else if(t)a=parseInt(t,10),i=n-1;else if(s){const l=parseInt(s,10);a=Math.max(0,n-l),i=n-1}else return null;return a>i||a<0||a>=n?null:{start:a,end:Math.min(i,n-1)}}function P(e){const n=ie.encode(e),r=new Uint8Array(n.byteLength);return r.set(n),r.buffer}function w(e,n){return{status:e,contentType:"text/plain; charset=utf-8",body:P(n),headers:{"Content-Type":"text/plain; charset=utf-8","X-Content-Type-Options":"nosniff"}}}function ue(e,n=!1){let r;if(n)try{r=decodeURIComponent(e)}catch{return null}else r=e;if(r.startsWith("__auth/")){const t=r.slice(7),s=t.indexOf("/");r=s===-1?"":t.slice(s+1)}else if(r.startsWith("__ticket/")){const t=r.slice(9),s=t.indexOf("/");r=s===-1?"":t.slice(s+1)}return r.startsWith("__auth/")||r.startsWith("__ticket/")?null:r}function de(e){for(const n of e.split("/"))try{const r=decodeURIComponent(n);if(r.includes("/")||r.includes("\\"))return!0}catch{return!1}return!1}async function he(e,n,r={}){const t=r.storageScopePrefix??oe(),s=ue(n,r.urlEncoded===!0);if(s===null)return w(400,"Invalid path encoding");if(r.urlEncoded===!0&&de(n))return w(403,"Access denied");if(s.replace(/\\/g,"/").split("/").pop()===j)return{status:200,contentType:"application/javascript",body:P(V),headers:{"Content-Type":"application/javascript","Cache-Control":"no-cache","X-Content-Type-Options":"nosniff"}};let i=await A(e,t);i||(M(),i=await A(e,t));const l=`/${t}projects/${i??`unknown-${e}`}`;let o;try{o=N(l,s),se(l).assertRead(o)}catch{return w(403,"Access denied")}const c=o.split("/").pop()??"",S=c.lastIndexOf("."),d=S>0?c.slice(S+1).toLowerCase():"";if(!d||!ae.has(d))return w(403,"File type not allowed");let p;try{if(p=await H(e,o,t),!p)throw new Error("missing")}catch{M();try{if(p=await H(e,o,t),!p)throw new Error("missing")}catch{return w(404,"Not found")}}const I=`"${p.size}-${p.lastModified}"`;if(r.ifNoneMatch&&r.ifNoneMatch===I)return{status:304,contentType:f[d],body:new ArrayBuffer(0),headers:{"Cache-Control":"no-cache",ETag:I,"X-Content-Type-Options":"nosniff"}};if(d==="html"||d==="htm"){const g=await p.text(),m=z(g,`<script src="${j}" ${D}><\/script>`,D);return{status:200,contentType:f[d],body:P(m),headers:{"Content-Type":f[d],"Cache-Control":"no-cache",ETag:I,"X-Content-Type-Options":"nosniff"}}}const R={"Content-Type":f[d],"Cache-Control":"no-cache",ETag:I,"Accept-Ranges":"bytes","X-Content-Type-Options":"nosniff"};d==="svg"&&(R["Content-Security-Policy"]="sandbox");const x=r.range?ce(r.range,p.size):null;if(x){const{start:g,end:m}=x,W=await p.slice(g,m+1).arrayBuffer();return{status:206,contentType:f[d],body:W,headers:{...R,"Content-Range":`bytes ${g}-${m}/${p.size}`,"Content-Length":String(m-g+1)}}}const q=await p.arrayBuffer();return{status:200,contentType:f[d],body:q,headers:R}}export{j as S,ge as V,D as a,V as b,z as i,he as r};
