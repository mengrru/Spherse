# 页面切换过渡与渲染平滑度优化

- 日期：2026-12-16
- 状态：设计已评审，进入实现

## 背景与目标

当前 Spherse 前端在页面间、会话间、文件间及设置页签间切换时存在两类叠加的体验问题：

1. **元素突变与加载闪烁（根因）**：
   - **路由懒加载冷切白闪**：`router.tsx` 的 4 个懒加载路由（`ProjectScope`、`WelcomePagePage`、`ContentBrowserPage`、`BrowserPage`）统一使用 `Suspense fallback={null}` 且无预加载，首次进入时内容区瞬间闪空再弹出。
   - **切会话（Chat）双重加载与主题 FOUC**：`useProjectSession` 未复用 `sessions` 列表查询缓存，首次点开侧边栏会话时 `ChatPage` 先卸载 `<Chat>` 闪全屏「加载中...」；`<Chat>` 挂载后 `MessageList` 在本地毫秒级加载也会再闪一次「加载中...」；`useAgentTheme` 每次挂载以 `Date.now()` 破缓存导致每次切会话都闪一帧默认样式；`Header` 的 `quickLinks` 异步返回后生硬挤入。
   - **切文件（ContentBrowser）顶栏跳变与分支撕裂**：`loading` 期间 `isEditable`/`findable` 为 `false`，加载完成后搜索图标与编辑按钮凭空弹入挤动顶栏；HTML 预览与图片视图在 `loading` 期误落入文本分支闪「加载中...」再切换 DOM；`SandboxedHtmlFrame`（首页 / HTML 预览 / 自定义侧边栏）挂载瞬间白闪且无就绪淡入。
   - **进入/切项目侧边栏空态闪烁与项目主题 FOUC**：`AgentSessionList` 未传 `loading`，冷加载时先闪 `<EmptyAgents />` 再撑开列表推挤文件树；`CustomSidePanel` 在查询未完成时回退渲染整棵默认侧边栏后再整体替换；`FileTree` 快请求瞬闪「加载中...」；`useCustomTheme` 热更新先移除旧 `<link>` 再插新 `<link>` 造成 FOUC。
   - **设置弹窗空结果闪烁与高度跳动**：`useSettingsForm` 无 `loading` 态，打开瞬间闪「未找到匹配的服务商」并随后弹出搜索框顶跳列表；`SettingsModal` 仅设 `max-h-[80vh]`，切 Tab 时弹窗高度剧烈缩放。
2. **视图切换零过渡**：
   - 顶层 `App`（`initializing` → 首屏、`OnboardingPage` ↔ `ProjectScope`）、项目主内容区 `<Outlet />`、右侧分窗 `SplitPane` 与弹窗内 `TabsContent` 均为 0ms 硬切。

目标：以**零新增第三方依赖**实现「治本消突变 + 克制轻淡入」双层优化，三壳（Desktop / Browser / Web）行为一致，遵循 `prefers-reduced-motion: reduce`，不破坏 E2E、iframe、浮窗、离开守卫与主题系统。

## 已确认的产品决策

1. **动效风格**：极简纯淡入（`opacity: 0 → 1`，`ease-out`，不附加位移 `transform`），避免影响 `position: fixed`、`backdrop-filter`、`iframe` 与高频切 Tab 观感。
2. **过渡范围**（外壳 `SidePanel` / `TabBar` / `SplitLayout` 分隔条静止不动）：
   - 顶层切换（`App` 启动就绪、`OnboardingPage` ↔ `ProjectScope`）：`160ms` 淡入；
   - `ProjectScope` 主内容区 `<Outlet />`（首页 / Chat / ContentBrowser / Browser 及会话/文件/项目切换）：`130ms` 淡入；
   - 右侧分窗 `SplitPane`（打开及切换文件）：`130ms` 淡入；
   - 弹窗内 `TabsContent`（Settings / AgentDialog / TriggerDialog）：`120ms` 淡入；
   - `SandboxedHtmlFrame`（首页 / HTML 预览 / 自定义侧边栏）及内容区图片 `onLoad` 就绪：`150ms` 淡入；
   - 明确**不触发**整页过渡：同页 `?messageId=` 定位清理、`BrowserPage` 地址栏内链跳转、文件编辑/保存、流式输出、分窗拖拽。
