# Browser 端 HTML 沙箱逃逸、跨项目越权读与隔离方案调研

- **日期**：2026-12-13
- **状态**：调研完成，拍板方向为 **方案 C（Per-Project 独立通配子域）**，暂缓代码落地
- **关联**：
  - `docs/dev/features/2026-12-08-html-card-sandbox-isolation/design.md`
  - `docs/dev/decisions/0023-html-iframe-sandbox-isolation.md`
  - `docs/dev/backlog.md`（「修复 Browser 端 HTML 沙箱同源逃逸与跨项目文件越权读」）

---

## 1. 结论摘要

1. **现状已解决的问题**：ADR-0023 已把「不可信 HTML 卡片攻击主站宿主（OPFS / DedicatedWorker / API Key / 主站 DOM / Cookie）」这一主边界封堵完成；Desktop / Web 端已全面切换为 Opaque Origin + 单项目 `__ticket`。
2. **Browser 端残余高危缺口（逐行核实属实）**：
   - **漏洞 1A（同源沙箱逃逸）**：`host-sandbox.ts:261-267` 挂载的隐藏 `bridgeIframe` 无 `sandbox` 属性，却与 `sandbox="allow-scripts allow-same-origin allow-forms"` 的不可信卡片共享 `sandboxOrigin`，恶意卡片可经 `window.parent[i]` 操作 `bridgeIframe` 逃出沙箱（顶层导航/弹窗/下载）并劫持 `MessagePort` 与 `bridgeSecret`。
   - **漏洞 1B（同源横向互访与环境串扰）**：所有卡片、甚至 dev 与 prod（`htmlsandbox.spherse.app/dev/` 与 `htmlsandbox.spherse.app/`）共享同一个 Origin，卡片间可互访 DOM/`window.__SPHERSE__`、借兄弟窗口冒充 `event.source`、注销全局 `sandbox-sw.js` 造成全站卡片 DoS。
   - **漏洞 2（跨项目 OPFS 越权代读 / IDOR）**：`hostId` 为标签页全局值且未绑定 `projectId`，卡片从自身 URL 读出 `hostId` 后改写路径中的 `projectId` 即可借宿主 `MessagePort` 读走 OPFS 中其他项目的全部白名单文件。
   - **附带缺口（UI SDK 监听）**：`packages/sdk/src/runtime/{messaging,context,events,fetch-proxy}.ts` 四处 `message` 监听均缺少 `event.source === window.parent` 校验。
3. **方案拍板**：
   - **不选方案 A（全量 Opaque Origin）**：Opaque Origin 绕过 Service Worker，无法在 Browser 端原生支持多文件项目中的 ES Module 相对 `import`、JS 动态相对路径资源（`img.src = "./..."`）、大体积音视频 Range 206 流式播放与子页面导航，会造成 Browser 与 Desktop/Web 能力断层。
   - **选定方案 C（Per-Project 独立通配子域隔离 + `bridgeIframe` 强制沙箱化 + 单项目 Scoped Preview Ticket + 自动降级 Opaque）**：在零增加卡片并发 SW 开销的前提下，根除 `bridgeIframe` 逃逸、跨项目越权读、跨项目/跨环境存储与 SW 串扰，同时 100% 保留原生 OPFS 子资源体验；明确接受「同一项目内多张卡片共享该项目子域」的已知边界。

---

## 2. 现有 HTML Sandbox 已解决的问题与部署现状

### 2.1 ADR-0023 已落地防线
- **宿主隔离**：
  - Desktop / Web 全部 4 类 HTML 预览（`HtmlCard`、`WelcomePage`、`CustomSidePanel`、`ContentView`）使用 `sandbox="allow-scripts allow-forms"`（Opaque Origin）+ 单项目只读 4h TTL 的 `/preview/__ticket/:ticket/*`。
  - Browser 端将预览隔离到独立域名 `VITE_SANDBOX_ORIGIN`（本地自动映射 `localhost` ↔ `127.0.0.1`），卡片无法直接调用宿主 `navigator.storage.getDirectory()` 读取 OPFS 中的 `spherse-model-settings.json`（明文 API Key）、无法接触主站 DedicatedWorker / DOM / Cookie。
