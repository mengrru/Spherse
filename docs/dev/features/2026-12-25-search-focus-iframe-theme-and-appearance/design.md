# 搜索框自动聚焦、HTML iframe 暗色闪白与 color-scheme 根治、全端外观选项

## 背景

本设计文档覆盖 3 项紧密关联的前端体验优化：

1. **搜索框移动端自动聚焦**：全局搜索入口迁入 `ProjectSwitcher` 下拉菜单后，电脑端可自动聚焦输入框，但移动端点击「搜索」后搜索框无法自动获得焦点（也无法顺畅呼出软键盘）。
2. **HTML iframe 暗色模式闪白与 `color-scheme` 根治**：此前 `310f7bea` 为 `FloatingPanelItem` 硬编码 `style={{ colorScheme: "light" }}` 并从 quickstart 模板移除 `color-scheme`，但宿主 `styles.css` 从未声明 `color-scheme`、`HtmlCard` 与 `BrowserView` 缺少加载淡入遮罩，导致暗色模式下加载 HTML 闪白，且用户/AI 编写的声明 `color-scheme: light dark` / `dark` 的透明 HTML 仍会被浏览器强涂不透明黑底。
3. **Browser / Web 端「设置 > 通用」开放「外观」选项**：当前 `theme` 归在 `DesktopPrefs` 下并受 `desktop-prefs`（`DESKTOP_ONLY`）门控，且 `styles.css` 纯依赖 `@media (prefers-color-scheme: dark)`，导致 Browser 与 Web 端无法在设置中切换亮色/暗色/跟随系统。

---

## 设计

### 1. 搜索框自动聚焦（重点根治移动端）

#### 根因
- **移动端 User Activation 限制**：iOS Safari / PWA 与部分 Android 浏览器要求 `input.focus()` 必须在用户点击事件的**同步调用栈**内执行。当前路径经过三重异步边界：`ProjectScope` 用 `lazyWithRetry` 异步加载 `GlobalSearchDialog` → React 异步 commit → Base UI `DialogPopup` 通过 `useIsoLayoutEffect` → `queueMicrotask` → `enqueueFocus`（`requestAnimationFrame`）延迟聚焦。
- **菜单关闭 `finalFocus` 竞态**：`ProjectSwitcher` 的 `DropdownMenuContent` 与两个 `DropdownMenuSubContent` 默认 `returnFocus={true}` 且带 100ms 退出动画；窄屏 `SidePanel` 监听 `globalSearchOpen` 立即 `hideMobile()` 挂 `inert`。菜单关闭结束时的 `FloatingFocusManager` cleanup 可能将焦点抢回触发按钮。

#### 方案
1. **静态导入 `GlobalSearchDialog`**：在 `packages/app/src/layouts/ProjectScope.tsx` 中改为直接静态导入 `GlobalSearchDialog`（仅 ~224 行，无专属重依赖；`ProjectScope` 本身已是懒加载 chunk），消除首次打开的异步 chunk 空窗期。
2. **抑制菜单打开弹窗时的焦点归还**：
   - 在 `packages/app/src/features/project-panel/ProjectSwitcher.tsx` 中新增 `suppressMenuReturnFocus` boolean state（`DropdownMenu` `onOpenChange(open)` 在 `open === true` 时重置 `false`）；
   - 点击会打开 React Dialog 的菜单项（搜索、四个项目设置弹窗、完整备份确认、市场、以及 `isCreateNameMode` 下的新建本地项目）时调用 `setSuppressMenuReturnFocus(true)`；
   - 给 `DropdownMenuContent` 及两个 `DropdownMenuSubContent` 统一传 `finalFocus={suppressMenuReturnFocus ? false : undefined}`。不使用函数形式（避免 Base UI `FloatingFocusManager` 将其视为 `hasExplicitReturnFocus` 从而绕过 `outsidePress` 防抢焦保护）。
3. **点击搜索同步挂载 + 手势栈内同步聚焦**：
   - `GlobalSearchDialog` 保留 `inputRef` 与 `<DialogContent initialFocus={inputRef}>`，不加 `autoFocus` 或挂载时提前抢焦的 callback ref（保证桌面端 `Cmd/Ctrl+P → Escape` 能正常把焦点归还给原焦点元素）；给 `<Input>` 加上 `data-global-search-input` 标记；
   - `ProjectSwitcher` 点击「搜索」时执行 `flushSync(() => openGlobalSearch(true))` 后紧接着调用 `document.querySelector<HTMLInputElement>("[data-global-search-input]")?.focus({ preventScroll: true })`。此时 `DialogPortal` 挂载与 `FloatingFocusManager` 的 `useIsoLayoutEffect`（记录原焦点）均已在 `flushSync` 内完成，且仍在用户 `click` 同步调用栈内，满足 iOS Safari / Android Chrome User Activation 约束。