3. **突变根因全量治理**：上述 6 类根因一次性收口。
4. **主题变量策略**：动效参数内置克制默认值并遵守 `prefers-reduced-motion: reduce`，本期不向 `.spherse/theme.css` 暴露新 `--sp-*` 动效变量，保持现有主题 100% 兼容且不扩大主题 skill 契约面。

---

## 一、过渡与防闪烁基础原语

### 1.1 CSS 关键帧（`packages/app/src/styles.css`）

保留既有 `@keyframes sp-stream-fade`，新增三组纯 opacity 关键帧（零业务 CSS class，仅通过 Tailwind 任意值 `animate-[...]` 引用，兼容 Tailwind v4 `@source "."` 扫描）：

- `@keyframes sp-fade-in`：`from { opacity: 0; } to { opacity: 1; }` —— 用于单次挂载淡入（`TabsContent`、`DelayedFallback`、`Header` `quickLinks`、`SandboxedHtmlFrame` CSS 兜底显形）。
- `@keyframes sp-fade-in-a` 与 `@keyframes sp-fade-in-b`：与 `sp-fade-in` 等价的两个不同名称关键帧，供 `<PageTransition>` 在不卸载子树的情况下通过交替切换 `animation-name` 重触发入场动画。

所有动画类统一附带 `motion-reduce:animate-none`（`transition-opacity` 附带 `motion-reduce:transition-none`），保证系统开启减少动态效果时即时切换。

### 1.2 非破坏式 `<PageTransition>`（`packages/app/src/components/PageTransition.tsx`）

```ts
export interface PageTransitionProps {
  transitionKey: string;
  duration?: "page" | "view";
  animateOnMount?: boolean;
  className?: string;
  children: ReactNode;
}
```

核心设计：
- **不改 React `key`，不卸载子组件**：避免对 `<Outlet />` 产生额外 unmount/remount（保护 `BrowserToolbar` 焦点、`useBlocker` 离开守卫、`iframe` 与既有子页面自有 remount `key` 语义）。
- **纯 render-phase 状态派生（零 `useRef`、零强制回流）**：维护 `{ key: transitionKey, phase: 0 | 1, animated: animateOnMount }`；当 `transitionKey !== state.key` 时同步翻转 `phase = (state.phase ^ 1)` 且置 `animated = true`。
- **完整静态字面量类名映射**：按 `duration`（`"page"` 160ms / `"view"` 130ms）× `phase`（`0` → `sp-fade-in-a` / `1` → `sp-fade-in-b`）映射静态字符串，确保 Tailwind v4 准确生成样式。
- **路由过渡 key 规范化纯函数**（位于 `packages/app/src/lib/route-transition.ts`，基于 `react-router` 的 `matchPath`，不手写正则/前缀匹配）：
  - `resolveAppTransitionKey(pathname: string): "project" | "root"`：用 `matchPath("/project/:projectId/*", pathname)` 归为 `"project"`，其余为 `"root"`。切项目内子路由/Tab 时顶层 key 不变，绝不闪烁侧边栏和标签栏；仅在 `OnboardingPage` ↔ `ProjectScope` 切换时触发 160ms 顶层淡入。
  - `resolveProjectTransitionKey(pathname: string, search: string): string`：先调用 `stripMessageId(pathname, search)` 剥离 `?messageId=`；若 `matchPath("/project/:projectId/browser", pathname)` 命中，忽略 `?url=` query（进入/离开浏览器页触发过渡，页内地址栏跳转不淡入整个工具栏）。

不变量检查：`App.structure.test.ts` 禁止 `App.tsx` 使用 `useRef`，`ProjectScope.structure.test.ts` 禁止 `ProjectScope.tsx` 使用 `useState`。将状态封装在独立组件 `PageTransition` 中完全满足这两条结构守卫。