- **宿主 SW 防同源文档导航**：`packages/browser/src/sw/index.ts:29-45` 对宿主 Origin 下 `/api/projects/:id/preview/*` 的 `navigate` 与 `document`/`iframe`/`frame`/`object`/`embed` 请求一律返回 `403`（同步封堵同源 HTML/SVG XSS）。
- **UI SDK 宿主侧登记表**：`packages/app/src/ui-sdk/iframe-registry.ts` 基于 `WeakMap<MessageEventSource, { projectId, baseDir }>` 校验 `event.source`，不再无条件放行 `"null"` origin。
- **Opaque 自动降级**：`ensureReady()` 带 5s 超时；第三方 SW 不可用或未配置沙箱域名时，自动降级为 Opaque `srcDoc` + 静态资源 `blob:`/`data:` 改写 + SDK `fetch-proxy`，绝不退回宿主同源。
- **DedicatedWorker + Web Locks 单实例门禁（PR #226）**：同一主站 Origin 下同时只保留 1 个活跃标签页，`opfs-preview.ts` 已补齐 `retryOnOpfsLock` 避免与 `SyncAccessHandle` 写锁冲突。

### 2.2 当前部署拓扑
| 环境 | 主站 Host App | 当前 Sandbox Origin | 当前托管方式 |
|---|---|---|---|
| Browser Prod | `https://spherse.app`（Cloudflare Pages） | `https://htmlsandbox.spherse.app` | GitHub Pages（`mengrru/spherse-html-sandbox` 根目录 `/`） |
| Browser Dev | `https://spherse.mengru.work/dev/browser/`（GitHub Pages） | `https://htmlsandbox.spherse.app/dev/` | 同上 GitHub Pages 仓库 `/dev/` 子路径 |
| Local Dev / E2E | `http://localhost:5199` | `http://127.0.0.1:5199/sandbox/` | Vite dev/preview middleware |

---

## 3. 当前架构图与漏洞攻击路径

### 3.1 当前正常加载链路（初始化握手 + OPFS 代读）

```text
+-------------------------------------------------------------------------+
|  主站 Host App  (Origin A: https://spherse.app)                         |
|  拥有完整 OPFS（含 项目A、项目B、API Key）、DedicatedWorker             |
|                                                                         |
|  [host-sandbox.ts]  每个标签页只生成 1 个全局 hostId = "H1"             |
|    │                                                                    |
|    │ ① 挂隐藏 iframe（无 sandbox 属性！）                                |
|    │    经 postMessage 传入 MessageChannel.port2 + bridgeSecret         |
|    ▼                                                                    |
|  +-------------------------------------------------------------------+  |
|  |  隐藏 bridgeIframe  (Origin B: https://htmlsandbox.spherse.app)   |  |
|  |  src = .../bridge.html#hostId=H1   【无 sandbox 属性，全权！】     |  |
|  |    │ ② 注册 sandbox-sw.js，把 port2 转交给 SW                      |  |
|  +----+--------------------------------------------------------------+  |
|       │                                                                 |
|       ▼                                                                 |
|  [sandbox-sw.js]  (Origin B 的 Service Worker，持有 H1 -> port2)        |
|       ▲                                                                 |
|       │ ③ 卡片加载 HTML 及相对图片/CSS/JS 时，请求全部被 SW 拦截         |
|       │    GET /__host/H1/api/projects/projA/preview/assets/ok.svg      |
|  +----+--------------------------------------------------------------+  |
|  |  卡片 iframe 1 (项目 A 的 HtmlCard)      (同样在 Origin B!)        |  |
|  |  sandbox="allow-scripts allow-same-origin allow-forms"            |  |
|  +-------------------------------------------------------------------+  |
|  |  卡片 iframe 2 (WelcomePage / SidePanel) (同样在 Origin B!)        |  |
|  |  sandbox="allow-scripts allow-same-origin allow-forms"            |  |
|  +-------------------------------------------------------------------+  |
|                                                                         |
|  ④ SW 收到 ③ 的请求后，经 port2 发给主站 [host-sandbox.ts]：            |
|     { kind: "file", projectId: "projA", relPath: "assets/ok.svg" }      |
|  ⑤ 主站 [host-sandbox.ts] 读 OPFS 里的 projA/assets/ok.svg，原路返回    |
+-------------------------------------------------------------------------+
```

### 3.2 两条攻击路径与代码定位