---

### 2. HTML iframe 暗色模式闪白与 `color-scheme` 根治

#### 第一性原理
按 W3C CSS Color Adjustment 规范与 Chromium/WebKit 实现：
- `<iframe>` 透明绘制的充要条件是：**宿主 `<iframe>` 元素的 used color-scheme === 内部文档根元素的 used color-scheme**。
- 一旦不一致，浏览器强制给 iframe 根画布涂上内部文档对应 scheme 的不透明 `Canvas` 底色（`light` → 白，`dark` → 黑）。
- 未加载完成的 `about:blank` 初始文档默认 `light`，若宿主为 `dark` 且 iframe 未遮罩，首帧即暴露白框。

#### 方案（不污染 `@spherse/sdk` 运行时）
1. **宿主声明 `color-scheme`**：在 `styles.css` 与文档主题同步逻辑中，让宿主 `<html>` 随当前生效外观正确声明 `color-scheme: light` 或 `color-scheme: dark`（与第 3 项统一）。
2. **移除硬编码 `colorScheme: "light"`**：删除 `packages/app/src/features/floating-panels/FloatingPanelItem.tsx` 中的 `style={{ colorScheme: "light" }}`，所有 `<iframe>` 自然继承宿主 `color-scheme`。
3. **补齐 `HtmlCard` 与 `BrowserView` 首帧防闪白**：
   - 在 `packages/app/src/features/chat/HtmlCard.tsx` 中接入现有 `useFadeReveal`（与 `SandboxedHtmlFrame` 一致：初始 `opacity-0`，`onLoad` 后淡入，450ms 保底显示）：
     - `BrowserCardState` 的 `opaque-srcdoc` 分支增加单调 `seq`；`file_path` 抓取成功递增 `fetchSeq`；
     - 收紧 `runtime` `useMemo` 依赖为 `[agent?.sessionId, agent?.agentId, projectId]`，避免上游对象引用变化导致 sandbox 重跑与误重播；
     - `revealKey` 包含 `${projectId}:${expanded ? "fs" : "inline"}:${collapsed ? "1" : "0"}:` + 分支唯一键（sandbox: `url` / `seq` / `kind`；file: `card.file_path + readyEpoch + (fetchError ? "err" : fetchSeq)`；inline: `readyEpoch + previewBaseUrl + card.html`）；
     - 5 条 `<iframe>` 分支全部绑定 `className={reveal.className}`、合并 `onLoad`（`reveal.onLoad()` + `postRuntimeMessage`）、`onError`、`onAnimationStart`、`onAnimationEnd`；不影响 `isImage` 的 `<img>`。
   - 在 `packages/app/src/features/browser/BrowserView.tsx` 中同步接入 `useFadeReveal(`${url}:${refreshKey}`)`，避免暗色模式加载 loopback 页面闪白。
4. **恢复 quickstart 模板标准 `color-scheme` 声明**：
   - 恢复 `packages/presets/templates/quickstart/floating-assistant.html` 与 `side-panel.html` 中的 `:root { color-scheme: light dark; }`、`:root[data-theme="light"] { color-scheme: light; }`、`:root[data-theme="dark"] { color-scheme: dark; }`；
   - 运行 `packages/presets` 同步脚本更新 `src/generated/quickstart.ts` 与 `src/generated/preset-skills.ts`，更新 `packages/presets/__tests__/sync-templates.test.ts` 断言；
   - 更新 `packages/presets/skills/spherse-guide/SKILL.md` 与 `packages/presets/skills/spherse-write-html/SKILL.md`，推荐标准 W3C 写法。
5. **保持 `@spherse/sdk` 纯净**：不在 SDK 运行时修改页面内联样式。

---

### 3. 全端（Desktop / Browser / Web）「设置 > 通用」开放「外观」选项

#### 契约与存储统一
1. **`@spherse/contracts`（`packages/contracts/src/host.ts`）**：
   - `GeneralPrefs` 新增可选 `theme?: ThemeMode`；
   - `DesktopPrefs` 收敛为 `{ debugToolsEnabled: boolean; closeToTray: boolean }`。
2. **Desktop 主进程（`packages/desktop/electron/settings.ts` & `migrate-legacy-settings.ts`）**：
   - 抽取共享 `normalizeThemeMode` helper；
   - `HostPrefsData` 显式收紧 `theme: ThemeMode`（`extends Omit<GeneralPrefs, "theme">, DesktopPrefs { theme: ThemeMode }`）；
   - `getHostPrefs()` 对存储值归一化 `theme`；
   - `getGeneralPrefs()` 返回 `{ locale, tabsEnabled, theme }`；
   - `saveGeneralPrefs(prefs)`：仅当 `prefs.theme !== undefined` 时归一化并更新 `theme` + 调用 `applyThemeSource(nextTheme)`，缺省保留 `current.theme`；
   - `getDesktopPrefs()` / `saveDesktopPrefs()` 仅读写 `debugToolsEnabled` 与 `closeToTray`。
