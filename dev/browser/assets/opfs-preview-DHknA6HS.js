class _e extends Error{constructor(n){super(n),this.name="ValidationError"}}class m extends Error{constructor(n){super(n),this.name="AccessDeniedError"}}function b(e){if(typeof e!="string")throw new TypeError(`Path must be a string. Received ${JSON.stringify(e)}`)}function X(e){return b(e),e.length>0&&e.charCodeAt(0)===47}function k(e){if(b(e),e.length===0)return".";const n=e.charCodeAt(0)===47,r=e.charCodeAt(e.length-1)===47,t=[];for(const i of e.split("/"))if(!(i===""||i===".")){if(i===".."){t.length>0&&t[t.length-1]!==".."?t.pop():n||t.push("..");continue}t.push(i)}let s=t.join("/");return n&&(s=`/${s}`),r&&s.length>0&&s.charCodeAt(s.length-1)!==47&&(s+="/"),s.length===0?n?"/":".":s}function R(...e){let n="";for(const t of e)b(t),t.length!==0&&(t.charCodeAt(0)===47?n=t:n=n.length>0?`${n}/${t}`:t);const r=k(n);return r==="."||r==="./"?"/":r.charCodeAt(0)===47?r:`/${r}`}function F(e,n){b(e),b(n);const r=R(e),t=R(n);if(r===t)return"";const s=r.split("/").filter(a=>a.length>0),i=t.split("/").filter(a=>a.length>0);let o=0;for(;o<s.length&&o<i.length&&s[o]===i[o];)o+=1;const l=[];for(let a=o;a<s.length;a+=1)l.push("..");return l.push(...i.slice(o)),l.length>0?l.join("/"):"."}const c=".spherse",N={rootIndex:"AGENTS.md",projectConfig:`${c}/project.yaml`,projectTheme:`${c}/theme.css`,generatedImages:`${c}/generated-images/**`,attachments:`${c}/attachments/**`,skills:`${c}/skills/**`,agentsRoot:`${c}/agents`,agentProfile:`${c}/agents/*/profile.md`,agentTheme:`${c}/agents/*/theme.css`,agentMcp:`${c}/agents/*/mcp.json`,agentMemory:`${c}/agents/*/memory/**`,agentSessions:[`${c}/agents/*/sessions/**`,`${c}/agents/*/sessions.migrating/**`,`${c}/agents/*/sessions.db*`],agentSkills:`${c}/agents/*/skills/**`,agentAssets:`${c}/agents/*/assets/**`,agentTriggers:`${c}/agents/*/triggers/index.yml`,agentTriggerLogs:`${c}/agents/*/triggers/logs.jsonl`,spherseMetaDir:c,spherseOther:`${c}/**`},Y=new Set(["rootIndex"]),J=Object.keys(N);function Z(e,n){const r=B(e);for(const t of J){const s=N[t],i=Y.has(t);if(typeof s=="string"){if(O(s,i).test(r))return t}else for(const o of s)if(O(o,i).test(r))return t}return"userFiles"}function Q(e,n){return B(e),null}const j=new Map;function O(e,n=!1){const r=n?`${e}#i`:e;let t=j.get(r);if(!t){const s=e.replace(/[.+^${}()|[\]\\]/g,"\\$&").replace(/\/\*\*/g,"::SUBTREE::").replace(/\*/g,"[^/]*").replace(/::SUBTREE::/g,"(/.*)?");t=new RegExp(`^${s}$`,n?"i":void 0),j.set(r,t)}return t}function B(e){return k(e.replace(/\\/g,"/")).replace(/^\.\/+/,"")}const ee=/^[a-zA-Z]:\//;function S(e){const n=R(e);return n.length>1&&n.endsWith("/")?n.slice(0,-1):n}function te(e,n){const r=S(e),t=S(n),s=F(r,t);return s===""||!s.startsWith("..")&&!X(s)}function ne(e,n,r){const t=S(n);if(!te(e,t))throw new m(`Path traversal denied: ${r}`);return t}function re(e,n){const r=S(R(e,n.replace(/\\/g,"/"))),t=F(e,ne(e,r,n));if(ee.test(t))throw new m(`Path traversal denied: ${n}`);return t}function q(e,n){return re(S(e),n)}const $={read:"read",write:"write",transferDest:"transfer destination",moveSource:"move source"},se=new Set(["userFiles","rootIndex","projectTheme","generatedImages","attachments","skills","agentTheme","agentSkills","agentAssets"]),A=new Set(["userFiles","rootIndex","projectTheme","attachments","skills","agentSkills"]);function y(e,n,r,t,s,i){const o=q(e,t);for(const p of r)if(o===p||o.startsWith(`${p}/`))throw new m(`Access denied: ${$[s]} of "${t}" is blocked by denied path "${p}"`);const l=Q(o);if(l){if(!(s==="read"?l.llm.read:l.llm.write))throw new m(`Access denied: ${$[s]} of "${t}" (category "${l.category}") is not permitted`);return}const a=Z(o);if(!n.has(a))throw new m(`Access denied: ${$[s]} of "${t}" (category "${a}") is not permitted`)}function ae(e,n,r,t,s,i,o){const l=(a,p,I)=>{try{return y(e,a,i,p,I,o),!0}catch(u){if(u instanceof m)return!1;throw u}};return{assertRead:a=>y(e,n,i,a,"read"),assertWrite:a=>y(e,r,i,a,"write"),assertTransferDest:a=>y(e,t,i,a,"transferDest"),assertMoveSource:a=>y(e,s,i,a,"moveSource"),canRead:a=>l(n,a,"read"),canWrite:a=>l(r,a,"write"),canTransferDest:a=>l(t,a,"transferDest"),canMoveSource:a=>l(s,a,"moveSource")}}function ie(e){return ae(e,se,A,A,A,[])}const U="data-spherse-sdk",L="__spherse-sdk.js";function oe(e,n,r){return e.includes(r)?e:/<head[^>]*>/i.test(e)?e.replace(/<head[^>]*>/i,t=>`${t}${n}`):/<html[^>]*>/i.test(e)?e.replace(/<html[^>]*>/i,t=>`${t}<head>${n}</head>`):`${n}${e}`}const le=`"use strict";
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
`,ce=[20,40,80,160,320];function ue(e){return(e==null?void 0:e.name)==="NoModificationAllowedError"}function W(e){const n=e==null?void 0:e.name;return n==="NoModificationAllowedError"||n==="NotReadableError"}async function z(e,n=ce,r=ue){let t=0;for(;;)try{return await e()}catch(s){if(!r(s)||t>=n.length)throw s;const i=n[t++];await new Promise(o=>setTimeout(o,i))}}const g={html:"text/html",htm:"text/html",css:"text/css",js:"application/javascript",json:"application/json",png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",gif:"image/gif",svg:"image/svg+xml",ico:"image/x-icon",webp:"image/webp",woff:"font/woff",woff2:"font/woff2",ttf:"font/ttf",eot:"application/vnd.ms-fontobject",mp3:"audio/mpeg",wav:"audio/wav",ogg:"audio/ogg",oga:"audio/ogg",flac:"audio/flac",m4a:"audio/mp4",aac:"audio/aac",opus:"audio/opus",mp4:"video/mp4",m4v:"video/mp4",webm:"video/webm",mov:"video/quicktime",ogv:"video/ogg",avi:"video/x-msvideo",mkv:"video/x-matroska"},de=new Set(Object.keys(g)),pe=new TextEncoder;function fe(){return`${"/dev/browser/".split("/").filter(Boolean).join("-")}/`}let _=null,E=null;async function ge(e){return _&&_.scope===e?_.data:(E||(E=(async()=>{try{const n=await navigator.storage.getDirectory(),r=`${e}spherse-registry.json`.split("/").filter(l=>l.length>0);let t=n;for(const l of r.slice(0,-1))t=await t.getDirectoryHandle(l);const s=await t.getFileHandle(r[r.length-1]),i=await z(async()=>(await s.getFile()).text(),void 0,W),o=JSON.parse(i);return _={scope:e,data:o},o}catch{return null}finally{E=null}})()),E)}function M(){_=null,E=null}async function P(e,n){const r=await ge(n);if(!r)return null;const t=r.projects.find(s=>s.id===e);return(t==null?void 0:t.dirName)??null}async function H(e,n,r){const t=await P(e,r);if(!t)return null;let i=await navigator.storage.getDirectory();for(const a of`${r}projects/${t}`.split("/"))a&&(i=await i.getDirectoryHandle(a));const o=n.split("/").filter(a=>a.length>0&&a!==".");if(o.length===0)return null;for(const a of o)if(a==="..")return null;const l=o[o.length-1];for(const a of o.slice(0,-1))i=await i.getDirectoryHandle(a);return i.getFileHandle(l)}function me(e,n){const r=/^bytes=(\d*)-(\d*)$/.exec(e);if(!r)return null;const[,t,s]=r;let i,o;if(t&&s)i=parseInt(t,10),o=parseInt(s,10);else if(t)i=parseInt(t,10),o=n-1;else if(s){const l=parseInt(s,10);i=Math.max(0,n-l),o=n-1}else return null;return i>o||i<0||i>=n?null:{start:i,end:Math.min(o,n-1)}}function x(e){const n=pe.encode(e),r=new Uint8Array(n.byteLength);return r.set(n),r.buffer}function f(e,n){return{status:e,contentType:"text/plain; charset=utf-8",body:x(n),headers:{"Content-Type":"text/plain; charset=utf-8","X-Content-Type-Options":"nosniff"}}}function he(e,n=!1){let r;if(n)try{r=decodeURIComponent(e)}catch{return null}else r=e;if(r.startsWith("__auth/")){const t=r.slice(7),s=t.indexOf("/");r=s===-1?"":t.slice(s+1)}else if(r.startsWith("__ticket/")){const t=r.slice(9),s=t.indexOf("/");r=s===-1?"":t.slice(s+1)}return r.startsWith("__auth/")||r.startsWith("__ticket/")?null:r}function ve(e){for(const n of e.split("/"))try{const r=decodeURIComponent(n);if(r.includes("/")||r.includes("\\"))return!0}catch{return!1}return!1}async function Ee(e,n,r={}){const t=r.storageScopePrefix??fe(),s=he(n,r.urlEncoded===!0);if(s===null)return f(400,"Invalid path encoding");if(r.urlEncoded===!0&&ve(n))return f(403,"Access denied");if(s.replace(/\\/g,"/").split("/").pop()===L)return{status:200,contentType:"application/javascript",body:x(le),headers:{"Content-Type":"application/javascript","Cache-Control":"no-cache","X-Content-Type-Options":"nosniff"}};let o=await P(e,t);o||(M(),o=await P(e,t));const l=`/${t}projects/${o??`unknown-${e}`}`;let a;try{a=q(l,s),ie(l).assertRead(a)}catch{return f(403,"Access denied")}const p=a.split("/").pop()??"",I=p.lastIndexOf("."),u=I>0?p.slice(I+1).toLowerCase():"";if(!u||!de.has(u))return f(403,"File type not allowed");let h;try{if(h=await H(e,a,t),!h)throw new Error("missing")}catch{M();try{if(h=await H(e,a,t),!h)throw new Error("missing")}catch{return f(404,"Not found")}}const K=h;try{return await z(async()=>{const d=await K.getFile(),T=`"${d.size}-${d.lastModified}"`;if(r.ifNoneMatch&&r.ifNoneMatch===T)return{status:304,contentType:g[u],body:new ArrayBuffer(0),headers:{"Cache-Control":"no-cache",ETag:T,"X-Content-Type-Options":"nosniff"}};if(u==="html"||u==="htm"){const v=await d.text(),w=oe(v,`<script src="${L}" ${U}><\/script>`,U);return{status:200,contentType:g[u],body:x(w),headers:{"Content-Type":g[u],"Cache-Control":"no-cache",ETag:T,"X-Content-Type-Options":"nosniff"}}}const C={"Content-Type":g[u],"Cache-Control":"no-cache",ETag:T,"Accept-Ranges":"bytes","X-Content-Type-Options":"nosniff"};u==="svg"&&(C["Content-Security-Policy"]="sandbox");const D=r.range?me(r.range,d.size):null;if(D){const{start:v,end:w}=D,G=await d.slice(v,w+1).arrayBuffer();return{status:206,contentType:g[u],body:G,headers:{...C,"Content-Range":`bytes ${v}-${w}/${d.size}`,"Content-Length":String(w-v+1)}}}const V=await d.arrayBuffer();return{status:200,contentType:g[u],body:V,headers:C}},void 0,W)}catch(d){return(d==null?void 0:d.name)==="NotFoundError"?f(404,"Not found"):f(503,"Resource temporarily unavailable")}}export{L as S,_e as V,z as a,oe as b,U as c,le as d,W as i,Ee as r};
