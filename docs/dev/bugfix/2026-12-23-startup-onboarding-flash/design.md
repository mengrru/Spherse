# 修复应用启动时 OnboardingPage 短暂闪烁问题

> 日期：2026-12-23
> 类型：bugfix
> 涉及包：`@spherse/app`

## 1. 现象与根因

当用户已存在打开过的项目、通过默认入口 `#/`（或空 hash）进入应用时，界面会先显示加载中，随后**短暂闪现 `OnboardingPage`**，片刻后才跳转至目标项目页（`/project/:projectId/...`）。

经代码追踪，该闪烁由三层机制叠加触发：

1. **`initializing` 释放早于 `navigate()`**：
   - `packages/app/src/stores/app-store.ts` 的 `restoreProjects()` 在返回之前调用 `set({ ..., initializing: false })`。
   - `packages/app/src/hooks/use-startup-restore.ts` 在 `await restoreProjects(...)` 返回**之后**才调用 `navigate(targetRoute, { replace: true })`。
   - 于是 `initializing` 变为 `false` 时，路由仍停留在 index 路由 `/`，`<Outlet />` 先挂载并渲染 `<OnboardingPage />`。
   - 同理，在 `StartupRecoveryView` 恢复路径（`restoreError !== null` → 重试/重连恢复）中，`restoreError` 先被清空，随后才 `navigate()`，同样会短暂暴露 `<OnboardingPage />`；在 Web PWA 携带过期 `#/project/:id` 且 `baseUrl === ""` 或连接失败时，也会先暴露一次 `<ProjectScope>`「项目未找到」再回跳 `/`。
2. **React 19 + React Router v7 `startTransition` 优先级反转**：
   - `react-router@7.18.2` 的 `RouterProvider` 在无 `flushSync` 时把 `navigate()` 触发的状态更新包裹在 `React.startTransition()` 中（低优先级）；
   - 而 Zustand `useAppStore` 通过 `useSyncExternalStore` 触发的 `initializing: false` / `restoreError: null` 是同步高优先级更新。
   - 即使将 `await navigate(...)` 挪到 `set({ initializing: false })` 之前，React 19 仍可能先提交高优先级的 `initializing: false`（此时 `location` 仍为 `/`），再提交低优先级的路由切换，导致依然闪出 1 帧 `<OnboardingPage />`。
3. **`React.lazy` 分包与首帧 Suspense 空白**：
   - `packages/app/src/router.tsx` 对 `project/:projectId`（`ProjectScope`）及其非 chat 子页使用 `lazyElement(...)`。
   - 若目标 chunk 未预加载或即使 ESM 模块已缓存但 `React.lazy` 仍处 `Uninitialized` 态，首次渲染 `<Outlet />` 会进入 1 次 Suspense 挂起（`<DelayedFallback />` 在前 150ms 返回 `null`），在 `app.loading` 与项目页之间产生空白闪动，或在 chunk 加载期间滞留旧界面 `<OnboardingPage />`。

## 2. 修复方案

### 2.1 `app-store.ts`：`onBeforeReady` 扩展、`onBeforeError` 与 `restoreSeq` 防过期竞态

在 `packages/app/src/stores/app-store.ts` 中：

- 新增结果类型 `RestoreReadyResult`：
  ```ts
  export interface RestoreReadyResult {
    readonly activeProjectId: string | null;
    readonly projects: ReadonlyMap<string, ProjectState>;
  }
  ```
- `RestoreProjectsOptions` 扩展（对现有调用方 100% 向后兼容）：
  ```ts
  onBeforeReady?: (
    connection: ConnectionConfig,
    result: RestoreReadyResult,
  ) => Promise<void>;
  onBeforeError?: (error: unknown) => Promise<void>;
  ```
- 在 store 闭包内维护递增序号 `restoreSeq`，每次调用 `restoreProjects` 取 `const seq = ++restoreSeq`：
  - 若期间被新一轮 `restoreProjects` 覆盖（`seq !== restoreSeq`，例如 StrictMode 双挂载或 `bridge` 变更），旧调用不得触发 `onBeforeReady`/`onBeforeError` 或提前写回 `initializing: false`。