```text
                【同处 Origin B，浏览器视作同一信任域】
   +--------------------+    window.parent[i]    +----------------------+
   | 恶意卡片 (projA)   | ─────────────────────▶ | 隐藏 bridgeIframe    |
   | sandbox="scripts,  |  直接读写 DOM / 注入JS  | 【无 sandbox 属性!】 |
   |  same-origin,forms"|                        +----------------------+
   +--------------------+                          │ 漏洞 1A：沙箱逃逸
      │        │                                   ├─▶ window.top.location 劫持主站跳转
      │        │                                   ├─▶ 弹窗 / 强制下载 / 模态框
      │        │                                   └─▶ 冒充 bridge 发 spherse:sandbox-need-port
      │        │                                       骗宿主重发全新 MessagePort + bridgeSecret
      │        │
      │        │ window.parent[j]                  +----------------------+
      │        └─────────────────────────────────▶ | 兄弟卡片 (Welcome等) |
      │           漏洞 1B：同源横向互攻             +----------------------+
      │           ├─ 读写兄弟 DOM / window.__SPHERSE__
      │           ├─ 借兄弟窗口 postMessage 冒充对方 event.source 调 UI SDK
      │           └─ navigator.serviceWorker.getRegistrations() 注销全局 SW
      │
      │ 漏洞 2：跨项目越权代读（完全无需碰 bridgeIframe！）
      │ 卡片从自身 location.href 读出 hostId = "H1"
      │ 把 projA 替换为 projB 发起 fetch：
      ▼
   GET /__host/H1/api/projects/projB/preview/secret.json
      │
      ▼
   [sandbox-sw.js] ──不校验归属──▶ port2 ──▶ [host-sandbox.ts]
                                                 │ 不校验 H1 属于哪个项目！
                                                 ▼
                                          直接读 OPFS 里 projB/secret.json 返回给 projA！
```

#### 精确代码证据
1. **漏洞 1A（`bridgeIframe` 无 `sandbox` + 同源劫持）**：
   - `packages/browser/src/sandbox/host-sandbox.ts:261-267`：创建 `bridgeIframe` 时未设置 `iframe.sandbox`。
   - `packages/app/src/components/SandboxedHtmlFrame.tsx:121`、`packages/app/src/features/chat/HtmlCard.tsx:347`：不可信卡片与 `bridgeIframe` 共享 `sandboxOrigin` 且带 `allow-same-origin`。
   - `packages/browser/src/sandbox/host-sandbox.ts:240-257`：收到来自 `bridgeIframe.contentWindow` 且 `hostId` 匹配的 `spherse:sandbox-need-port` 即无条件调用 `sendFreshPortToBridge()` 下发全新 `MessagePort` + `bridgeSecret`。恶意卡片注入 `bridgeIframe` 后可直接从 `bridgeIframe.location.hash` 读出 `hostId` 触发重发并截获。
2. **漏洞 1B（同源兄弟卡片与 dev/prod 串扰）**：
   - 所有卡片共享单一 `sandboxOrigin`，可经 `window.parent[j]` 互访 DOM、`window.__SPHERSE__` 并冒充 `event.source` 绕过 `packages/app/src/ui-sdk/iframe-registry.ts` 的帧级绑定，亦可注销全局 `sandbox-sw.js`。
   - `.github/workflows/deploy-browser-dev.yml:32`（`https://htmlsandbox.spherse.app/dev/`）与 `.github/workflows/deploy-browser-prod.yml:38`（`https://htmlsandbox.spherse.app`）共享同一 Origin。
3. **漏洞 2（跨项目 OPFS 越权代读）**：
   - `packages/browser/src/sandbox/host-sandbox.ts:68-80`：`hostId` 为每 tab 全局唯一，未绑定 `projectId`，无 TTL/吊销。
   - `packages/browser/src/sw/sandbox-sw.ts:177-196`：`parseSandboxUrl` 解析任意 `projectId` 并透传。
   - `packages/browser/src/sandbox/host-sandbox.ts:159-163`：`req.kind === "file"` 分支直接以不可信 `req.projectId` 调用 `readOpfsPreviewResource`，未核对归属；任何项目内卡片均可读取浏览器 OPFS 内其他项目符合 `serverAccessPolicy` + `ALLOWED_EXTENSIONS` 的全部文件（HTML/JS/CSS/JSON/SVG/图片/音视频）。
4. **附带缺口（`packages/sdk` 四处监听器缺 `event.source === window.parent`）**：
   - `packages/sdk/src/runtime/messaging.ts:83-88`（`spherse:response`）
   - `packages/sdk/src/runtime/context.ts:61-64`（`spherse:runtime`）
   - `packages/sdk/src/runtime/events.ts:158-178`（`spherse:event`）
   - `packages/sdk/src/runtime/fetch-proxy.ts:80-89`（`spherse:preview-fetch-response`）

---

## 4. 浏览器规范硬约束（方案设计前提）

1. **Opaque Origin 绕过 Service Worker**：
   - 只要 iframe 移除 `allow-same-origin`（或在响应头附加不带 `allow-same-origin` 的 `Content-Security-Policy: sandbox`），文档即落入唯一 opaque origin，脱离一切 Service Worker 控制；文档内相对资源（`<img>`/`<link>`/`<script>`/`fetch`/`<video>`）全部绕过 `sandbox-sw.js` 直打静态托管服务器返回 `404`。
