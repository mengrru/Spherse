# HTML 卡片与内嵌预览 iframe 沙箱隔离设计

- 日期：2026-12-08
- 状态：reviewed（6C / 10I / 6M / 3m 评审意见已全部修订吸收，见 §6）
- 前置调研：`docs/dev/investigation/2026-08-29-htmlcard-iframe-trust/README.md`、`docs/dev/features/2026-12-06-cloud-auth/design.md` §6、`docs/dev/infra/2026-11-22-browser-resource-plane/design.md`

---

## 1. 背景与目标

Spherse 内有 4 类由 LLM / 用户项目文件提供的内嵌 HTML 视图（`HtmlCard`、`WelcomePage`、`CustomSidePanel`、`ContentView` HTML 预览）以及 1 类本地 Web 应用预览（`BrowserView`）。当前存在三类高危安全缺陷：

1. **宿主同源逃逸**：
   - `HtmlCard` 在三端均使用 `srcDoc` + `sandbox="allow-scripts allow-same-origin"`，与宿主 Renderer 完全同源——Desktop 端可直接调用 `window.parent.electronAPI`（38 个 IPC，含无校验 `openProjectFolder`、`getMobileAccessState`、`openProject` 等）并操纵父 DOM 合成点击审批按钮实现 RCE；Web 端可直接读取 `localStorage` 中 `spherse:connection`（明文主 `SERVER_TOKEN`）并跨路径触及同域 Browser 版的 OPFS；
   - Browser 端全部 4 类 iframe 均经同源 Service Worker 加载，与宿主完全同源，可直接读取 OPFS 中的 `spherse-model-settings.json`（全部明文 LLM API Key）、直连 `SharedWorker` 调用全量 RPC，并携带同站 `spherse_sid` Cookie（且 `Origin` 命中 `services/cloud` 的 `ALLOWED_ORIGINS`）调用云端接口。
2. **主 `SERVER_TOKEN` 经预览 URL 泄漏**：Desktop / Web 端所有预览 URL 均嵌入主 `SERVER_TOKEN`（`/preview/__auth/<token>/...`），恶意 HTML 通过 `document.baseURI` / `location.href` 提取后即可直连 `/ws/rpc?token=...` 或带 Bearer 调用全量 `/api/*`，彻底绕过 UI SDK 白名单与限流。
3. **协议与纵深缺口**：`ContentView` 预览 iframe 完全无 `sandbox` 属性；`UiSdkBridge` 的 `isAllowedOrigin` 无条件放行 `"null"` 且不校验 `event.source`；Electron main 进程无 `senderFrame` / `will-navigate` / `setWindowOpenHandler` / `will-attach-webview` 防护；审批卡片未校验 `isTrusted`；`BrowserView` 的 `isLoopbackUrl` 未排除 Spherse 自身端口；SVG 预览未附加 `CSP: sandbox`。

### 核心目标

- **Desktop / Web 端**：全部 4 类项目 HTML iframe 统一采用 **Opaque Origin**（`sandbox="allow-scripts allow-forms"`，彻底移除 `allow-same-origin`），并引入**单项目、只读 `/preview/*`、短 TTL 的 Scoped Preview Ticket** 替代预览 URL 中的主 `SERVER_TOKEN`；通过构建期静态注入保留 `window.__SPHERSE__` / `spherse.runtime` 同步语义。
- **Browser 端（方案 2A）**：引入**独立 Sandbox Origin + `sandbox-sw.js` + `MessagePort` OPFS 桥**（VS Code Webview 架构，per-tab `hostId` 隔离防跨站/多标签互踩），100% 域名无关（经 `VITE_SANDBOX_ORIGIN` 配置，本地 dev 自动映射 `localhost` ↔ `127.0.0.1` 跨源），原生保留相对资源、Range 206、ES Module 与动态加载；未配置 `VITE_SANDBOX_ORIGIN` 或运行期第三方 SW 不可用/超时时自动降级为 **Opaque `srcDoc` + DOMParser 静态资源 `blob:` 改写 + SDK `fetch` 桥**，绝不退回宿主同源。宿主 SW 禁止任何文档/iframe/object/embed 导航访问 `/preview/*`（同步封堵 SVG XSS）。
- **UI SDK 信任收敛**：基于已挂载 iframe 实例登记表（`WeakMap` 版 `SdkIframeRegistry`）核验 `event.source` + 预期 origin，彻底移除对 `"null"` 的无条件放行。
- **纵深防线**：Electron `ipcMain` `senderFrame === mainFrame` 守卫、`will-navigate` / `setWindowOpenHandler` / `will-attach-webview`、`open-project-folder` 范围校验、审批按钮 `isTrusted`、`BrowserView` 全入口排除宿主/服务端回环端口别名。

### 非目标与兼容策略