- 在 `!connection.baseUrl` 分支与正常恢复分支中，均先 `await opts.onBeforeReady(connection, { activeProjectId, projects }).catch(() => {})`，复检 `seq === restoreSeq` 后再 `set({ ..., initializing: false / restoreError: null })`。
- 在 `catch (err)` 分支中，当 `initialGate && !recordRestoreError && seq === restoreSeq` 时，先 `await opts.onBeforeError(err).catch(() => {})`，复检 `seq === restoreSeq` 后再 `set({ initializing: false })`，覆盖 Web PWA 连接失败时的过期 `/project/:id` 回跳 `/` 场景。

### 2.2 `route-preload.ts` 与 `router.tsx`：组件级预加载缓存（零 Suspense 切换）

在 `packages/app/src/route-preload.ts` 中：

- `inflight` 由 `Set` 升级为 `Map<ModuleLoader, Promise<void>>`，并发调用共享同一个在途 Promise；新增 `resolved = new Map<ModuleLoader, ComponentType>()`，加载成功后缓存解析出的组件（失败时不入 `resolved` 并从 `inflight` 摘除，保持 `lazyWithRetry` 重试语义）。
- 导出 `getPreloadedComponent(loader: ModuleLoader): ComponentType | null`。
- 导出 `preloadRouteForPath(routePath: string): Promise<void>`：通过 `react-router` 的 `parsePath` + `matchPath` 对照真实路由表匹配：
  - `/project/:projectId/*` → 始终预加载 `loadProjectScope`
  - 精确匹配 `/project/:projectId` → 并行预加载 `loadWelcomePage`
  - 精确匹配 `/project/:projectId/content` → 并行预加载 `loadContentBrowserPage`
  - 精确匹配 `/project/:projectId/browser` → 并行预加载 `loadBrowserPage`
  - `/project/:projectId/chat/:sessionId` → `ChatPage` 为静态导入，无需额外子页 chunk
  - 其他路径（含 `/` 与未匹配路径）→ 直接 `Promise.resolve()`。

在 `packages/app/src/router.tsx` 中：

- `lazyElement(loader)` 返回静态包装组件：渲染时先查 `getPreloadedComponent(loader)`，命中则同步直接渲染（零 Suspense、零空白帧），未命中则回落 `<Suspense fallback={<DelayedFallback />}><LazyComponent /></Suspense>`。

### 2.3 `use-startup-restore.ts` 与 `App.tsx`：导航前置 + Location 身份门禁

1. **`useLocation()` + `useLayoutEffect` 同步 `locationRef`**：
   - 使用 `useLocation()` 并通过声明在挂载 `useEffect` 之前的 `useLayoutEffect(() => { locationRef.current = location; }, [location])` 更新 `locationRef.current`（满足 ESLint `react-hooks/refs`，且统一替换 `use-startup-restore.ts` 中剩余 3 处 `window.location.hash` 字符串解析，改用 `locationRef.current` 与 `matchPath`）。