2. **SW 作用域与 Origin 强绑定**：
   - 无法将 `bridge.html` 放到 Origin B、卡片放到 Origin C 并保留 SW：Origin B 的 SW 无法拦截 Origin C 的任何 `fetch`。
3. **同 Origin 内无浏览器隔离原语**：
   - 同一 Origin 下两个均带 `allow-scripts allow-same-origin` 的 iframe 在浏览器安全模型中属同一信任域（COOP 对 iframe 无效，`Origin-Agent-Cluster` 不隔离同源帧）。单靠给 `bridgeIframe` 补 `sandbox` 或换 `bridgeSecret`，仍无法防止同源卡片篡改 `bridgeIframe` 或在切换项目后窃听后续流量。

---

## 5. 隔离方案对比与取舍

| 维度 | 方案 A：全量 Opaque Origin（下线 `sandbox-sw.js`） | 方案 B：Per-Card 通配符子域（VS Code Webview 模型） | **方案 C：Per-Project 通配符子域（选定）** | 方案 D（对照/否决）：维持单域 `htmlsandbox.spherse.app` |
|---|---|---|---|---|
| **核心机制** | Browser 全部 HTML 走 `srcDoc` + `sandbox="allow-scripts allow-forms"`；静态资产改写为 `blob:`/`data:`，运行期 `fetch` 走 `fetch-proxy` | 每张卡片/预览帧分配唯一子域 `c-<nonce>.<domain>`；隐藏 `bridgeIframe` 强制 `sandbox="allow-scripts allow-same-origin"`；port 硬绑定单项目单票 | 每次打开项目分配唯一子域 `p-<nonce>.<domain>`；同项目共享 1 个沙箱化 `bridgeIframe` 与 1 个 SW；port 硬绑定单项目 + `__ticket` 双重校验 | 仅给 `bridgeIframe` 补 `sandbox` + URL 改 `__ticket` |
| **`bridgeIframe` 沙箱逃逸** | 根除（无 `bridgeIframe`） | 根除（无无沙箱帧，权限不高于卡片） | **根除**（`bridgeIframe` 仅 `allow-scripts allow-same-origin`，无顶层导航/弹窗/下载/表单权限） | 仅堵住沙箱属性逃逸；未堵住同源长期劫持与切项目窃听 |
| **跨项目 OPFS 越权读** | 结构性根除 | 彻底阻断 | **彻底阻断**（独立 Origin + port 硬锁 `boundProjectId` + `__ticket` 校验 + 切/关项目立即销毁 port 与票据） | 全局 `bridgeIframe` 被劫持后跨项目切页仍有窃听风险 |
| **兄弟卡片 / 跨环境隔离** | 100% 物理隔离 | 100% 物理隔离 | **跨项目 / dev 与 prod 100% 隔离**；同项目内多张卡片共享该项目子域（见 §6.3 已知边界） | 全部混在同一 Origin，dev/prod 串扰、可注销全局 SW |
| **OPFS 原生子资源能力** | **受限（见 §5.1）** | 100% 原生完整支持 | **100% 原生完整支持**（ESM、动态 `img.src`、Range 206、CSS `url()`、多页跳转与 Desktop/Web 一致） | 100% 原生支持 |
| **部署 / 域名** | 零外部依赖 | 需 Cloudflare Worker + 通配符域名 | **需 Cloudflare Worker + 通配符域名**（详见 §7.2） | 维持 GitHub Pages |
| **性能与 SW 开销** | 静态资产需全量预读进内存转 `blob:` | 每张卡片独立注册 1 个 SW（~50–150ms/卡），多卡并发较重 | **最优**：仅打开/切换项目注册 1 次 SW，同项目内开多张卡片零额外 SW 开销 | 优 |

