# Plan: Feature Gate、Surface 术语统一与响应式基建收口

关联设计：`docs/dev/infra/2026-12-06-feature-gate-and-surface-infra/design.md`

## 任务拆分

### 1. 响应式与输入原语 + 四维 Feature Gate 基础设施
- [x] 新增 `packages/app/src/hooks/media-query-store.ts`（单例 `matchMedia` 订阅、同步初值、`boundMatchMedia` 变更检测自动重绑、可选 `addEventListener?.`）
- [x] 新增 `packages/app/src/hooks/use-viewport.ts`（`Viewport = "wide" | "narrow"`、`VIEWPORT_NARROW_BREAKPOINT = 768`、`getViewport`、`subscribeViewport`、`useViewport`）并删除 `hooks/use-mobile.ts`
- [x] 新增 `packages/app/src/hooks/use-pointer.ts`（`Pointer = "fine" | "coarse"`、`getPointer`、`subscribePointer`、`usePointer`）并删除 `hooks/use-coarse-pointer.ts`
- [x] 新增 `packages/app/src/test/match-media.ts`（`stubMatchMedia` 辅助）与纯逻辑/hook 单测 `use-viewport.test.ts`、`use-pointer.test.ts`
- [x] 重写 `packages/app/src/lib/feature-registry.ts`（29 个 `FeatureName`、`FeatureEnv`、`FeatureRule`、`FEATURE_RULES`、`isFeatureEnabled`、`getFeatureEnv`）与 `packages/app/src/lib/use-feature.ts`（按 `rule.viewport` / `rule.pointer` 按需 `useSyncExternalStore` 订阅）
- [x] 更新 `packages/app/src/lib/feature-registry.test.ts`（含四维矩阵、预留 `runtimeCapabilities` 与按需订阅不重渲染测试）

### 2. `HostBridge` 契约与三壳迁移
- [x] 更新 `packages/app/src/lib/host-bridge.ts`：`HostKind` → `Surface = "desktop" | "web" | "browser"`，`HostBridge.kind` → `surface`，删除 `HostCapabilities` 与 `capabilities`，新增 `OpenProjectMode`、`StartupPolicy`、`ProjectHostApi.openMode`、`HostBridge.startup`
- [x] 更新 `packages/desktop/src/host-bridge-electron.ts`（`surface: "desktop"`、`openMode: "directory"`、移除 `ELECTRON_CAPABILITIES`）
- [x] 更新 `packages/web/src/host-bridge-web.tsx`（`surface: "web"`、`startup`、移除 `WEB_CAPABILITIES`）
- [x] 更新 `packages/browser/src/host-bridge-browser.tsx`（`surface: "browser"`、`openMode: "create-name"`、`startup`、移除 `BROWSER_CAPABILITIES`）
- [x] 更新 `packages/app/src/test/host-bridge.ts`（`surface: "desktop"`、移除 `capabilities`）