2. **Location 身份门禁（彻底免疫 React 19 `startTransition` 与任何路径规范化死锁）**：
   - 使用 `const [pendingFromLocation, setPendingFromLocation] = useState<Location | null>(null)` 替代字符串路径比较。
   - 触发启动重定向（在 `onBeforeReady` 或 `onBeforeError` 中完成预加载并复检未过期后）：
     - 记录当前 location 快照 `const fromLocation = locationRef.current`，执行 `setPendingFromLocation(fromLocation)` 后 `await navigate(targetRoute, { replace: true })`（若 `navigate` 抛错则复位 `setPendingFromLocation(null)`）。
   - 派生 `pendingNavigation = pendingFromLocation !== null && location === pendingFromLocation`。
   - 当 `pendingFromLocation !== null && location !== pendingFromLocation` 时，经 `useEffect` 清回 `null`（组件卸载或新一轮无跳转恢复开始时也重置）。
   - 原因：`react-router@7.18.2` 的 `navigate()` 每次都会经 `createLocation()` 分配带新 `key` 的新 `Location` 对象。在 `RouterProvider` 的 `startTransition` 提交前 `location === pendingFromLocation` 持续保持门禁，彻底阻断 `<OnboardingPage />` 挂载；一旦任何导航提交（无论 `lastRoute` 含 `//` / `..` / `\` / 编码差异 / `*` 回落，或被 `popstate` 抢占），`location !== pendingFromLocation` 立刻放行，零字符串解析、零死锁风险。
3. **`App.tsx` 渲染门禁**：
   - 将 `preloadRoute: preloadRouteForPath` 与 `resolveProjectRoute: buildProjectRoute` 一并注入 `useStartupRestore`（保持 `hooks/` 不反向依赖页面/预加载模块，且不违反 `App.structure.test.ts` 禁 `useRef` 约束）。
   - `if (initializing || (restoreError === null && pendingNavigation))` → 渲染 `app.loading`。
   - `if (restoreError)` → 渲染 `<StartupRecoveryView />`（重试进行中保留 RecoveryView；`restoreError` 清空后若 `startTransition` 尚未提交，会经 `app.loading` 过渡 1 帧直接进入项目页，绝不闪出 `OnboardingPage`，同时保持 `AuthNoticeBridge` 直到项目页就绪才消费回调通知）。

## 3. 边界条件确认

- **无项目的新用户**：`activeProjectId === null` 且已在 `/` → `targetRoute === null`，`pendingNavigation === false`，直接展示 `OnboardingPage`。
- **用户启动后手动回到 `/`**：首次跳转提交后 `pendingFromLocation` 已清为 `null`，手动导航到 `/` 正常展示 `OnboardingPage`。
- **书签/刷新直接进入 `/project/:id/...`**：`targetRoute === null`，不额外 `navigate`，但 `onBeforeReady` 仍预加载目标路由组件，减少首屏 Suspense 闪烁。
- **Web PWA 未连接（`baseUrl === ""`）或启动连不上服务端且停留在过期 `#/project/:id`**：分别由 `onBeforeReady`（`!baseUrl`）与 `onBeforeError` 在 `initializing` 释放前触发回跳 `/` 与位置门禁，不闪现「项目未找到」。
- **Web PWA QR/深链连接（`#/?base=...&token=...`）**：`currentPath.startsWith("/?")` 保持跳过自动跳项目逻辑不变（Browser OAuth 回调通过 `window.location.search` 在 `createBrowserHostBridge` 构造时同步剥离，不走 `#/?`）。
- **过期 `lastRoute`（含特殊字符 / `..` / 无效子路径）**：因采用 `Location` 引用身份门禁而非路径字符串相等判断，任何规范化或 `*` 路由回落都会立刻切换 `location` 身份释放门禁，不可能卡死在 loading。

## 4. 验证计划

1. **`packages/app/src/stores/app-store.test.ts`**：
   - 验证 `onBeforeReady` 收到 `{ activeProjectId, projects }` 且在 `initializing` / `restoreError` 更新前完成；
   - 验证 `!connection.baseUrl` 分支调用 `onBeforeReady(conn, { activeProjectId: null, projects: empty })`；
   - 验证错误路径在 `initialGate && !recordRestoreError` 下调用 `onBeforeError` 再清 `initializing`；
   - 验证并发重叠 `restoreProjects` 时旧调用不会提前清 `initializing`。
2. **`packages/app/src/route-preload.test.ts`**：
   - 验证 `preloadRouteForPath` 对 `/`、`/project/:id`、`/project/:id/chat/:sid`、`/project/:id/content?path=...`、`/project/:id/browser`、`/project/:id/content/invalid` 的路由匹配、`getPreloadedComponent` 同步命中与失败后可重试。
3. **`packages/app/src/App.test.tsx`**：
   - 使用挂载计数探针 `OnboardingProbe` 与延迟解析的 `React.lazy` 项目路由，验证：
     1. 首次启动有项目（含带 `lastRoute` 场景）直接进入 `/project/p1`，`OnboardingProbe` 挂载次数严格为 `0`；
     2. `StartupRecoveryView` 经重试与 bus 重连恢复至有项目状态时，`OnboardingProbe` 挂载次数严格为 `0`；
     3. 无项目新用户启动时 `OnboardingProbe` 正常挂载；
     4. 恢复进入项目后手动导航回 `/` 时 `OnboardingProbe` 正常挂载；
     5. 初始停在过期 `/project/stale` 且无项目 / `!baseUrl` / 连接失败（Web PWA）时直接落到 `/`，项目路由不挂载（挂载次数为 `0`）。
4. 全量 `npm run verify` 与 `npm run check:bundle -- --strict`，并按影响面运行 Desktop `e2e/app-launch.spec.ts` / Browser `e2e/browser-runtime.spec.ts` 验证真实启动链。