### 5.1 为什么放弃方案 A（全量 Opaque Origin 的本质代价）
虽然方案 A 零运维且安全边界最简单，但因为 Browser 端文件在 OPFS 而非 HTTP 服务器，Opaque Origin 绕过 SW 会导致以下 5 类场景无法透明兼容（与 Desktop/Web 形成跨端能力断层）：
1. **JS 运行期动态赋相对路径给 DOM**：如 `img.src = "./slides/" + i + ".png"`、`new Audio("./sfx.mp3")`、`el.style.backgroundImage = "url(./b.png)"` 均解析到 `about:srcdoc` 失败（不经过 `window.fetch`）。
2. **ES Module 相对 `import` 链**：`<script type="module">` 内的相对 `import "./utils.js"` 与动态 `import(\`./${name}.js\`)` 由浏览器原生模块加载器发起，不经过 `fetch-proxy`。
3. **大体积本地音视频流式播放**：静态改写须将 `<video src="./demo.mp4">` 整份读入内存生成 `Blob`，失去 HTTP `Range 206` 按需分片拉取能力，移动端易 OOM。
4. **多页相对导航与子 iframe**：`<a href="./subpage.html">`、`<iframe src="./widget.html">` 无法拦截加载。
5. **挂载前全量预读与旧库 `XMLHttpRequest`**：静态引用多图时必须全部读完才能渲染；不走 `fetch` 的 XHR 请求失败。

### 5.2 为什么选定方案 C 而非方案 B
- Spherse 聊天场景经常在同一对话中展开多张 `HtmlCard`，同时挂载 `WelcomePage` / `CustomSidePanel` / `ContentView`；方案 B 为每张卡片独立起一个 Origin + `bridgeIframe` + Service Worker 注册，冷启动延迟与 Chrome SW 注册表清理负担明显偏重。
- 在 Spherse 现有权限模型下，同一项目内的 HTML 卡片经 `UiSdkBridge` 本来就共享相同的 `projectId` 读写能力；按**项目会话级（Per-Project）**隔离即可在最低性能开销下完全根除跨项目越权读、`bridgeIframe` 逃逸、跨项目存储污染及 dev/prod 串扰。
- 方案 C 与方案 B 共享**完全同一套 Cloudflare Worker 通配符子域基础设施与前端接口**，未来若有强需求隔离同项目内兄弟卡片，可无缝按组件级粒度演进至方案 B。

---

## 6. 选定方案详细架构（方案 C：Per-Project 独立通配子域）

### 6.1 目标架构图

```text
+------------------------------------------------------------------------------+
|  主站 Host App  (Origin A: https://spherse.app)                              |
|  拥有 OPFS / DedicatedWorker / Cookie                                        |
|                                                                              |
|  用户打开【项目 A】时，[host-sandbox.ts] 为该次打开分配专属项目沙箱会话：      |
|    sessionId = "p-a1b2c3d4e5f6"                                              |
|    ticket    = "tk_随机192bit"  (硬绑定 projectId="projA", TTL, 可即时吊销)  |
|    originA   = "https://p-a1b2c3d4e5f6.<sandbox-domain>"                     |
|    portA     = MessageChannel.port1 (宿主侧硬锁: 只读 projA + 验 ticket)     |
|                                                                              |
|   ┌──────────────────────────────────────────────────────────────────────┐   |
|   │ 项目 A 专属 Origin: https://p-a1b2c3d4e5f6.<sandbox-domain>          │   |
|   │                                                                      │   |
|   │  [隐藏 bridgeIframe (仅项目 A)]     [项目 A 的全部卡片 iframe]       │   |
|   │  sandbox="allow-scripts             WelcomePage / SidePanel /        │   |
|   │           allow-same-origin"        HtmlCard / ContentView           │   |
|   │  (无 forms/top-nav/popups/downloads) sandbox="allow-scripts          │   |
|   │          │ 注册项目 A 专属 SW                 allow-same-origin      │   |
|   │          ▼                                    allow-forms"           │   |
|   │  [sandbox-sw.js (仅管 Origin A)] ◀────────────┘                      │   |
|   │          │ 拦截 /__host/:sessionId/api/projects/:projA/              │   |
|   │          │      preview/__ticket/:ticket/<relPath>                   │   |
|   │          │ 经 port2 发给宿主 (必须带 ticket)                         │   |
|   └──────────┼───────────────────────────────────────────────────────────┘   |
|              ▼                                                               |
|    宿主 portA 处理器：                                                       |
|      1. 校验 ticket 存在、未过期、未吊销                                      |
|      2. 校验 req.projectId === boundProjectId ("projA")                      |
|      3. 若 kind === "card"，校验 card.projectId === "projA"                  |
|      4. 仅使用权威 "projA" 调 readOpfsPreviewResource 读取 OPFS 返回          |
|                                                                              |
|   ══════ 切换或关闭项目 A 时：吊销 ticket -> 关闭 portA -> 通知 bridge ══════|
|   ══════ unregister() SW -> 移除 bridgeIframe -> 为项目 B 创建新子域   ══════|
|                                                                              |
|   ┌──────────────────────────────────────────────────────────────────────┐   |
|   │ 项目 B 专属 Origin: https://p-9f8e7d6c5b4a.<sandbox-domain>          │   |
|   │  独立 sessionId / ticket / portB / bridgeIframe / sandbox-sw.js      │   |
|   └──────────────────────────────────────────────────────────────────────┘   |
+------------------------------------------------------------------------------+
```