- **兼容保留 `/preview/__auth/:token/*`**：服务端短期继续受理旧版 `/preview/__auth/:token/*`（供已发布旧版 Web PWA 过渡），但在 HTML/SVG 响应上均附加 `CSP: sandbox`；记入 `docs/dev/backlog.md` 延后几个版本清理。新客户端不再在任何预览 URL 中生成 `__auth/<token>`。
- **卡片内 `localStorage` / `IndexedDB`**：在 Desktop / Web Opaque Origin 与 Browser 降级模式下不可用（持久化统一走 `spherse.data.*`）。
- **保留 `BrowserView` 跨源 Web 应用能力**：仅排除 Spherse 自身端口与非 http(s) 协议以防自嵌。

---

## 2. 架构设计

### 2.1 三端隔离总览

```mermaid
flowchart TB
  subgraph DesktopWeb["Desktop / Web (Fastify Server)"]
    DW_Host["Host Renderer\n(file:// | localhost:5173 | w.spherse.org)\n持有 MASTER_TOKEN"]
    DW_Ticket["POST /api/projects/:id/preview-ticket\n(Bearer MASTER_TOKEN)\n返回 { ticket, expiresAt }"]
    DW_Frame["4 类 HTML iframe\nsandbox='allow-scripts allow-forms'\n(Opaque Origin: null)"]
    DW_Preview["GET /api/projects/:id/preview/__ticket/:ticket/*\n只读 serverAccessPolicy + ACAO: *\nHTML 附加 CSP: sandbox allow-scripts allow-forms\nSVG 附加 CSP: sandbox"]
    DW_Host --> DW_Ticket
    DW_Host -. "postMessage (校验 event.source ∈ Registry)" .-> DW_Frame
    DW_Frame --> DW_Preview
  end

  subgraph Browser["Browser (Local-first OPFS)"]
    B_Host["Host App (Origin A: b.spherse.org)\n每 tab 独立 hostId\n独占 OPFS / SharedWorker / Cloud Cookie"]
    B_Bridge["隐藏 bridge.html#hostId=...\n(Origin B: sandbox.spherse.org)"]
    B_SW["sandbox-sw.js (Origin B)\nportsByHostId Map\n拦截 __host/:hostId/api/projects/:id/preview/*"]
    B_Frame["4 类 HTML iframe (Origin B)\nsandbox='allow-scripts allow-same-origin allow-forms'\n(仅与 Origin B 同源，与 Origin A 严格跨源)"]
    B_Host -- "MessageChannel port2 (per hostId)" --> B_Bridge
    B_Bridge -- "转发 port2" --> B_SW
    B_Frame -- "原生 HTML / 相对资源 / Range / fetch" --> B_SW
    B_SW -- "MessagePort 请求 (校验 policy/白名单)" --> B_Host
    B_Frame -. "UI SDK postMessage (校验 origin=OriginB & source∈Registry)" .-> B_Host
  end
```

---

## 3. 核心模块设计

### 3.1 Scoped Preview Ticket（`@spherse/contracts` + `@spherse/server`）

#### 3.1.1 边界契约（`packages/contracts/src/preview.ts`）

遵循 `packages/contracts/src/cloud-auth.ts` 规范：

```ts
import { Type, type Static } from "@sinclair/typebox";
import { parseContract } from "./common.js";

export const previewTicketResponse = Type.Object({
  ticket: Type.String({ minLength: 1 }),
  expiresAt: Type.Number(),
});
export type PreviewTicketResponse = Static<typeof previewTicketResponse>;

export function parsePreviewTicketResponse(payload: unknown): PreviewTicketResponse {
  return parseContract(previewTicketResponse, payload);
}

export const schemas = {
  previewTicketResponse,
} as const;
```

在 `packages/contracts/src/index.ts` 中 spread `previewSchemas` 并导出 `PreviewTicketResponse` 与 `parsePreviewTicketResponse`。

#### 3.1.2 服务端 Ticket 管理（`packages/server/src/preview-tickets.ts`）

按 `packages/server/README.md` 规范放置在包顶层（有状态编排器，与 `registry.ts`、`shutdown.ts` 并列）：

- `PreviewTicketManager`（纯内存，随 `MultiProjectServer` 创建与关闭）：
  - 内部存储：`byProject: Map<string, Array<{ ticket: string; expiresAt: number }>>`（每项目上限 16 个活 ticket，超限淘汰最旧）。
  - `issue(projectId: string): { ticket: string; expiresAt: number }`：`randomBytes(32).toString("base64url")`，默认 TTL 4 小时（`4 * 60 * 60 * 1000`）。
  - `verify(ticket: string, projectId: string): boolean`：先剔除该 `projectId` 下过期项，再对剩余 ≤16 个条目逐一使用 `timingSafeEqual` 比对（真正恒定时间比对，避免 `Map.get` 定时侧信道）。
  - `revokeProject(projectId: string): void`：`O(1)` 删除；在 `ProjectRegistry.remove(projectId)` 回调中立即触发。
  - `clear(): void`：`closeMultiProjectServer` 关闭时清空。
