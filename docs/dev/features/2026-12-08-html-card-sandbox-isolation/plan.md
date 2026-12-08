# HTML 卡片与内嵌预览 iframe 沙箱隔离实施计划

关联设计：`docs/dev/features/2026-12-08-html-card-sandbox-isolation/design.md`

## 任务清单

### Phase 1：契约、SDK 与服务端 Scoped Preview Ticket
- [x] `packages/contracts`：新增 `src/preview.ts`（`previewTicketResponse` / `parsePreviewTicketResponse`），导出至 `src/index.ts`，补单测 `preview-contracts.test.ts`
- [x] `packages/sdk`：修复 `inject-head-script.ts` `$` 模式函数 replacer；`events.ts` 支持 `__ticket/` 前缀剥离与 `baseDir` 回退；新增 `fetch-proxy.ts`（按显式开关代理相对 `fetch`）并接入 `runtime/index.ts`；补单测
- [x] `packages/server`：新增 `src/preview-tickets.ts`（`PreviewTicketManager` + `timingSafeEqual`）；更新 `middlewares/auth.ts`、`middlewares/cors.ts`、`routes/preview.ts`（`POST /preview-ticket`、`GET /preview/__ticket/:ticket/*`、HTML/SVG CSP + nosniff）、`routes/index.ts`、`registry.ts`（注销项目作废 ticket）、`index.ts`（`redactPreviewUrl` 同步覆盖 `serializers.req` 与 `onResponse`）；补全单测

### Phase 2：Renderer 侧 Ticket 生命周期、Opaque iframe 与 `SdkIframeRegistry`
- [x] `packages/app`：`lib/host-bridge.ts` 新增 `PreviewSandboxHostApi`（同步更新 `src/test/host-bridge.ts`）
- [x] `packages/app`：新增 `stores/preview-ticket-store.ts`（`readyEpoch` 语义 + `clearProject`）、`layouts/PreviewTicketBridge.tsx`（退避重试 + 静默续签 + 重连补签），接入 `ProjectRuntimeBridges.tsx` 与 `layouts/project-lifecycle.ts`
- [x] `packages/app`：`lib/rpc/api-adapter.ts` 与 `lib/use-connection.ts` 接入 `getPreviewTicket`；更新 `useCustomTheme`、`useAgentTheme`、`ImageCard`、`MessageAttachments`、`Composer`、`queries/welcome-page.ts`、`queries/custom-side-panel.ts` 消费 `readyEpoch` 且禁空 URL `fetch("")`
- [x] `packages/app`：新增 `lib/html-sandbox.ts`（函数 replacer、属性转义、构建期 `injectRuntimeScript`、`DOMParser` 资产 `blob:` 改写）；薄保留 `features/chat/html-card-src.ts` re-export
- [x] `packages/app`：新增 `ui-sdk/iframe-registry.ts`（`WeakMap` + `useSdkIframeRef`）；更新 `use-spherse-message-listener.ts`、`use-event-bridge.ts`、`respond.ts`、`types.ts`、`subscription-registry.ts`、`UiSdkBridge.tsx`（校验 `event.source` + `origin` + `targetOrigin` + `spherse:preview-fetch` 并发限流）
- [x] `packages/app`：新增 `components/SandboxedHtmlFrame.tsx`，改造 `WelcomePage`、`CustomSidePanel`、`ContentView`（补 `sandbox`）、`HtmlCard`（去 `allow-same-origin`、去 `win.__SPHERSE__` 直写、支持 Browser Sandbox Origin 与 Opaque 降级）

### Phase 3：Browser 2A 独立 Sandbox Origin + Sandbox SW + MessagePort 桥
- [x] `packages/browser`：`.env.example`、`package.json` 补 `@spherse/sdk`；更新 `tsconfig.sw.json`
- [x] `packages/browser`：新增 `src/sandbox/config.ts`、`src/sandbox/opfs-preview.ts`（`toProjectRelativePath` + `serverAccessPolicy` + `ALLOWED_EXTENSIONS` + `URIError` 保护 + 新建 Transferable buffer）、`src/sandbox/host-sandbox.ts`（per-tab `hostId` + `MessagePort` + 5s 超时自动降级 + `cardRegistry`）
- [x] `packages/browser`：新增 `src/sandbox/bridge.ts` 与 `src/sw/sandbox-sw.ts`（`portsByHostId` + SW 休眠自动续连 + 动态 `scopePath`）；更新 `vite.config.ts` 构建自包含 `dist/sandbox/bridge.html` & `dist/sandbox/sandbox-sw.js` 与 dev/preview 中间件；更新 `playwright.config.ts` 绑定 `127.0.0.1`
- [x] `packages/browser`：加固 `src/sw/index.ts`（拒绝所有 `/preview/*` 的 navigate/document/iframe/object/embed 请求 + SVG `CSP: sandbox`）；接入 `host-bridge-browser.tsx`
- [x] `packages/browser`：补充单测与更新 `e2e/browser-runtime.spec.ts`

### Phase 4：Electron & UI 纵深防线
- [x] `packages/desktop`：新增 `electron/ipc/guard.ts`（`sender === webContents && senderFrame === mainFrame`），接入 `ipc/{index,project,mobile,debug,host-prefs,skill,updater}.ts`；加固 `open-project-folder` 仅允许已打开项目根并校验返回值
- [x] `packages/desktop`：加固 `electron/window.ts`（`will-navigate` dev/prod 校验、`setWindowOpenHandler`、`will-attach-webview`）
- [x] `packages/app`：新增 `lib/trusted-event.ts` 并接入 `CommandCard.tsx` / `ApprovalCard.tsx`；加固 `features/browser/open-external-url.ts` 与全部 6 处调用点（`BrowserPage`、`BrowserToolbar`、`BrowserView`、`useOpenExternalLink`、`open-external-link.ts`）
- [x] `packages/desktop`：补齐 Electron 单元与安全隔离 E2E 测试，更新 `ui-sdk.spec.ts` 走真实 iframe

### Phase 5：全量验证、Code Review 与收尾 PR
- [x] 执行 `npm run verify`（lint + build + typecheck + unit + check:i18n）全部通过
- [x] 执行受影响 Electron E2E 与 Browser Playwright E2E 全部通过
- [ ] Commit 实现并加载 `code-review` skill 派 subagent 审查，逐条处理反馈
- [ ] 加载 `doc-sync` skill 同步官方架构文档、目录索引、skills 与 `backlog.md`
- [ ] Push 分支、创建 PR 并在 PR 评论区贴出分级 review report，执行 `hc send t4` 汇报 PR 链接