### 1.3 延迟显示 Loading Hook 与 Suspense 占位

- `packages/app/src/hooks/use-delayed-loading.ts`：
  - `useDelayedLoading(loading: boolean, delayMs = 150): boolean`
  - 当 `loading` 为 `true` 且持续达到 `delayMs` 时返回 `true`；若在 `delayMs` 内结束加载则直接取消定时器，始终返回 `false`，消除本地快请求（10–30ms）的一帧文字闪烁。
  - 当 `loading` 翻回 `false` 时，在 render-phase 同步复位 `if (!loading && elapsed) setElapsed(false)` 并清理定时器，确保同一挂载实例二次进入 `loading: false → true` 时重新完整计满 `delayMs` 不提前闪烁。
- `packages/app/src/hooks/use-fade-reveal.ts`：
  - `useFadeReveal(revealKey: string)`：零 JS 定时器四态状态机（`"pending" | "loaded" | "revealing" | "revealed"`），供 `SandboxedHtmlFrame` 与 `ContentView`/`WelcomePage` 图片复用。
  - `revealKey` 变化时在 render-phase 同步复位为 `"pending"`；
  - `"pending"` 挂 `opacity-0 animate-[sp-fade-in_150ms_ease-out_450ms_forwards] motion-reduce:opacity-100 motion-reduce:animate-none`；
  - 若 `onLoad` 在 450ms 前触发：转 `"loaded"`（`opacity-100 transition-opacity duration-150 ease-out motion-reduce:transition-none`）；
  - 若 450ms 兜底动画开始（`onAnimationStart`）：转 `"revealing"`，此时迟到的 `onLoad` 不切换为 `transition-opacity`（避免已显现内容闪黑再重播）；兜底动画结束（`onAnimationEnd`）或 `onError` 触发直接定格为 `"revealed"`（静态 `opacity-100`）。
- `packages/app/src/components/DelayedFallback.tsx`：
  - 基于 `useDelayedLoading(true, delayMs)`：前 150ms 保持空白（不闪字），超过 150ms 后淡入居中 `t("common.loading")`（`animate-[sp-fade-in_130ms_ease-out_both] motion-reduce:animate-none`）。

---

## 二、6 类突变根因治理方案

### 2.1 路由 chunk 空闲预加载与 Suspense 防闪烁

- 遵循 `packages/app/README.md` 依赖方向（`lib/` 不反向依赖 `layouts/` 与 `pages/`）：
  - 通用空闲调度工具放 `packages/app/src/lib/idle-preload.ts`（`scheduleIdlePreload` + `useIdlePreload`，优先 `window.requestIdleCallback`，降级 `setTimeout(task, 150)`，返回 cancel 清理函数）；
  - 路由 loader 与预加载放 `packages/app/src/route-preload.ts`（与 `router.tsx` 同层）：导出 4 个单一来源 loader（`loadProjectScope`、`loadWelcomePage`、`loadContentBrowserPage`、`loadBrowserPage`）与预加载函数 `preloadProjectScope()` / `preloadProjectRoutes()`。注意不缓存失败的 Promise（预加载失败仅静默吞错、清除 inflight 标记，确保真实导航时 `lazyWithRetry` 正常重试）。
- 调用点：
  - `packages/app/src/pages/OnboardingPage.tsx`（覆盖 desktop / browser / web 三壳首页）挂载后调用 `useIdlePreload(preloadProjectScope)`；
  - `ProjectScope` 挂载后调用 `useIdlePreload(preloadProjectRoutes)`（无 `useState`，满足 `ProjectScope.structure.test.ts`）。
- `router.tsx`：`lazyElement` 复用 `route-preload.ts` 的 loader，并将 `<Suspense fallback={null}>` 替换为 `<Suspense fallback={<DelayedFallback />}>`。

### 2.2 Chat 会话切换稳定性