### 6.2 核心安全不变量与协议设计

1. **项目级隔离 Origin 派生**：
   - 生产：`https://p-<randomHex>.<wildcardDomain>/`；
   - Dev：`https://dev-p-<randomHex>.<wildcardDomain>/`（前缀隔离，彻底消除 dev 与 prod 共享 Origin）；
   - 本地开发 / Playwright E2E：`http://p-<randomHex>.localhost:<port>/sandbox/`（按 RFC 6761 原生解析到回环地址，零 `/etc/hosts` 配置）；
   - **安全降级红线**：未配置通配符模板（例如只配置了旧单域）或第三方 SW 注册失败/5s 超时时，**一律自动降级为 Opaque `srcDoc`（`sandbox="allow-scripts allow-forms"`）**，严禁退回共享单域或主站同源。
2. **彻底消除无沙箱 `bridgeIframe`**：
   - 每个活跃项目会话对应的隐藏 `bridgeIframe` 必须显式设置 `iframe.sandbox = "allow-scripts allow-same-origin"`（不授 `allow-top-navigation`、`allow-popups`、`allow-modals`、`allow-downloads`、`allow-forms`）。
   - `bridgeIframe` 不登记到 `SdkIframeRegistry`，无法调用任何 `spherse.*` UI SDK action。
3. **Scoped Preview Ticket + 端口单项目硬绑定（双重防线）**：
   - URL 格式：`${projectSandboxBaseUrl}__host/${sessionId}/api/projects/${encodeURIComponent(projectId)}/preview/__ticket/${ticket}/${relPath}`（卡片文档为 `.../__ticket/${ticket}/__card/${cardId}`，HTML `<base href>` 指向 `.../__ticket/${ticket}/${baseDir}`）。
   - 复用 `__ticket/` 路径段，天然兼容 `packages/sdk/src/runtime/events.ts:67` 既有的 `__ticket/` 路径剥离逻辑，所有相对资源请求自动携带同一 `ticket`。
   - `sandbox-sw.ts` 在拦截层即强校验路径包含合法 `sessionId` + `__ticket/:ticket`（缺票/格式非法直接返回 `401`，不转发至宿主）。
   - `host-sandbox.ts` 在 `bindProjectPort(port, boundProjectId, sessionId)` 内硬绑定单一 `boundProjectId`，且逐请求校验 `ticket` 未过期、未吊销、归属 `boundProjectId`（并按 `boundProjectId` 权威值读 OPFS，彻底不信任消息体中的 `projectId`）。
   - 即使项目 A 的恶意卡片通过同源访问劫持了项目 A 自己的 `bridgeIframe` 与 `MessagePort`，它也**既逃不出 `sandbox`，又读不到项目 B 的任何文件**。
4. **生命周期清理与防 SW 堆积**：
   - `PreviewSandboxHostApi` 扩展按项目会话管理与 `revokeProject(projectId)`，接入 `closeProjectCascade`（项目切换/关闭/删除时触发）：
     1. 立即标记 `sessionId` / `ticket` 吊销；
     2. 关闭宿主侧 `MessagePort`（使所有延迟或被劫持的端口请求立刻失效）；
     3. 向 `bridgeIframe` 发送 `{ type: "spherse:sandbox-dispose", hostId: sessionId }`，`bridge.ts` 收到后调用 `registration.unregister()` 清理浏览器 SW 注册表；
     4. 移除 `bridgeIframe` DOM，清理卡片缓存与 `SdkIframeRegistry` 对应条目。
   - 每次切换项目生成全新的随机 `p-<randomHex>`，不复用旧子域，确保跨项目 `localStorage` / `IndexedDB` / `CacheStorage` 零残留。
5. **UI SDK 双向来源收敛**：
   - **宿主侧**：`SdkIframeRegistry`（`packages/app/src/ui-sdk/iframe-registry.ts`）从依赖全局单个 `sandboxOrigin` 升级为按帧记录 `{ projectId, baseDir, expectedOrigin }`，`useSpherseMessageListener` / `useEventBridge` / `usePreviewFetchBridge` 校验 `event.origin === entry.expectedOrigin`（Opaque 模式下为 `"null"`）。
   - **SDK 侧**：`packages/sdk/src/runtime/{messaging,context,events,fetch-proxy}.ts` 全部 4 处 `message` 监听补齐 `if (event.source !== window.parent) return;`。

