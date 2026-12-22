# 修复应用启动时 OnboardingPage 短暂闪烁问题

> 日期：2026-12-23
> 类型：bugfix
> 涉及包：`@spherse/app`

## 1. 现象与根因

当用户已存在打开过的项目、通过默认入口 `#/`（或空 hash）进入应用时，界面会先显示加载中，随后**短暂闪现 `OnboardingPage`**，片刻后才跳转至目标项目页（`/project/:projectId/...`）。

经代码追踪，该闪烁由两层机制叠加触发：

1. **`initializing` 释放早于 `navigate()`**：
   - `packages/app/src/stores/app-store.ts` 的 `restoreProjects()` 在返回之前调用 `set({ ..., initializing: false })`。
   - `packages/app/src/hooks/use-startup-restore.ts` 在 `await restoreProjects(...)` 返回**之后**才调用 `navigate(targetRoute, { replace: true })`。
   - 于是 `initializing` 变为 `false` 时，路由仍停留在 index 路由 `/`，`<Outlet />` 先挂载并渲染 `<OnboardingPage />`。
   - 同理，在 `StartupRecoveryView` 恢复路径（`restoreError !== null` → 重试/重连恢复）中，`restoreError` 先被清空，随后才 `navigate()`，同样会短暂暴露 `<OnboardingPage />`；在 Web PWA 携带过期 `#/project/:id` 且 `baseUrl === ""` 或连接失败时，也会先暴露一次 `<ProjectScope>`「项目未找到」再回跳 `/`。
2. **React 19 + React Router v7 `startTransition` 优先级反转**：
   - `react-router@7.18.2` 的 `RouterProvider` 在无 `flushSync` 时把 `navigate()` 触发的状态更新包裹在 `React.startTransition()` 中（低优先级）；
   - 而 Zustand `useAppStore` 通过 `useSyncExternalStore` 触发的 `initializing: false` / `restoreError: null` 是同步高优先级更新。
   - 即使将 `await navigate(...)` 挪到 `set({ initializing: false })` 之前，React 19 仍可能先提交高优先级的 `initializing: false`（此时 `location` 仍为 `/`），再提交低优先级的路由切换，导致依然闪出 1 帧 `<OnboardingPage />`。

## 2. 修复方案

### 2.1 `app-store.ts`：`onBeforeReady` 扩展、`onBeforeError` 与 `restoreSeq` 防竞态

- `RestoreProjectsOptions` 扩展（对现有调用方 100% 向后兼容）：
  - `onBeforeReady?: (connection: ConnectionConfig, result: RestoreReadyResult) => Promise<void>`（传入 `{ activeProjectId, projects }`，在 `!connection.baseUrl` 与正常恢复路径均于 `set(...)` 之前调用）。
  - `onBeforeError?: (error: unknown) => Promise<void>`（在非 recovery 的 `initialGate` 失败路径于 `set({ initializing: false })` 之前调用，覆盖 Web PWA 连接失败时的过期 `/project/:id` 回跳 `/` 场景）。
- 维护单调 `restoreSeq` 与 `pendingInitialGate`：
  - 若旧 `restoreProjects` 被新一轮调用覆盖，不得提前写回 `initializing: false`；
  - 若 `initialGate: true` 被 `initialGate: false` 覆盖，由 `pendingInitialGate` 接力在新调用收尾时释放 `initializing`，避免锁死。

### 2.2 `use-startup-restore.ts` 与 `App.tsx`：导航前置 + Location 身份门禁

1. **`useLocation()` + `useLayoutEffect` 同步 `locationRef`**：
   - 统一替换 `use-startup-restore.ts` 中 3 处 `window.location.hash` 手写解析，改用 `locationRef.current` 与 `matchPath`，同时满足 ESLint `react-hooks/refs`。
2. **Location 身份门禁（彻底免疫 React 19 `startTransition` 与任何路径规范化死锁）**：
   - 使用 `const [pendingFromLocation, setPendingFromLocation] = useState<Location | null>(null)`。
   - 在 `onBeforeReady` 中：有项目时同步触发既有的 `preloadProjectScope()` 预热（不维护重复路由表、不改 `router.tsx`），完成 `prefetchCaps` 后若需要启动重定向，记录 `fromLocation = locationRef.current`，执行 `setPendingFromLocation(fromLocation)` 并 `await navigate(targetRoute, { replace: true })`（抛错则复位为 `null`）。`onBeforeError` 同理处理过期路径回跳 `/`。
   - 派生 `pendingNavigation = pendingFromLocation !== null && location === pendingFromLocation`；一旦 `location !== pendingFromLocation`（任何导航提交），经 `useEffect` 自动清回 `null`（`runRestore` 入口与挂载 `useEffect` cleanup 亦复位）。
   - 原因：`react-router@7.18.2` 每次导航均经 `createLocation()` 分配新引用 `Location`，既能阻止 `startTransition` 提交前暴露旧路由，又不存在路径规范化或 `popstate` 导致的死锁风险。
3. **`App.tsx` 渲染门禁**：
   - `if (initializing || (restoreError === null && pendingNavigation))` → 渲染 `app.loading`；
   - `if (restoreError)` → 渲染 `<StartupRecoveryView />`。

## 3. 验证计划

- `packages/app/src/stores/app-store.test.ts`：覆盖 `onBeforeReady`（含空 `baseUrl`）、`onBeforeError`、`restoreSeq` 与 `pendingInitialGate` 并发覆盖。
- `packages/app/src/App.test.tsx`：使用 `useLayoutEffect` 零挂载探针覆盖首次启动有项目（含 `lastRoute`）、`StartupRecoveryView` 重试与 bus 重连恢复、无项目新用户、启动后手动回 `/`、过期 `/project/stale`（空 `baseUrl` / 连接失败 / 空项目列表）。
- 全量 `npm run verify`、`npm run check:bundle -- --strict` 与 Browser E2E `browser-runtime.spec.ts`。