- 签发路由：`POST /api/projects/:projectId/preview-ticket`（注册在 `packages/server/src/routes/preview.ts`）：
  - 经既有 `registerAuthHook`（**仅认主 `SERVER_TOKEN`**，拒绝 preview ticket）与 `preHandler`（校验 `projectId` 存在）；
  - 绑定 Fastify `schema: { response: { 200: schemas.previewTicketResponse } }`；
  - 无 body（客户端不发 `Content-Type: application/json`，避免 Fastify `FST_ERR_CTP_EMPTY_JSON_BODY`）；
  - 无鉴权测试模式下同样签发有效 ticket，保证客户端单一路径。

#### 3.1.3 鉴权、CORS、安全头与日志脱敏

- 新增路由：`GET /api/projects/:projectId/preview/__ticket/:ticket/*`（并短期保留 `/preview/__auth/:token/*` 与 `/preview/*`）。
- **`extractPreviewRouteTicket(req)`**（`packages/server/src/middlewares/auth.ts`）：
  - 仅放行 `req.method === "GET" || req.method === "HEAD"`；
  - 严格正则匹配 `^/api/projects/([^/]+)/preview/__ticket/([^/]+)/(.+)$`（取 `?` 之前路径）；
  - `try { decodeURIComponent(rawProjectId) }` 捕获 `URIError` 返回 `null`，并拒绝解码后含 `/`、`\` 或 `..` 的 `projectId`。
- **`middlewares/auth.ts`**：
  - 命中 `extractPreviewRouteTicket(req)` → 调用 `ticketManager.verify(ticket, projectId)`，有效即放行，无效返回 `401`；
  - 其余全部 `/api/*` 与 `/ws/*` 路由（含 `/preview-ticket`、`POST /upload`、`GET /download`、`/ws/rpc`）**只认主 `SERVER_TOKEN`**，提交 preview ticket 一律 `401`。
- **`middlewares/cors.ts`**：
  - 常规 `/api/*`：维持主 `SERVER_TOKEN` 认证制 CORS；
  - 有效 preview ticket 请求（或无鉴权模式下的 `/preview/` 路径）：返回 `Access-Control-Allow-Origin: *` 与 `Vary: Origin`（支撑 `Origin: null` 下的 `fetch("./atlas.data.json")`、`@font-face`、ES Module；不输出 `Allow-Credentials`）。
- **`routes/preview.ts` 安全头**：
  - HTML（`.html`/`.htm`）：`Content-Security-Policy: sandbox allow-scripts allow-forms` + `X-Content-Type-Options: nosniff`；
  - SVG（`.svg`）：`Content-Security-Policy: sandbox` + `X-Content-Type-Options: nosniff`（防止独立导航 SVG 执行脚本）；
  - 其余静态文件：`X-Content-Type-Options: nosniff`。
- **日志脱敏（`packages/server/src/index.ts`）**：
  - 抽共用 `redactPreviewUrl(url)`：同时脱敏 `?query`、`/__auth/<redacted>`、`/__ticket/<redacted>`，统一接入 `serializers.req` 与 `onResponse` hook。
- **`packages/sdk/src/runtime/events.ts`**：
  - `resolveEventPath` 同时剥离 `__auth/<token>` 与 `__ticket/<ticket>` 两个段前缀。

---

### 3.2 Renderer 侧 Ticket 生命周期与 Opaque 渲染（`@spherse/app`）

#### 3.2.1 `PreviewTicketStore` + `PreviewTicketBridge`（稳定引用 + 静默续签不刷新 iframe）

- 新增 `packages/app/src/stores/preview-ticket-store.ts`（per-project store，提供 `clearProject(projectId)` 并纳入 `closeProjectCascade`）：
  - 每个 `projectId` 存 `{ baseUrl, ticket, expiresAt, readyEpoch }`；
  - **`readyEpoch` 语义（避免续签重刷 iframe / 闪烁主题）**：
    - 初次从无到有（`null → T1`）：`readyEpoch` 递增（`0 → 1`），通知等待中的 iframe / 主题 / 图片挂载；
    - 常规 2 小时静默轮换（`T1 → T2`，同 `baseUrl` 且老票未失效）：仅更新 `ticket`/`expiresAt`，**不递增 `readyEpoch`**，已打开的 iframe 与 `<link>` 保持原位零刷新（老票在 4h TTL 内仍有 ~2h 重叠宽限期）；
    - 断线重连后补签（应对 server 重启清空内存票）或 `baseUrl` 变化：`readyEpoch` 递增，触发重新拉取与刷新。
  - 提供窄 selector：`usePreviewTicketReadyEpoch(projectId)`（无需暴露原始 ticket 字符串给 UI 组件）与纯函数 `getPreviewTicket(baseUrl, projectId)`。
- 新增 `packages/app/src/layouts/PreviewTicketBridge.tsx`（挂在 `ProjectRuntimeBridges`，同步更新 `ProjectRuntimeBridges.structure.test.ts`）：
  - 仅在远程/本地 Fastify 模式（`baseUrl` 非空、`accessToken` 非空且 `!isLocalRuntimeBaseUrl(baseUrl)`）激活；
  - 发起无 body `POST ${baseUrl}/api/projects/${projectId}/preview-ticket`（仅带 `Authorization: Bearer ${accessToken}`，不发 `Content-Type: application/json`），响应走 `parseApiResponse(schemas.previewTicketResponse, data)`；
  - 失败时指数退避重试（`1s → 2s → 4s → ...` 上限 `30s`），成功按 `Math.max(60_000, (expiresAt - Date.now()) * 0.5)` 定时静默续签；
  - 经 `useReconnectedSync` 断线重连时强制重签并递增 `readyEpoch`。
- **`ApiClient.getPreviewUrl(filePath, version?)`**（`packages/app/src/lib/rpc/api-adapter.ts`）：
  - 通过稳定闭包 `getPreviewTicket?: () => string | null` 读取当前 ticket（`useApiClient` 返回引用保持稳定）；
  - 当 `!isLocalRuntimeBaseUrl(baseUrl)` 且 `accessToken !== null` 时：
    - 有有效 ticket → `${baseUrl}/api/projects/${projectId}/preview/__ticket/${encodeURIComponent(ticket)}/${encodedPath}`；
    - 无 ticket → 返回 `""`（**绝不回退拼 `__auth/${accessToken}`**）；
  - 当 `accessToken === null`（无鉴权测试 / Browser）→ `/api/projects/${projectId}/preview/${encodedPath}`。
- **全部消费点订阅 `usePreviewTicketReadyEpoch(projectId)`**：
  - `SandboxedHtmlFrame`（`WelcomePage` / `CustomSidePanel` / `ContentView`）、`HtmlCard`、`useCustomTheme`、`useAgentTheme`、`ContentView`（`resolveImageSrc` 与图片 `<img>`）、`ImageCard`、`MessageAttachments`、`Composer`（附件缩略图在渲染期由 `att.path` 派生 URL，不把空 URL 冻进 state）；
  - `queries/welcome-page.ts` 与 `queries/custom-side-panel.ts`：存在性校验若 URL 为空拒绝 `fetch("")`（防 `fetch("")` 命中宿主 `index.html` 200 并被 `gcTime: Infinity` 永久缓存），并在需要 ticket 时经 `enabled` 等待 `readyEpoch > 0`。

#### 3.2.2 公共 HTML 变换库与 Opaque 渲染

- 新增 `packages/app/src/lib/html-sandbox.ts`（遵守 `app/README.md`：`components/` 与 `features/` 向下依赖 `lib/`，严禁 `components/` 反向依赖 `features/`）：
  - `ensureCharset`、`ensureScrollable`、`ensureSdk`、`injectRuntimeScript`、`injectBase`、`buildFileSrcDoc`、`buildInlineSrcDoc`、`rewriteHtmlAssetsToBlobUrls`；
  - **全部 `replace` 改用函数 replacer** `(match) => ...`（同步修复 `packages/sdk/src/inject-head-script.ts`），杜绝 `$&`/`$'`/`` $` ``/`$$` 模式损坏脚本；
  - `injectBase` 对 `baseUrl` 做 HTML 属性转义（`&`/`"`/`<`/`>`）；
  - `injectRuntimeScript` 用 `JSON.stringify` + 转义 `<`/`>`/`&`/`\u2028`/`\u2029` 在 `<head>` 首位注入 `<script data-spherse-runtime>window.__SPHERSE__=...;</script>`，确保 Opaque Origin 下 `window.__SPHERSE__` 与 `spherse.runtime` 同步可用；
  - `packages/app/src/features/chat/html-card-src.ts` 薄 re-export（保持既有单测与内部导入兼容）。
- 新增共享组件 `packages/app/src/components/SandboxedHtmlFrame.tsx`：
  - 统一承载 `WelcomePage`、`CustomSidePanel`、`ContentView` 的 3 态渲染：
    1. Browser 独立 Sandbox Origin（`bridge.previewSandbox` 存在且 `ensureReady()` 成功，`getFileFrameUrl` 非空）：`<iframe src={sandboxUrl} sandbox="allow-scripts allow-same-origin allow-forms" />`；
    2. Browser 安全 Opaque 降级（`bridge.previewSandbox` 存在但 `sandboxOrigin === null` 或 `ensureReady()` 失败/超时）：读取 HTML → `DOMParser` 改写相对 `<img src>`/`<link rel="stylesheet" href>`/`<script src>`/`<audio src>`/`<video src>` 为受跟踪的 `blob:` URL（卸载 `URL.revokeObjectURL`）→ 注入 SDK 与 `window.__SPHERSE_FETCH_PROXY__ = { baseDir }` → `<iframe srcDoc={...} sandbox="allow-scripts allow-forms" />`；
    3. Desktop / Web（`bridge.previewSandbox` 为空）：等待 `readyEpoch`（需要 ticket 时）→ `<iframe src={previewUrl} sandbox="allow-scripts allow-forms" />`。
  - 全部通过 `useSdkIframeRef(projectId, baseDir)` 自动登记 `SdkIframeRegistry`。
- **`HtmlCard.tsx`**：
  - Desktop / Web：等待 `readyEpoch`（需要 ticket 时，含 inline 模式防 `<base href="">`），`buildFileSrcDoc` / `buildInlineSrcDoc` 注入 runtime script + SDK + `<base>`，渲染 `sandbox="allow-scripts allow-forms"`（彻底移除 `allow-same-origin` 与 `win.__SPHERSE__ = payload` 直写，仅留 `postMessage` 兜底）；
  - Browser 独立 Sandbox Origin：`HtmlCardRenderer` 在 `useEffect([projectId, effectiveHtml, baseDir, ...])` 中调用 `bridge.previewSandbox.registerCard({ projectId, html, baseDir })` 并在 cleanup 调 `dispose()`（**生命周期绑在 `HtmlCardRenderer` 而非单个 `<iframe>`，全屏切换无缝复用同一个 `cardId`**），渲染 `<iframe src={cardUrl} sandbox="allow-scripts allow-same-origin allow-forms" />`；
  - Browser Opaque 降级：走同款 `DOMParser` 静态资产 `blob:` 改写 + `fetch-proxy` + `sandbox="allow-scripts allow-forms"`。

---

### 3.3 `SdkIframeRegistry` 与 `UiSdkBridge` 信任收敛（`@spherse/app`）

- 新增 `packages/app/src/ui-sdk/iframe-registry.ts`：
  - 底层用 **`WeakMap<MessageEventSource, { projectId: string; baseDir?: string }>`**（GC 安全、零内存泄漏）；
  - `useSdkIframeRef(projectId, baseDir?)`：在组件内用 `useRef<Window | null>(null)` 缓存挂载时捕获的 `el.contentWindow`，卸载（React 传 `null`）或切换时精准反登记（兼容 `mergeRefs`）。
- 更新 `packages/app/src/ui-sdk/use-spherse-message-listener.ts`、`use-event-bridge.ts`、`respond.ts`、`types.ts`、`event/subscription-registry.ts`、`UiSdkBridge.tsx`：
  - 校验 `event.source` 必须命中 `getRegisteredSdkIframe(event.source)` 且 `entry.projectId === projectId`；
  - 校验 `event.origin`：
    - 若 `activeSandboxOrigin` 非空：仅允许 `event.origin === activeSandboxOrigin`；
    - 否则（Opaque Origin 模式）：仅允许 `event.origin === "null"`；
    - **彻底消除未登记帧的 `"null"` 放行**！
  - `ActionContext` 与 `EventSubscriptionRegistry` 新增 `targetOrigin`（Opaque 为 `"*"`，Sandbox Origin 为精确的 `activeSandboxOrigin`）；`EventSubscriptionRegistry` 在分发前清理已反登记或已关闭的 `source` 条目，防止未触发 `pagehide` 的泄漏。
  - 新增 `spherse:preview-fetch` 处理器（仅 Browser Opaque 降级使用，不共享 30/min UI SDK action 限流，采用独立每帧 32 并发上限；使用宿主登记的 `entry.baseDir` 作为权威相对路径基准，走 `bridge.previewSandbox.readPreviewResource`）。

---

### 3.4 Browser 独立 Sandbox Origin + Sandbox SW + MessagePort 桥（`packages/browser`）

#### 3.4.1 `HostBridge.previewSandbox` 契约（`packages/app/src/lib/host-bridge.ts`）

```ts
export interface SandboxCardDescriptor {
  projectId: string;
  html: string;
  baseDir: string;
}

export interface PreviewResourceResult {
  status: number;
  contentType: string;
  body: ArrayBuffer;
  headers?: Record<string, string>;
}

export interface PreviewSandboxHostApi {
  readonly sandboxOrigin: string | null;
  getActiveSandboxOrigin(): string | null;
  ensureReady(): Promise<boolean>;
  getFileFrameUrl(projectId: string, relPath: string, reloadKey?: number): string | null;
  registerCard(card: SandboxCardDescriptor): { url: string; dispose: () => void } | null;
  readPreviewResource(
    projectId: string,
    relPath: string,
    options?: { range?: string | null; ifNoneMatch?: string | null },
  ): Promise<PreviewResourceResult>;
}
```

#### 3.4.2 沙箱 Origin 解析（`packages/browser/src/sandbox/config.ts`）

- 读 `VITE_SANDBOX_ORIGIN`（声明于新建的 `packages/browser/src/vite-env.d.ts` 与 `.env.example`）：
  - 必须为合法 `http:`/`https:` URL 且 `url.origin !== window.location.origin`（同源则 warn 并降级 `null`）；
- 未配置且处于回环环境（`localhost` / `127.0.0.1`）：自动映射对端回环主机（`localhost` ↔ `127.0.0.1`）+ `${assetBase()}sandbox/`；
- 其余单域生产环境：返回 `null`（自动走安全 Opaque 降级）。

#### 3.4.3 独立自包含沙箱静态产物（兼容子路径部署与独立子域部署）

- 源码放置（严格纳入 `tsconfig.json` 与 `tsconfig.sw.json`）：
  - `packages/browser/src/sandbox/bridge.ts`（DOM lib，由 `tsconfig.json` 检查）→ 构建产物内联进 `dist/sandbox/bridge.html`（零外部 chunk 依赖，零 `/dev/browser/assets/...` 绝对路径）；
  - `packages/browser/src/sw/sandbox-sw.ts`（WebWorker lib，由 `tsconfig.sw.json` 检查）→ 构建产物输出为独立无外部导入的 `dist/sandbox/sandbox-sw.js`；
  - `sandbox-sw.ts` 动态从 `new URL(self.registration.scope).pathname` 计算 `scopePath`（不依赖 `import.meta.env.BASE_URL`），部署到 `https://sandbox.spherse.org/` 根目录或 `/dev/browser/sandbox/` 子路径均可直接工作。
- **Per-tab `hostId` 防劫持与多标签隔离**：
  - 每个 `host-sandbox.ts` 生成 `hostId = crypto.randomUUID()`，挂载隐藏 `<iframe src="${sandboxBaseUrl}bridge.html#hostId=${hostId}">`；
  - `bridge.ts`：
    - 若 `window.parent === window` 直接退出；
    - 校验 `event.source === window.parent`、`event.origin !== "null"` 且为 `http:`/`https:`（若构建时配置 `VITE_SANDBOX_ALLOWED_HOST_ORIGINS` 则校验白名单）；
    - 等待 `navigator.serviceWorker.ready` **并且**确保 `navigator.serviceWorker.controller` 就绪（若首次注册尚未 claim，等待 `controllerchange` 或直接向 `registration.active` 投递并等 ack）；
    - 收到宿主 `MessagePort` 后发 `{ type: "spherse:sw-port", hostId }` + `[port]` 给 SW；收到 SW `{ type: "spherse:sw-need-port", hostId }` 且匹配自身 `hostId` 时向已锁定的 `hostOrigin` 请求重发新端口。
  - `sandbox-sw.ts`：
    - 维护 `portsByHostId: Map<string, { port: MessagePort; clientId: string }>`；只允许同 `clientId` 或原 client 已销毁时替换同一 `hostId` 的端口；
    - 拦截 `{scopePath}__host/:hostId/api/projects/:projectId/preview/*`：
      - `__card/:cardId` 仅匹配文档本身（卡片 HTML 内 `<base href="{scopePath}__host/{hostId}/api/projects/{projectId}/preview/{baseDir}">`，所有相对资源与 `events.on("./...")` 自然命中标准 `/preview/{baseDir}...`）；
      - 若对应 `hostId` 端口缺失（SW 空闲重启），用 per-`hostId` 去重的 `pendingPortPromises` 向匹配 `bridge.html#hostId=...` 索要端口（5s 超时清理）；
      - 单请求 15s 超时清理 `pendingRequests`，防止内存泄漏。
- **运行期失败自动降级**：`ensureReady()` 带 5s 超时；若第三方 SW 注册失败/被 Safari ITP 或 Brave 拦截，标记 `degraded = true`，`getActiveSandboxOrigin()` 返回 `null`，`getFileFrameUrl`/`registerCard` 返回 `null`，消费端自动回落安全 Opaque `srcDoc` 模式！
- **OPFS 公共只读处理器（`packages/browser/src/sandbox/opfs-preview.ts`）**：
  - `decodeURIComponent` 裹 `try/catch`（非法转义返回 400）；
  - 经 `@spherse/core` 的 `toProjectRelativePath` 规范化路径后再过 `serverAccessPolicy.assertRead` 与 `ALLOWED_EXTENSIONS`；
  - 传输 `ArrayBuffer` 时对共享/缓存内容（如 `SDK_SOURCE`）每次新分配 `Uint8Array` buffer，防止 `Transferable` neuter 导致二次请求返回 0 字节；
  - 所有响应附 `X-Content-Type-Options: nosniff`，SVG 附 `Content-Security-Policy: sandbox`。
- **宿主 SW（`packages/browser/src/sw/index.ts`）加固**：
  - 凡命中 `/api/projects/:id/preview/*` 且 `request.mode === "navigate"` 或 `["document", "iframe", "frame", "object", "embed"].includes(request.destination)`，**不论扩展名（覆盖 HTML 与 SVG）一律返回 `403 Forbidden`**；
  - 仅放行宿主 UI 自身加载的非文档资源（`theme.css`、`<img>` 等）与非导航 `fetch`。
- **Vite & Playwright 配置**：
  - `packages/browser/vite.config.ts`：`browserResourcePlanePlugin` 为 dev/preview 提供 `/sandbox/bridge.html` 与 `/sandbox/sandbox-sw.js`（带 `Service-Worker-Allowed`）；构建产出完全自包含的 `dist/sandbox/bridge.html` 与 `dist/sandbox/sandbox-sw.js`；显式声明 `"@spherse/sdk": "*"` 依赖。
  - `packages/browser/playwright.config.ts`：preview server 绑定 `--host 127.0.0.1`，确保 macOS/Linux 上 `localhost` 与 `127.0.0.1` 均可稳定连通。

---

### 3.5 纵深防御加固

1. **Electron Main Frame IPC 守卫（`packages/desktop/electron/ipc/guard.ts`）**：
   - `handleMainFrameIpc(channel, getWindow, handler)` 校验：`const win = getWindow(); if (!win || win.isDestroyed() || event?.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error("IPC rejected: non-main frame");`
   - 接入 `ipc/` 全部 6 个模块（`registerHostPrefsIpc` 补参 `getWindow`）。
2. **Electron 导航、开窗与 WebView 锁（`packages/desktop/electron/window.ts`）**：
   - `will-navigate`：dev 校验 `target.origin === new URL(ELECTRON_RENDERER_URL).origin`；prod 校验 `target.protocol === "file:"` 且 `path.resolve(fileURLToPath(target))` 等于 `path.resolve(rendererHtmlPath)`（`win32` 大小写不敏感，天然放行 `?e2e=...#...`）。
   - `setWindowOpenHandler`：仅对 `http:`/`https:`/`mailto:`/`tel:` 调用 `shell.openExternal(url)`，统一返回 `{ action: "deny" }`。
   - `will-attach-webview`：一律 `event.preventDefault()`。
3. **`open-project-folder` 校验（`packages/desktop/electron/ipc/project.ts`）**：
   - 校验非空字符串，按 `path.resolve`（`win32` 大小写不敏感）匹配 `getOpenProjects()`，命中后使用已保存的 `entry.path` 调用 `shell.openPath` 并检查返回错误串。
4. **审批按钮 `isTrusted` 守卫（`packages/app/src/lib/trusted-event.ts` + `CommandCard.tsx` + `ApprovalCard.tsx`）**：
   - 生产代码：`export function isTrustedUserEvent(event: { nativeEvent: Event }): boolean { return event.nativeEvent.isTrusted === true; }`（零测试后门）；
   - `CommandCard` 与 `ApprovalCard` 批准按钮要求 `isTrustedUserEvent(e)` 才调用 `onRespondApproval(id, true)`；单测直接测 `isTrustedUserEvent` 并在 `ToolCards.test.tsx` mock 该 helper，Playwright E2E 测真实用户点击。
5. **`BrowserView` 全入口端口排除（`packages/app/src/features/browser/open-external-url.ts` 等）**：
   - `isLoopbackUrl(url, excludedOrigins?)` 强制 `http:`/`https:`，对排除列表中的回环 origin 按有效端口拒绝全部回环别名（`localhost` / `127.0.0.1` / `::1`）；
   - 抽 `useExcludedBrowserOrigins()`，在 `openExternalUrl`、`useOpenExternalLink`、`ui-sdk/handlers/open-external-link.ts`、`BrowserPage.tsx`、`BrowserToolbar.tsx`、`BrowserView.tsx` 全部统一应用。

---

## 4. SDK Fetch Proxy（仅 Browser Opaque 降级启用）

- `packages/sdk/src/runtime/fetch-proxy.ts`：
  - 仅在 `window.__SPHERSE_FETCH_PROXY__` 为 truthy（仅 Browser Opaque 降级模式由宿主注入）时包装 `window.fetch`；
  - 支持 `string | URL | Request` 入参；仅拦截相对路径（`./`、`../` 或非 `http:`/`https:`/`data:`/`blob:` 的相对路径），将 `{ type: "spherse:preview-fetch", requestId, path, method }` 发往 `window.parent`；
  - 收到 `{ type: "spherse:preview-fetch-response", requestId, ok, status, headers, body }` 后，对 `204`/`205`/`304` 传 `null` body、其余传 `body` 构造原生 `Response` 返回；
  - `packages/sdk/src/runtime/events.ts`：若 `document.baseURI === "about:srcdoc"` 且存在 `window.__SPHERSE_FETCH_PROXY__?.baseDir`，基于该 `baseDir` 解析 `./` / `../` 相对订阅路径。

---

## 5. 验证策略

1. **全仓库基线**：`npm run verify`（lint + build + typecheck + unit tests + check:i18n）
2. **受影响与新增单元测试**：
   - `packages/contracts`：`preview-contracts.test.ts`
   - `packages/sdk`：`events.test.ts`（`__ticket/` 与 `baseDir`）、`inject-head-script.test.ts`（`$` 字符保真）、`fetch-proxy.test.ts`
   - `packages/server`：`preview-tickets.test.ts`、`preview.test.ts`（ticket 分权、跨项目 401、调 API/WS 401、CORS、HTML/SVG CSP、日志脱敏、bodyless POST）
   - `packages/app`：`preview-ticket-store.test.ts`、`iframe-registry.test.ts`、`html-sandbox.test.ts`、`use-spherse-message-listener.test.ts`、`trusted-event.test.ts`、`open-external-url.test.ts`、`SandboxedHtmlFrame.test.tsx`，并更新既有受影响测试（`api-adapter.test.ts`、`useCustomTheme.test.tsx`、`ToolCards.test.tsx`、`use-event-bridge.test.tsx` 等）
   - `packages/browser`：`sandbox-config.node.test.ts`、`opfs-preview.node.test.ts`
   - `packages/desktop`：`ipc/guard.test.ts`、`window-security.test.ts`、`ipc/project.test.ts` 等
3. **受影响与新增 E2E**：
   - Electron E2E：`ui-sdk.spec.ts`、`ui-sdk-bridge.spec.ts`、`ui-sdk-data-crud.spec.ts`、`ui-sdk-html-card.spec.ts` + 新增 `iframe-sandbox-security.spec.ts`（验证卡片无法读 `window.parent.electronAPI`、无法用 ticket 调 `/api/*` 或 `/ws/rpc`、同步 `window.__SPHERSE__` 可用、相对资源与 `fetch` 正常）
   - Browser Playwright E2E：`packages/browser/e2e/browser-runtime.spec.ts`（验证真实 `localhost` ↔ `127.0.0.1` 独立 Sandbox Origin 渲染 HTML + SVG 相对资源 + `spherse.uploadFile` + 宿主 SW 拦截直接 HTML/SVG 导航 403 + 卡片无法访问宿主 OPFS 与 `window.parent` DOM）

---

## 6. Design Review 处理记录（2026-12-08）

- **C1**：`sandbox-sw.js` 改用 per-tab `hostId` + `portsByHostId` Map + `__host/:hostId/` 路径前缀，杜绝跨站端口劫持与多标签互踩；`bridge.ts` 校验 `window.parent !== window`、`event.source === window.parent` 与合法 http(s) origin。✅
- **C2**：Browser 宿主 SW 对 `/preview/*` 全部导航/文档/iframe/object/embed 请求一律 403（覆盖 SVG XSS）；Fastify 与 OPFS 均对 `image/svg+xml` 附 `CSP: sandbox`。✅
- **C3**：`PreviewTicketStore` 用 `readyEpoch` 替代直接订阅 ticket 字符串，静默续签不触发已打开 iframe 重刷或主题闪烁。✅
- **C4**：`dist/sandbox/bridge.html` 与 `dist/sandbox/sandbox-sw.js` 彻底自包含（零 `/dev/browser/assets` 绝对路径，动态 `self.registration.scope`）；Playwright preview 显式绑定 `127.0.0.1`。✅
- **C5**：Electron `will-navigate` 生产态用 `fileURLToPath` + `path.resolve`（win32 大小写不敏感）匹配，兼容 `?e2e=...#...` 与路径编码。✅
- **C6**：`inject-head-script.ts` 与 `html-sandbox.ts` 全部改用函数 replacer，`injectBase` 做属性转义。✅
- **I1–I10**：`isLoopbackUrl` 全别名/协议/全入口加固；全量 `getPreviewUrl` 消费点接入 `readyEpoch` 且禁 `fetch("")`；`ensureReady()` 5s 超时自动降级 + `controllerchange` 等待 + Transferable 新分配 buffer；`__card/:cardId` 仅文档 + `<base>` + `HtmlCardRenderer` 生命周期复用；Opaque 降级补 `baseDir`/`<script src>`/`DOMParser`/`204/304`；`WeakMap` `SdkIframeRegistry` + `targetOrigin` + 订阅清理；`PreviewTicketBridge` 指数退避 + bodyless POST；`serializers.req` 同步脱敏；Electron `registerHostPrefsIpc(getWindow)` 与测试适配；`trusted-event.ts` 零后门可测方案。✅
- **M1–M6 & m1–m3**：全部纳入对应章节。✅
