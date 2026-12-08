# ADR-0023：内嵌 HTML iframe 三端沙箱隔离

- **状态**：accepted
- **日期**：2026-12-08
- **影响**：`@spherse/contracts`、`@spherse/sdk`、`@spherse/server`、`@spherse/app`、`@spherse/desktop`、`@spherse/browser`、`@spherse/web`

## 背景

`HtmlCard`、`WelcomePage`、`CustomSidePanel` 与 `ContentView` HTML 预览此前使用 `sandbox="allow-scripts allow-same-origin"`（或无 `sandbox`）并与宿主共享 Origin，且预览 URL 直接携带主 `serverToken`（`__auth/:token`）。不受控 HTML 脚本可读取宿主 `window.parent` / `localStorage` / OPFS / `electronAPI`、移除自身 `sandbox` 或滥用主鉴权凭据与同站云端 Cookie。

## 决策

- **Desktop / Web 统一 Opaque Origin + Scoped Preview Ticket**：全部内嵌 HTML iframe 移除 `allow-same-origin`（统一 `sandbox="allow-scripts allow-forms"`）；server 新增 `POST /api/projects/:projectId/preview-ticket` 签发项目级只读 GET/HEAD 短期票据（4h TTL，仅用于 `/preview/__ticket/:ticket/*`，拒绝访问 `/api/*` 与 `/ws/rpc`，并向 HTML/SVG 返回 `CSP: sandbox`）；旧 `/preview/__auth/:token/*` 暂留兼容并计入 backlog 择机清理
- **Browser 端采用独立 Sandbox Origin + 自动降级 Opaque**：独立 Sandbox Origin（`VITE_SANDBOX_ORIGIN`，本地开发自动推导 `localhost` ↔ `127.0.0.1`）承载 `bridge.html` + `sandbox-sw.js`，经 `MessagePort` + `bridgeSecret` 向宿主读取 OPFS 预览资源；宿主 SW 对 `/preview/*` 导航与文档/iframe/object/embed 请求一律 403；独立沙箱不可用时自动降级为 Opaque `srcDoc` + `DOMParser` 资产重写（SVG 转 `data:`、禁 HTML/SVG 宿主 `blob:`）+ SDK `fetch-proxy`，永不回退宿主同源
- **UI SDK 与宿主纵深防线**：`window.__SPHERSE__` 改由构建期 `<script data-spherse-runtime>` 内联 + `postMessage` 下发；`UiSdkBridge` 改用 `SdkIframeRegistry` 校验已登记 `event.source` 与允许 origin；Electron 全量 `ipcMain` 加主框架校验、窗口加导航与弹窗锁、审批按钮校 `isTrusted`、`BrowserView` 排除宿主与 server loopback 端口

## 后果

- 恶意 HTML 卡片在三端均无法访问宿主 DOM、存储、主 `serverToken`、同站 Cookie 或 Electron IPC
- Opaque iframe 下卡片内本地 `localStorage` / `IndexedDB` 不再持久，状态持久化统一依赖 `window.spherse.data.*`
- Browser 生产部署需配置独立 Sandbox Origin 并同布 `dist/sandbox/` 静态资产；未配置时自动降级为安全 Opaque 模式

## 原始记录

`docs/dev/features/2026-12-08-html-card-sandbox-isolation/design.md`