1. **`useProjectSession` 缓存命中首帧直出**（`packages/app/src/queries/project/sessions.ts`）：
   - 在 `useProjectSession` 中通过 `useQueryClient()` 读取 `projectQueryKeys.sessions(projectId)` 列表缓存，将命中的 `SessionInfo` 以函数形式传给 `placeholderData: () => (sessionId ? ... : undefined)`。
   - 效果：从侧边栏或标签栏点开任一会话时，`sessionQuery.data` 在第 0 帧立即可用，彻底消除 `ChatPage` 整页卸载闪「加载中...」；同时保留后台 `findProjectSession` 校验，若服务端已删除该会话（返回 `null`），`isSuccess && data === null` 依然触发重定向回项目首页；`sessionId` 为空时返回 `undefined` 不误触发 `isSuccess`。
2. **`ChatPage` 冷路径防闪**（`packages/app/src/pages/ChatPage.tsx`）：
   - 在组件顶层无条件调用 `const showLoading = useDelayedLoading(!session || !agent)`：缓存命中时不启动定时器，冷路径 150ms 内保持干净占位容器，超时才淡入「加载中...」。
3. **`MessageList` 加载态延迟显示**（`packages/app/src/features/chat/MessageList.tsx`）：
   - `const showLoading = useDelayedLoading(loading && groups.length === 0);`
   - 当 `loading && groups.length === 0` 时，若 `!showLoading` 返回空白 `flex-1` 容器（**绝不落入 `groups.length === 0` 空对话提示分支**），`showLoading` 为 `true` 时淡入「加载中...」。
4. **`useAgentTheme` 响应式项目级版本 Store**（`packages/app/src/stores/agent-theme-store.ts`、`features/chat/hooks/useAgentTheme.ts`、`features/project-settings/theme-settings/ThemeQueryBridge.tsx`、`queries/project/agents.ts`、`layouts/project-lifecycle.ts`）：
   - 避免单组件未挂载时漏掉 `fs-watch` / `AgentDialog` 保存 / 重连 / 关闭重开项目导致的永久陈旧缓存：新增轻量 `useAgentThemeStore`（含 `clearProject(projectId)` 并接入 `closeProjectCascade`，受 `project-lifecycle.structure.test.ts` 守卫），按 `projectId → { baseRevision, bySlug: Record<string, number> }` 存储单调递增版本戳（`nextRevision = ++counter`，不依赖 `Date.now()` 防同毫秒碰撞）。
   - `ThemeQueryBridge`（贯穿整个 `ProjectScope` 生命周期）订阅 `fs-watch`：匹配 `.spherse/agents/<slug>/theme.css` 时精准递增对应 `slug`（带 250ms 防抖）；重连 `useReconnectedSync` 时递增该项目 `baseRevision`。
   - `updateProjectAgent` / `deleteProjectAgent`（`queries/project/agents.ts`）成功后递增对应项目/agent 版本戳。
   - `useAgentTheme` 直接读取 `useAgentThemeStore` 中 `Math.max(baseRevision, bySlug[slug] ?? 0)` 拼 `?v=<rev>`：同一应用周期内切换会话（含内嵌与浮窗）100% 命中浏览器缓存、消除 FOUC，且无论 `<Chat>` 是否挂载都能即时感知主题更新。
5. **Chat `Header` 快捷链接柔入**（`packages/app/src/features/chat/Header.tsx`）：
   - `[data-chat-quick-links]` 容器挂载时附带 `animate-[sp-fade-in_130ms_ease-out_both] motion-reduce:animate-none`。

### 2.3 ContentBrowser 顶栏稳定、分支稳定与 iframe / 图片就绪淡入