3. **Browser & Web 壳（`packages/app/src/lib/shell-utils.ts`）**：
   - `createLocalStoragePrefsApi` 读取侧返回归一化后的 `theme`（缺省 `"system"`）；`savePrefs` 中仅当 `prefs.theme !== undefined` 时归一化写入，不因 `undefined` 抹除既有 `theme`。
4. **`useSettingsStore`（`packages/app/src/stores/settings-store.ts`）**：
   - `loadPrefs` 从 `general?.theme` 归一化加载 `theme`（回退 `"system"`）；
   - `setTheme`、`changeLocale`、`setTabsEnabled` 统一经 `bridge.prefs.savePrefs({ locale, tabsEnabled, theme })` 持久化；
   - `persistDesktopPrefs` 仅保存 `debugToolsEnabled` 与 `closeToTray`。

#### 宿主主题应用与防 FOUC
1. **`packages/app/src/styles.css`**：
   - `:root` 增加 `color-scheme: light;`；
   - 暗色 `--sp-*` token 与 `color-scheme: dark;` 使用零特异性 `:where()` 保持 `(0, 1, 0)`，确保完全兼容所有既有用户 `.spherse/theme.css`：
     - `@media (prefers-color-scheme: dark) { :root:where(:not([data-theme="light"])) { color-scheme: dark; ... } }`
     - `:root:where([data-theme="dark"]) { color-scheme: dark; ... }`
   - 维持全仓不挂 `.dark` class。
2. **`packages/app/src/lib/document-theme.ts` & `App.tsx`**：
   - 新建 `packages/app/src/lib/document-theme.ts`，提供 `normalizeThemeMode`、`resolveColorScheme`（由 `ui-sdk/host-snapshot.ts` 复用，遵守 `ui-sdk -> lib` 方向）与 `applyDocumentTheme(theme: ThemeMode)`：
     - `theme === "light" | "dark"`：写 `dataset.theme = theme`、`style.colorScheme = theme`，并将所有 `meta[name="theme-color"]` 的 `content` 统一为 `#fafafa`（light）或 `#171717`（dark）；
     - `theme === "system"`：`delete dataset.theme`、清空 `style.colorScheme = ""`（交由 CSS `@media (prefers-color-scheme: dark)` 动态跟随 OS，包括 `SingleInstanceGate` 阻塞页），并按 `media` 恢复 `meta[name="theme-color"]` 的浅/深默认值。
   - 在 `App.tsx` 的 `initializing`/`restoreError` early return 之前挂载 `useEffect`：仅在 `loaded === true` 时调用 `applyDocumentTheme(theme)`，避免 `loadPrefs` 完成前以默认 `"system"` 洗掉 `<head>` 防 FOUC 脚本已设好的 `data-theme` 造成二次闪屏。
3. **Browser & Web 首帧防 FOUC 脚本**：
   - `packages/browser/index.html`：`<head>` 同步内联脚本按 `"%BASE_URL%"` 复刻 `storageKeyScope()`（`!b || b === "/" || b === "./"` → `""`，否则 `":" + b.split("/").filter(Boolean).join("-")`）读取 `localStorage` 中 `spherse:prefs${scope}`；
   - `packages/web/index.html`：`<head>` 同步内联脚本按 `location.pathname === "/dev/web" || location.pathname.startsWith("/dev/web/")` 复刻 `resolveScopedStorageKey` 读取 `spherse:prefs` / `spherse:prefs:dev`；
   - 两端脚本均 `try/catch` 容错，仅当读取到 `"light"` 或 `"dark"` 时写入 `dataset.theme`、`style.colorScheme` 与覆写 `meta[name="theme-color"]`；`"system"` 或无值时不做 inline 覆写，由 CSS 媒体查询原生生效。
4. **设置面板 UI（`packages/app/src/features/settings/index.tsx`）**：
   - 将「外观」`<Field>` 从 `{desktopPrefsEnabled && ...}` 移至「语言」下方，Desktop / Browser / Web 全端通用显示；三语 i18n key 已齐备。

#### 文档同步范围
- `docs/official/architecture/theming.md`
- `packages/presets/skills/spherse-create-ui-theme/SKILL.md`
- `packages/presets/skills/spherse-create-agent-chat-theme/SKILL.md`
- `packages/presets/templates/agent-theme-template.css`
- `packages/presets/skills/spherse-guide/SKILL.md`
- `packages/presets/skills/spherse-write-html/SKILL.md`
- 重新生成 `packages/presets/src/generated/{quickstart,preset-skills,agent-theme-template}.ts`（检查哪些由 `sync-templates` 生成）。