### 6.3 攻击向量验算与已知残余边界

| 攻击向量 | 方案 C 防御结果 |
|---|---|
| 借 `bridgeIframe` 逃出 `sandbox`（顶层导航/弹窗/下载） | **完全阻断**（不存在无 `sandbox` 的 iframe） |
| 借 `bridgeIframe` 劫持 `MessagePort` 读取其他项目 OPFS | **完全阻断**（port 硬锁单项目 + 切项目即销毁 port 与子域） |
| 篡改 URL 中 `projectId` 越权读其他项目 OPFS | **完全阻断**（SW + 宿主双重校验 `__ticket` 与 `boundProjectId`） |
| 跨项目 / dev 与 prod 共享存储、SW 或 `BroadcastChannel` 污染 | **完全阻断**（每次打开项目分配独立子域 Origin，dev/prod 前缀分离） |
| 非父窗口来源向卡片 SDK 伪造响应/运行态/事件 | **完全阻断**（SDK 四处监听校验 `event.source === window.parent`） |
| **已知残余边界**：同项目内两张同时打开的卡片（如聊天内恶意 `HtmlCard` 与同项目 `WelcomePage`/`CustomSidePanel`） | **同项目内不隔离**：仍共享当前项目子域 Origin，彼此可经 `window.parent[j]` 访问 DOM / `window.__SPHERSE__`、冒充同项目兄弟帧 `event.source` 或注销当前项目 SW（仅造成当前项目自身卡片 DoS，不越出当前项目）。若后续产品要求隔离同项目内受控卡片与常驻面板，可将子域分配粒度从 Per-Project 细化为 Per-Card（方案 B）。 |

---

## 7. 工程与部署成本评估

### 7.1 代码改动面估算（暂未落地，供后续排期参考）

| 模块 | 预计改动内容 |
|---|---|
| `packages/browser/src/sandbox/config.ts` | 支持通配符沙箱域名模板配置（如 `VITE_SANDBOX_WILDCARD_DOMAIN` + 可选前缀，拒绝共享单域），本地自动推导 `*.localhost:<port>/sandbox/` |
| `packages/browser/src/sandbox/host-sandbox.ts` | 从单 tab 全局 `hostId` 重构为 Per-Project 会话池：为每项目签发 `sessionId` + 短 TTL `ticket`、挂载带 `sandbox="allow-scripts allow-same-origin"` 的项目专属 `bridgeIframe`、`bindProjectPort` 硬锁 `boundProjectId` 与 `ticket` 校验、暴露 `revokeProject(projectId)` 与按项目查询 `getActiveSandboxOrigin(projectId)` |
| `packages/browser/src/sandbox/bridge.ts` | 增加 `spherse:sandbox-dispose` 处理，收到后主动 `registration.unregister()` 清理 SW；严格校验 `event.source === window.parent` 与白名单宿主 Origin |
| `packages/browser/src/sw/sandbox-sw.ts` | `parseSandboxUrl` 强制解析并校验 `__ticket/:ticket/` 路径段并随请求转发给宿主；缺票/非法格式直接返回 `401` |
| `packages/browser/vite.config.ts` & `playwright.config.ts` | 确认 Vite 6 `allowedHosts` 放行 `.localhost` 子域；E2E preview server 验证 `p-*.localhost:5199` 真实跨源连通 |
| `packages/app/src/lib/host-bridge.ts` & `ui-sdk/` & `SandboxedHtmlFrame` / `HtmlCard` | `PreviewSandboxHostApi` 补齐按 `projectId` 获取 active origin 与 `revokeProject(projectId)`（接入 `closeProjectCascade`）；`SdkIframeRegistry` 改为按帧记录 `expectedOrigin`；修正 `HtmlCard.tsx:205` 降级态 `targetOrigin` |
| `packages/sdk/src/runtime/{messaging,context,events,fetch-proxy}.ts` | 4 处 `message` 监听器补齐 `event.source === window.parent` 校验并更新单测 |
| 静态托管 Worker & CI Workflows | 新增约 50 行无状态 Cloudflare Worker + `wrangler.toml`，更新 `.github/workflows/deploy-browser-{dev,prod}.yml` 替代 GitHub Pages `mengrru/spherse-html-sandbox` 部署 |
| 测试覆盖 | 新增攻击向量单测与 Browser Playwright E2E（验证 `bridgeIframe` 带 `sandbox` 无法 top-nav、跨项目换 `projectId` 返回 401/403、切/关项目旧 ticket 立即失效、两项目子域 Origin 严格不同、SDK 拒绝非 `window.parent` 消息） |