1. **顶栏按钮加载期不跳动**（`packages/app/src/features/content-browser/{index.tsx,ReadOnlyContentBrowser.tsx,Header.tsx,hooks/useContentViewState.ts}`）：
   - `classifyFileKind(filePath)` 是同步的：加载期已知文件是否为图片或 HTML。
   - `useContentViewState` 将 `findable` 保持按类型与错误/二进制结果显隐：`!error && !binary && !kind.isImage && !(kind.isHtml && htmlView === "preview")`，另导出 `findDisabled = loading` 并传给 `ContentBrowser` 与 `ReadOnlyContentBrowser` 的 `Header`（搜索按钮 `disabled={findDisabled}`）。
   - `HeaderEditing` 新增可选字段 `disabled?: boolean`：`isEditable = !view.isImage && !file.binary && !file.error`，加载期间或 `file.content === null` 时编辑按钮保持原位并置 `disabled={editing.disabled}`，确认 binary/error 后隐藏。
   - `ContentView.tsx` 的 `findEnabled` 维持原样（含 `!loading`），确保加载中 Cmd+F 不会误打开查找条。
   - **修复 `useContentViewState` 的 `refreshKey` 首次挂载/首次数据到达误递增**：改用 render-phase 状态记录 `{ filePath, dataUpdatedAt }`，仅当同文件 `dataUpdatedAt` 从**非零值**推进到新的非零值（如 `fs-watch` 刷新或手动重载）时才递增 `refreshKey`，避免 HTML/图片提前挂载时发生二次/三次 remount。
2. **HTML 预览与图片视图不误闪文本加载分支**（`packages/app/src/features/content-browser/ContentView.tsx`、`features/welcome-page/index.tsx`）：
   - HTML 预览判断改为 `if (isHtml && htmlView === "preview" && !isEditing && !error)`（不门控 `!loading`），第 0 帧直接挂载 `SandboxedHtmlFrame`（若 404/`error` 到达则自然回退错误展示）；
   - 图片判断改为 `if (isImage && !error)`，并使用 `useFadeReveal` 实现 `onLoad` 淡入 + `onError` 即时显形（避免破图在透明态停留 450ms）；`WelcomePage` 图片模式复用同款 `useFadeReveal`。
   - 文本 / Markdown 滚动区的 `loading` 提示改由 `useDelayedLoading(loading)` 控制。
3. **`SandboxedHtmlFrame` 零定时器就绪淡入**（`packages/app/src/components/SandboxedHtmlFrame.tsx`）：
   - 使用 `useFadeReveal(frameKey)`（`frameKey` 由 `projectId`、`filePath`、`reloadKey`、`readyEpoch`、`browserState.kind` 及生效 URL/srcDoc 哈希派生）并将淡入类名经 `cn(className, reveal.className)` 合并到 `<iframe>`，挂载 `onLoad` / `onAnimationStart` / `onAnimationEnd` 回调（转发外部 `onLoad`）。
   - 正常加载在 `onLoad` 后 150ms 平滑淡入；慢加载（≥450ms）由 CSS 兜底平滑显现且绝不二次闪烁；**零 JS `setTimeout`**，不干扰 `WelcomePage.test.tsx` 定时器断言，不新增 `bg-*` 类名。

### 2.4 项目加载、侧边栏与项目主题 FOUC 治理

1. **`AgentSessionList` 消除空态闪烁**（`packages/app/src/features/agent-session-list/{index.tsx,AgentSessionListView.tsx}`）：
   - `AgentSessionList` 从 `useProjectCatalog` 解构 `loading` 并传给 `AgentSessionListView`（可选 prop `loading?: boolean`，默认 `false` 保持向后兼容）。
   - `AgentSessionListView` 在 `loading && agents.length === 0` 时返回 `null`（不渲染 `<EmptyAgents />`）。
2. **`CustomSidePanel` 消除默认侧边栏闪现**（`packages/app/src/features/custom-side-panel/index.tsx`）：
   - 从 `useCustomSidePanel` 读取 `isLoading`（即 `isPending && isFetching`，避免 query disabled 时把侧边栏永久卡白）；当 `active && isLoading && data === undefined` 时返回空白占位 `<div className="h-full w-full" />`，待结果明确为无配置或失败后再展示默认侧边栏。