### 3. 消费点迁移与三端门控补齐
- [x] 应用壳与布局：`App.tsx`（消费 `bridge.startup`）、`pages/OnboardingPage.tsx`（`remote-connection`）、`layouts/ProjectScope.tsx`（顶层 `remote-connection`）、`layouts/ProjectRuntimeBridges.tsx`（`BrowserManager` 改 `<FeatureGate feature="floating-browser">`）、`components/ui/sidebar.tsx`（`useViewport()`）
- [x] UI SDK 收口：`ui-sdk/types.ts`（`featureEnv`）、`ui-sdk/use-spherse-message-listener.ts`（实时 `getFeatureEnv`）、新增 `ui-sdk/use-dispatch-action.ts`、`ui-sdk/index.ts` 导出；更新 `open-chat.ts`、`open-file.ts`、`float-content.ts`、`open-external-link.ts`（传入 `navigate` + `featureEnv`）、`upload-file.ts`（`file-upload` 门控返 `not_supported`）
- [x] 浮窗与回环浏览器：`useFloatingSessionId`（按 `floating-chat` 门控返 `null`）、`useFloatedFilePaths`（按 `floating-content-browser` 门控返空集）、`open-external-url.ts`（必填 `navigate` + 宽屏浮窗/窄屏直跳 `BrowserPage` + 点击时懒调 `getFeatureEnv`）、`BrowserToolbar.tsx`（可选 `onToggleMode`）、`BrowserPageView.tsx`（按 `floating-browser` 传 `onToggleMode`）、清理零消费的 `use-browsed-urls.ts`
- [x] 面板与交互：`SidePanel`、`ContentBrowser`、`Chat`（`QuickLinkPanel` `resolveQuickLinkAction`）、`Composer`（`usePointer() === "coarse"`）、`TabBar`（`pointer === "fine"`）、`split-pane/hooks.ts`（`useSplitPaneAvailable` 直接复归 `useFeature("content-split-pane")`）
- [x] Onboarding & ProjectSwitcher：`features/onboarding/OnboardingPage.tsx`（`openMode === "create-name"` + `showMarket` 单/双列网格）、`use-project-actions.ts`（`openMode === "create-name"`）、`ProjectSwitcher.tsx`（`close-project` 门控、移除 `content.editable`）、`web-disconnect/index.tsx`（顶层 `remote-connection && Boolean(bridge.clearConnection)`）
- [x] Agent / MCP / Skill / File / Settings / Debug：
  - `AgentDialogForm.tsx` & `ToolPicker.tsx`（`prompt-marketplace` 门控含外层容器与弹窗；`agent-tool-run-command` 隐藏且拆分 `hasAnyAdvancedTool` / `hasVisibleAdvancedTool` 保 `yolo`）
  - `McpDialog.tsx` & `McpServerForm.tsx` & `mcp-form-helpers.ts`（`agent-mcp-stdio` 门控、新建默认 `"http"`、编辑历史 `stdio` 保留选中态）
  - `SkillPanel`（`skill-marketplace` + 条件渲染 `<MarketplaceDialog />`、`skill-local-install`、移除 `content.editable`）
  - `UserFilePanel`（`file-upload` 门控 `uploadsEnabled`、移除 `content.editable`、用 `useDispatchAction`）
  - `AgentSessionList` & `StartSessionPopover`（改用 `useDispatchAction`）
  - `UnsupportedFileCard`（`file-download` 双检 + `open-file-external` + 空按钮容器隐藏）
  - `SettingsTabs`（`mobile-access` + `desktop-prefs` 与通道双守）
  - `UpdateChecker` & `use-update-checker.ts` & `UpdateNoticeBridge`（`app-updater`、`pwa-cache-update`、`remote-connection`、`getConnectionInfo` 守卫）
  - `DebugTools`（`debug-tools` 门控 + 依赖数组修复）

### 4. i18n 清理、结构守卫与测试补全
- [x] 从 `packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts` 移除无引用的 `settings.browserVersion`
- [x] 删除 `packages/app/src/lib/host-capabilities.structure.test.ts`，新增 `packages/app/src/lib/feature-gate.structure.test.ts`（零死 Feature Flag + 禁止业务代码访问/解构 `surface`）
- [x] 更新受影响的单测并补充新行为测试（`SplitLayout.test.tsx`、`SidePanel.test.tsx`、`Composer.test.tsx`、`AgentDialogForm.test.tsx`、`McpDialog`、`ProjectSwitcher`、`SkillPanel`、`UnsupportedFileCard`、`BrowserPageView`、`UpdateChecker`、`ui-sdk/handlers/*`、`useFloatingSessionId` 等）

### 5. 验证、Commit、Code Review 与 Doc-Sync
- [x] 执行 `npm run verify` 全绿
- [x] 按影响面执行受影响的 Electron E2E specs（58/58）及 Browser E2E（2/2）
- [x] Commit 实现并按 `code-review` skill 派 subagent 审查，处理反馈
- [x] 按 `doc-sync` skill 同步 `docs/official/*`、`packages/app/README.md`、`packages/presets/skills/spherse-use-ui-sdk/SKILL.md`（并 rebuild `@spherse/presets`）、新增 `ADR-0020` 及索引、更新 `docs/dev/backlog.md` 登记隐藏的 browser 功能清单
- [x] 复跑 `npm run verify`，通知 `t4` 并向用户汇报