### 7.2 基础设施、域名与 TLS 成本

GitHub Pages 不支持通配符子域（`CNAME` 仅支持单一主机名），因此沙箱静态产物（`bridge.html` 与 `sandbox-sw.js` 两个小文件）须从 GitHub Pages 迁至 **Cloudflare Workers**：

- **Worker 形态与费用**：
  - 无状态 Worker（约 50 行代码，构建期直接内联编译后的 `bridge.html` 与 `sandbox-sw.js`，零 KV/R2/数据库依赖），挂载通配符路由 `*.<sandbox-domain>/*`：
    - `GET /bridge.html` → 返回 `bridge.html`（`Cache-Control: no-cache`, `X-Content-Type-Options: nosniff`）
    - `GET /sandbox-sw.js` → 返回 `sandbox-sw.js`（`Service-Worker-Allowed: /`, `Cache-Control: no-cache`）
    - 其余路径 → `404`（正常加载均由客户端 `sandbox-sw.js` 截获，不触达 Worker）
  - 仓库已配置 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID`（见 `deploy-browser-prod.yml:80-83`）；Cloudflare Workers 免费套餐提供 **100,000 req/day**，而仅在每次打开项目首次挂载时拉取上述 2 个文件，配额远超实际需求。

- **域名与 TLS 方案对比（落地前需最终确认一项）**：

| 选项 | 示例通配域名 | TLS 证书成本 | 安全边界（Site 隔离） | 说明 |
|---|---|---|---|---|
| **选项 1（推荐）**：独立新域名挂 Cloudflare DNS | `*.spherse-sandbox.app`（prod: `p-*.spherse-sandbox.app`，dev: `dev-p-*.spherse-sandbox.app`） | **免费**（Cloudflare Universal SSL 自动覆盖一级通配 `*.域名`） | **严格 Cross-Site**（不同 eTLD+1，与 `spherse.app` 零 Cookie/同站牵连） | 只需购买一个低价独立域名，安全与运维最干净 |
| **选项 2**：复用 `spherse.app` 一级通配 | `*.spherse.app`（prod: `sbx-*.spherse.app`，dev: `sbx-dev-*.spherse.app`） | **免费**（Universal SSL 覆盖一级通配 `*.spherse.app`） | **Same-Site**（同 eTLD+1，与 `spherse.app` 共享站级边界） | 零买域名成本；但前提是 `spherse.app` 及 `api.spherse.app` 全部 Cookie 必须采用 `__Host-` 前缀且禁止 `Domain=.spherse.app`（防子域 Cookie Tossing） |
| **选项 3（不推荐）**：沿用 `*.htmlsandbox.spherse.app` 二级通配 | `p-*.htmlsandbox.spherse.app` | **$10/月**（Universal SSL 不覆盖二级通配，需购 Cloudflare Advanced Certificate Manager） | Same-Site | 性价比低，不推荐 |

### 7.3 性能与兼容性评估
- **性能**：仅在打开/切换项目时注册 1 次 SW（首次握手约 50–150ms），项目内打开任意数量 `HtmlCard` / `WelcomePage` / `CustomSidePanel` / `ContentView` 均复用该项目 SW，**零额外握手开销**。
- **SW 注册表清理**：项目切换/关闭时由宿主向 `bridgeIframe` 下发 dispose 指令主动 `registration.unregister()`；异常崩溃/直接关 tab 残留的孤儿注册依赖浏览器自身 SW 配额淘汰。
- **浏览器兼容**：
  - Chromium / Firefox：线上通配域名与本地 `*.localhost` 均原生支持。
  - Safari ITP / Brave 严格模式 / 微信 WebView（若拦截第三方子域 SW）：5s 超时后自动无缝降级为安全 Opaque `srcDoc`（与现有降级行为一致）。

---

## 8. 后续启动落地前的检查清单

启动实现前，只需拍板并完成以下前置项即可直接转入 `docs/dev/features/` design doc 与代码实现：
1. 确定通配符域名采用 **选项 1（独立新域名，推荐）** 还是 **选项 2（`sbx-*.spherse.app` 一级通配）**，并完成 Cloudflare DNS 通配记录配置；
2. 确认 Cloudflare API Token 具备部署 Cloudflare Worker 及绑定 Custom Route 的权限；
3. 落地时同步完成 `packages/sdk` 四处 `message` 监听的 `event.source === window.parent` 修复，并在验证通过后下线旧仓库 `mengrru/spherse-html-sandbox` 的 GitHub Pages 部署。