3. **`FileTree` 根目录加载防闪烁**（`packages/app/src/components/file-tree/index.tsx`）：
   - 使用 `useDelayedLoading(rootQuery.isPending)`：快请求期间渲染空容器不闪「加载中...」，慢请求超 150ms 后淡入「加载中...」，且加载期绝不闪 `emptyLabel`。
4. **`useCustomTheme` 双 `<link>` 原子热替换与竞态清理**（`packages/app/src/hooks/useCustomTheme.ts`）：
   - 区分三类生命周期：
     - **卸载**：独立的 unmount-only `useEffect(() => () => clearAllThemeLinks(), [])`，保证离开项目（如回到 Onboarding）时清理所有 `#custom-theme-link` 与 `[data-custom-theme-stale]`，且不干扰同项目 `readyEpoch` 刷新。
     - **跨项目切换或无项目**（`projectId` 变化或参数缺失）：立即清除全部主题 `<link>`，防止项目 B 短暂继承项目 A 主题。
     - **同项目刷新**（`fs-watch` / `useReconnectedSync` / `readyEpoch` 更新）：维护单调递增 `mountSeq` 与每个 link 的 `loaded` 标记：
       - 若既有 `#custom-theme-link` 尚未加载完成，直接摘除（保留已加载的旧 stale link）；若已加载完成，清空其 `id` 并标 `data-custom-theme-stale="true"` 且摘除其旧 `onload`/`onerror`；
       - 插入新 `<link id="custom-theme-link">`；新 link `onload` 时标记 `loaded = true`，仅当 `mySeq === currentSeq` 时移除所有 `[data-custom-theme-stale]`；`onerror` 时若 `mySeq !== currentSeq` 仅移除自身，否则移除自身与所有 stale link（覆盖删除 `.spherse/theme.css` 场景）。

### 2.5 设置弹窗与 Tabs 稳定性

1. **`useSettingsForm` 补齐 `loading` 态**（`packages/app/src/features/settings/use-settings-form.ts`）：
   - 使用 `const [resolvedApi, setResolvedApi] = useState<ModelSettingsApi | null>(null)`，在初始加载的 `finally` 中仅当 `!cancelled` 时 `setResolvedApi(api)`，派生 `const loading = api !== null && resolvedApi !== api;`——完整覆盖 `api` 为 `null → client`、`clientA → clientB` 与 `client → null` 全部切换竞态。
2. **`SettingsModal` 消空结果闪现 + 固定高度**（`packages/app/src/features/settings/index.tsx`）：
   - `ModelGroupTab` 接收 `loading?: boolean`：加载中不渲染「未找到匹配的服务商」，超过 150ms 延迟阈值才淡入「加载中...」。
   - `DialogContent` 高度由 `max-h-[80vh]` 调整为 `h-[80dvh] max-h-[680px]`（兼容移动端 PWA 动态视口 `dvh`，且与 `AgentDialog` / `TriggerDialog` 对齐），消除在各 Tab 间切换时的弹窗高度跳动。
3. **共享 `TabsContent` 轻淡入**（`packages/app/src/components/ui/tabs.tsx`）：
   - 为 `TabsPrimitive.Panel` 增加 `animate-[sp-fade-in_120ms_ease-out_both] data-[ending-style]:animate-none data-[hidden]:animate-none motion-reduce:animate-none`——快速切换页签时关闭态面板无残留动画，Base UI 立即卸载，杜绝双面板纵向堆叠。

### 2.6 主内容区、顶层与分窗接入 `<PageTransition>`

- `packages/app/src/App.tsx`：
  - 抽取独立小组件 `AppOutletTransition`（封装 `useLocation()`，避免 `App` 自身随项目内子路由变化重渲染 `I18nProvider`/`TooltipProvider`/`SettingsModal`/notice bridges），内部用 `<PageTransition transitionKey={resolveAppTransitionKey(location.pathname)} duration="page" className="flex min-h-0 flex-1 overflow-hidden"><Outlet /></PageTransition>` 包裹出口。
- `packages/app/src/layouts/ProjectScope.tsx`：
  - 将 `<Outlet />` 外层 `flex min-h-0 flex-1 flex-col overflow-hidden` 容器替换为 `<PageTransition transitionKey={resolveProjectTransitionKey(location.pathname, location.search)} duration="view" className="flex min-h-0 flex-1 flex-col overflow-hidden">`。
- `packages/app/src/features/split-pane/SplitPaneView.tsx` & `SplitLayout.tsx`：
  - 用 `<PageTransition transitionKey={key} duration="view" className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">` 包裹 `ReadOnlyContentBrowser`，使右侧分窗打开与切文件同步具备 130ms 轻淡入；同时给 `SplitLayout` 的 `[data-split-divider]` 增加 `z-10`，防止淡入期 `opacity < 1` 堆叠上下文短暂遮挡分隔条的 `before:-inset-x-1` 命中热区。

---

## 三、风险与边界检查

1. **DOM 钩子与主题兼容**：
   - 未变更 `data-app-root`、`data-chat-root`、`data-content-browser`、`data-split-main`、`data-split-pane`、`data-tab-bar`、`data-project-panel` 等任意钩子位置与层级；
   - `PageTransition` 不使用 `transform`/`filter`，不引入新的 `fixed` containing block；
   - `SandboxedHtmlFrame` 不添加背景色类，保持透明 iframe 契约。
2. **包体预算**：
   - 零外部依赖；新增工具与组件体积 < 1.5 KiB gzip，远低于 `check:bundle` 各端预算。
3. **测试与 E2E 风险**：
   - `App.structure.test.ts` 与 `ProjectScope.structure.test.ts` 的源码断言均已提前对齐；
   - `WelcomePage.test.tsx` 的定时器计数断言因 `SandboxedHtmlFrame` 零定时器方案完全不受影响；
   - `useCustomTheme.test.tsx` 的 `getElementById("custom-theme-link")` 断言与新双 link 策略完全兼容；
   - Playwright E2E（tabs / split-pane / chat / file-tree / settings / ui-sdk）无离场延迟卸载，元素定位与点击立即可用。

## 四、测试与验证计划

1. **新增 / 补充单元测试**（`packages/app`）：
   - `PageTransition.test.tsx`：验证 key 切换交替动画类不卸载子节点、相同 key 不重播、`motion-reduce:animate-none`、以及 `resolveAppTransitionKey` / `resolveProjectTransitionKey`（含剥离 `messageId` 与归一化 `/browser` query）。
   - `use-delayed-loading.test.ts`：验证快加载不触发、超时触发、提前结束取消定时器、卸载清理。
   - `SandboxedHtmlFrame.test.tsx`：验证初始 `opacity-0` + CSS 兜底类、`onLoad` 后切换 `opacity-100` 过渡并转发回调、切换 `filePath`/`reloadKey` 后重新复位。
   - `useAgentTheme.test.ts`：验证同 agent 重挂载复用版本戳、fs-watch 与重连递增版本戳。
   - `useCustomTheme.test.tsx`：补充双 link 交替加载测试（新 link 未 load 前旧 link 保留、`load` 后移除旧 link、`error` 时双移除、跨项目立即移除旧 link）。
   - `useProjectSession` / `ChatPage` / `MessageList` / `ContentBrowser` (`Header` & `ContentView`) / `AgentSessionListView` / `CustomSidePanel` / `useSettingsForm`：补充缓存命中无 loading、延迟 loading、不闪空态等行为测试。
2. **全量质量门禁**：
   - `npm run verify`（lint + check:deps + check:docs + test:scripts + turbo build/typecheck/test + check:i18n）
   - `npm run check:bundle`
   - 受影响 Electron E2E：`content-tabs.spec.ts`、`content-split-pane.spec.ts`、`chat-history-render.spec.ts`、`file-tree.spec.ts`、`settings.spec.ts`、`agent-list.spec.ts`、`ui-sdk-bridge.spec.ts`；以及 Browser Playwright E2E（如环境可用）。
