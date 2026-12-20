# Design: 修复手机 Safari 登录超时报错、跳回异常 Onboarding 与刷新无法恢复

- 日期：2026-12-21
- 状态：implemented（已完成设计评审、实现、独立 code review 全部 critical/important/medium/minor 反馈修复与文档同步）
- 分支：`fix/mobile-safari-oauth-timeout-and-recovery-8c1e`（基于 `origin/dev` `c4f26a1a`）
- 复现环境：iOS Safari（无代理直连 GitHub 慢/易超时）、Browser 版（`https://spherse.app/`）

---

## 1. 背景与根因分析

用户反馈：手机 Safari 点登录后加载特别久，随后报错「操作失败」，跳回 Onboarding 页面且仅显示「创建空项目」一张卡片；手动刷新同 Tab 无法恢复，必须关闭 Tab 重开新 Tab 才恢复；PC Chrome（有代理）正常。

端到端排查确认这是由三条因果链叠加导致的复合故障：

1. **Worker Web Lock 死锁与 BFCache 持锁（异常 C + 异常 A 30s 卡死的根源）**
   - 主线程单实例锁 `spherse:browser-instance`（`packages/browser/src/client/instance-lock.ts:84`，宽限 400ms）与 Worker 独占锁 `spherse:worker-runtime`（`packages/browser/src/worker/worker-lock.ts:52`，PR #252 新增）不对称：后者无超时且无 `steal: true` 恢复。
   - OAuth 登录走整页跨源跳转 `window.location.assign(loginUrl)`（`packages/browser/src/auth/cloud-auth.ts:459-464`），跳转前未优雅关闭 Worker：
     - 若 `pagehide(persisted=false)` 触发，`instance-lock.ts:122-129` 同步 `release()` 释放主线程锁，同时调用 `suspendDefaultRuntimeWorker()` 强杀 `worker.terminate()`（不走 `SHUTDOWN_SIGNAL` / `workerLock.release()`），在 WebKit/iOS Safari 上触发 DedicatedWorker Web Lock 泄漏（WebKit Bug #239614 / teardown 竞态），`spherse:worker-runtime` 成为孤儿锁挂留在当前 Tab 的 WebContent 进程中；
     - 若 `pagehide(persisted=true)` 触发（PR #251 去掉 `/` 的 `no-store` 后页面可进入 Safari Page Cache），`instance-lock.ts:123` 与 `runtime-transport.ts:63` 均跳过释放，旧历史文档在同 Tab BFCache 中继续冻结持锁。
   - OAuth 回调返回全新文档或同 Tab 刷新时：主线程顺利拿到 `spherse:browser-instance`（不进 `SingleInstanceGate`），但新 Worker 永久阻塞在 `acquireWorkerRuntimeLock()` 直至 `BOOT_TIMEOUT_MS = 30_000` 超时被杀；同 Tab 刷新复用进程/历史栈仍卡死，只有关闭 Tab 重开销毁进程与 BFCache 后才恢复。
2. **启动失败降级链路缺陷与 Onboarding 未门控回落（异常 B + 「操作失败」来源）**
   - `App.tsx:113-128` 捕获 `restoreProjects()` 失败后，因 `host-bridge-browser.tsx:136-138` 配置了 `restoreFailureNotice: "unexpected"` 与 `redirectMissingProjectToIndex: true`，直接弹全仓唯一含「操作失败」的 `onboarding.error.unexpected`（`操作失败，请重试`）并强制 `navigate("/", { replace: true })` 踢回 Onboarding。
   - `app-store.ts:132-135` 在 `catch` 中未写入已获取的 `connection.baseUrl`，导致 `baseUrl === ""`、`useGlobalApiClient() === null`，`packages/app/src/layouts/ConnectionCapabilitiesBridge.tsx:109-114` 提前退出、`runtimeCapabilities` 永久为 `null`。
   - `OnboardingPage.tsx:119-158` 中受 `runtimeCapabilities` Fail-Closed 门控的三张卡片（`browser-quick-start`、`project-marketplace`、`project-zip-import`）全部隐藏，唯独未受能力门控的 `else if (isCreateNameMode)` 分支露出，只剩一张「创建空项目」卡片。
3. **OAuth 慢跳转与超时错误分类缺口（异常 A 的网络超时体验）**
   - `AccountPanel.tsx:77-96` 点击登录后按钮永久停在「正在跳转…」，仅在 `pageshow(event.persisted)` 复位；无代理直连 GitHub 或 Cloudflare Container 冷启动较慢时无慢连接提示、无取消/重试入口。
   - `cloud-auth.ts:305-314` 将 `AUTH_REQUEST_TIMEOUT_MS`（10s）超时与其他网络错误统一归为 `code: "network"`，且 body 读取超时在 `res.json()` 内层 `catch` 会被误判为 `invalid_response`。
   - `services/cloud/internal/httpapi/auth_handlers.go:175-185` 将 `ExchangePKCE` / `sessions.Create` 上游超时统一重定向为 `?auth_error=oauth_failed`，且 `jwks.go:142` 使用 `%v` 丢失超时 unwrap 链、`HandleCallback` 缺乏短于 15s `WriteTimeout` 的总预算上限。

---

## 2. 已确认决策

1. **Worker 锁宽限与启动超时**：`acquireWorkerRuntimeLock` 正常独占等待 **`5_000ms`**，超时后通过 `{ mode: "exclusive", steal: true }` 自愈接管（同时旧 Worker 监听 `AbortError` 立即自停并退出）；`RuntimeWorker` 的 `BOOT_TIMEOUT_MS` 由 `30_000ms` 收紧至 **`15_000ms`**。
2. **OAuth 跳转兜底**：保持整页 `location.assign`，不做跳转前 `healthz` 探测；在 `AccountPanel` 增加 **10s 慢连接提示 + 取消按钮**（`window.stop()` + 复位按钮 + 经单实例租约守卫恢复 Worker），并细分前端 `timeout` / `network` / `server` 错误态。
3. **启动恢复 UI 与 Onboarding 修复**：Browser 启动 `restoreProjects()` 失败时保留原路由（不踢回 Onboarding、不弹笼统「操作失败」），展示带原因（超时/启动失败）的恢复视图与「重试」「刷新页面」按钮；同时修复 `OnboardingPage` 在 `runtimeCapabilities === null` 时不回落显示「创建空项目」。
4. **同步修改 `services/cloud`**：在 `HandleCallback` 区分 `auth_error=upstream_timeout`，修复 `jwks.go` 错误包装与回调超时预算，同步更新 `openapi.yaml` 与 Go 单测（向后兼容旧前端）。

---

## 3. 详细设计

### 3.1 Worker Web Lock 有限等待 + `steal: true` 自愈 + 被抢占自停

改动文件：
- `packages/browser/src/worker/worker-lock.ts`
- `packages/browser/src/worker/index.ts`

设计要点：
1. 导出常量 `DEFAULT_WORKER_LOCK_WAIT_MS = 5_000`，扩展 `AcquireWorkerRuntimeLockOptions`：
   - `readonly waitTimeoutMs?: number`（默认 `5_000`；当为有限正数时启用超时 `steal` 恢复，若 `<= 0` 或 `Infinity` 则禁用超时与 `steal`，仅作普通阻塞等待）；
   - `readonly onStolen?: () => void`（锁在持有期间被其他方 `steal: true` 抢占时回调）。
2. 扩展返回句柄 `WorkerRuntimeLock`：
   - `readonly stolen?: boolean`（标明本次是否经 `steal: true` 恢复）；
   - `release(): void`（幂等释放）。
3. 获取状态机（严格避免锁泄漏、闭包滞留与 unhandled rejection）：
   - 入口先检查 `if (signal?.aborted) throw createAbortError()`；若 `navigator.locks?.request` 不可用或抛 `SecurityError` / `NotSupportedError`，维持原有降级返回 `{ release: () => {} }`。
   - **第一阶段（正常独占等待，受 `waitTimeoutMs` 与外部 `signal` 双重约束）**：
     - 若 `waitTimeoutMs` 为有限正数：构造内部 `waitController = new AbortController()`，绑定外部 `signal`（置 `callerAborted = true` 并 abort）与 `setTimeout(..., waitTimeoutMs)`（置 `waitTimedOut = true` 并 abort）；否则直接透传外部 `signal`。
     - 调用 `navigator.locks.request(lockName, { mode: "exclusive", ...(effectiveSignal ? { signal: effectiveSignal } : {}) }, ...)`：
       - 拿锁回调内立刻清理 timer 与外部 `signal` listener；若此时 `signal?.aborted` 已置位，立即 `releaseLock()` 并 reject `AbortError`；否则 `granted = true`、resolve `{ release, stolen: false }`。
       - 持锁期间的被抢占检测：在 `requestPromise.catch((err) => { ... })` 中，若 `granted && !released && (err as { name?: unknown })?.name === "AbortError"`，先调 `release()` 释放内部 promise 闭包，再调 `options.onStolen?.()`。
       - 拿锁前 reject：清理 timer 与 listener；若 `callerAborted || signal?.aborted` 直接 reject `AbortError`；若 `waitTimedOut` 且 `err.name === "AbortError"` 进入第二阶段；若不支持锁错误则降级；其余透传 reject。
   - **第二阶段（僵尸锁自愈：`{ mode: "exclusive", steal: true }`）**：
     - 入口再次检查 `if (signal?.aborted) throw createAbortError()`；
     - 挂载外部 `signal` 的一次性 `abort` 监听：若 LockManager 尚未返回前外部中止，立刻 `settled = true` 并 reject `AbortError`（保证 `handleShutdown()` 永不挂死）；
     - 调用 `navigator.locks.request(lockName, { mode: "exclusive", steal: true }, ...)`：回调内检查 `if (settled || signal?.aborted) { release(); return; }` 杜绝锁泄漏，否则清理 `abort` 监听、`granted = true`、resolve `{ release, stolen: true }`；
     - 同样在 `stealPromise.catch` 挂载 `onStolen` 检测（先 `release()` 再调 `onStolen`）；若引擎拒绝 `steal` 抛出 `NotSupportedError` / `SecurityError`，安全降级返回 fallback lock。
4. `packages/browser/src/worker/index.ts`：
   - 调用 `acquireWorkerRuntimeLock({ signal: shutdownAbortController.signal, onStolen: () => { void handleShutdown().finally(() => { try { self.close(); } catch { void 0; } }); } })`；
   - 若 `lock.stolen === true`，记录 `console.warn("[spherse-worker] recovered stale worker runtime lock via steal")`。

### 3.2 `RuntimeWorker` 收紧超时、`gracefulStop` 与 `pagehide` 统一释放

改动文件：
- `packages/browser/src/client/runtime-transport.ts`
- `packages/browser/src/client/instance-lock.ts`
- `packages/browser/src/main.tsx`
- `packages/browser/src/host-bridge-browser.tsx`

设计要点：
1. **`BOOT_TIMEOUT_MS` 收紧至 `15_000`**（`runtime-transport.ts`）。
2. **`pagehide` 无论 `event.persisted` 均释放锁并挂起 Worker**：
   - `instance-lock.ts`：`onPagehide` 移除 `if (event.persisted) return;`，无论是否进入 BFCache，均先调用 `options.onBeforePagehideRelease?.()` 再 `release()`。
   - `runtime-transport.ts`：`handlePagehide` 移除 `if (event.persisted) return;`，直接调用 `this.suspend()`。
   - BFCache 返回恢复：既有 `browser-resume-probe.ts` 在 `pageshow(persisted=true)` 触发 `handleResume()` → 重获 `spherse:browser-instance` → `resumeDefaultRuntimeWorker()` + `probeDefaultRuntimeWorker()`。
3. **`RuntimeWorker.gracefulStop(timeoutMs = 1_000)`（分离式优雅停机，不永久置 `suspended` 也不置 `shutDown`）**：
   - 用于 OAuth 跳转前让当前 Worker 主动完成 `app.dispose()` + `workerLock.release()`：
     - 同步阶段：若 `this.shutDown` 则返回；若无 `this.endpoint` 则等待任何在途 `pendingStopPromise` 后返回；
     - 否则捕获 `target = this.endpoint`，**立刻同步摘除** `this.endpoint = null`、`this.readyPromise = null`、`this.endpointReady = false`、`this.closeInfo = { reason: "closed" }`、清 `bootTimer`/`probe`，reject `rejectPendingBoot` 并触发一次 `notifyClosedListeners()`（**不置 `suspended = true`**，因为此时主线程仍持有 `spherse:browser-instance` 租约，直到真正触发 `pagehide` 才由 `suspend()` 置位——若用户关弹窗并按浏览器 Stop 按钮留在页面，后续 RPC/probe 可无感重启新 Worker，彻底消除孤立挂起态）；
     - 异步阶段：向已摘除的 `target` 发送 `{ type: SHUTDOWN_SIGNAL }`，等待 `{ type: SHUTDOWN_ACK_SIGNAL }`、超时 `timeoutMs`（1s）或被 `suspend()` 主动中止，最终 `target.dispose()`；
     - 记录 `pendingStop = { promise, forceFinish }`：
       - 若期间触发 `suspend()`（如 `pagehide` 提前到来）：立刻调用 `pendingStop.forceFinish()` 清除等待定时器并 `target.dispose()`；
       - 若期间触发 `shutdown()`（如 Tab takeover）：等待 `pendingStop.promise` 完成且不重复派发 `closedListeners`（仅当 `shutdown()` 自身拆除了活 `endpoint` 时才通知关闭）；
       - 若期间触发新 `acquire()`（如用户取消登录或关闭弹窗继续操作）：新 Worker 立即拉起并排队等待旧 Worker 释放 `spherse:worker-runtime`（约 50ms），绝不被旧 `gracefulStop` 误杀。
   - 导出 `gracefulStopDefaultRuntimeWorker(timeoutMs?: number): Promise<void>`。
4. **`main.tsx` 单实例租约守卫注入**：
   - `createBrowserHostBridge(options?: { onResumeRuntime?: () => void })` 接收 `onResumeRuntime`，`main.tsx` 将 `() => { void handleResume(); }`（走 `activeLease.isActive()` 与锁重获检查）注入 `createBrowserHostBridge`（经由延迟绑定引用避免循环初始化），供 `cloud-auth` 的 `onCancelOAuthNavigate` 调用，绝不绕过单实例租约直接拉起 Worker。

### 3.3 启动失败恢复视图与 Onboarding 卡片门控修复

改动文件：
- `packages/app/src/lib/host-bridge.ts`
- `packages/browser/src/host-bridge-browser.tsx`
- `packages/app/src/stores/app-store.ts`
- `packages/app/src/hooks/use-startup-restore.ts`（新增，保持 `App.tsx` 不含 `useRef` 并满足 `App.structure.test.ts` 与 150 行软阈值）
- `packages/app/src/components/StartupRecoveryView.tsx`（新增）
- `packages/app/src/App.tsx`
- `packages/app/src/layouts/ConnectionCapabilitiesBridge.tsx`
- `packages/app/src/features/onboarding/OnboardingPage.tsx`

设计要点：
1. **`StartupPolicy` 扩展**：
   - `packages/app/src/lib/host-bridge.ts`：`restoreFailureNotice?: "connect-failed" | "unexpected" | "runtime-recovery"`。
   - `packages/browser/src/host-bridge-browser.tsx`：`startup: { redirectMissingProjectToIndex: true, restoreFailureNotice: "runtime-recovery" }`。
2. **`app-store.ts` 保留 `connection` 并追踪 `restoreError`**：
   - 新增 `StartupRestoreError = { readonly kind: "timeout" | "failed"; readonly message: string }`、`restoreError: StartupRestoreError | null`、`clearRestoreError: () => void`。
   - `classifyRestoreError(err)`：检查 `(err as { name?: unknown })?.name === "TimeoutError"` 或错误消息匹配 `/timeout|timed out/i` → `"timeout"`，否则 `"failed"`。
   - `restoreProjects(bridge, opts)`：
     - `initialGate` 为 `true` 时重置 `{ initializing: true, restoreError: null }`；
     - 在 `catch (err)` 中写入 `restoreError: classifyRestoreError(err)`、`...(initialGate ? { initializing: false } : {})`，若此前已取得非空 `connection.baseUrl` 则一并写入 `connection` 并调用 `syncSharedRpcForConnectionChange(connection)` 后重抛；
     - `restoreProjects` 与 `refreshProjects` 成功时清除 `restoreError: null`。
3. **`ConnectionCapabilitiesBridge.tsx` 在 `restoreError !== null` 时暂停后台探测**：
   - 订阅 `const hasRestoreError = useAppStore((s) => s.restoreError !== null);`；当 `hasRestoreError` 为 `true` 时清理 `retryTimer` 并跳过 `fetchCapabilities`，防止 `<StartupRecoveryView />` 展示期间后台连起 6 次 Worker 重试并干扰用户点击「重试」。`App.tsx` 同时在展示 `<StartupRecoveryView />` 时不挂载 `<ConnectionCapabilitiesBridge />`。
4. **`use-startup-restore.ts` + `App.tsx` + `<StartupRecoveryView />`**：
   - `useStartupRestore()` 封装：
     - 初始挂载时执行 `runRestore({ initialGate: true })` 并初始化 `useBusStore.getState().init(bridge)`；
     - `retryRestore()`（用户点击「重试」）：防重入（`inFlightRef`）、置 `retrying = true`，先通过 `getSharedRpcClient(baseUrl, ...).reconnect().catch(() => {})` 触发新鲜重连，再调用 `restoreProjects(bridge, { initialGate: false, onBeforeReady })`（不翻 `initializing`，保持 `<StartupRecoveryView />` 挂载并展示「正在重试…」禁用态），成功后调用 `useBusStore.getState().init(bridge)` 并按当前 hash 决定是否进入默认项目（若已在 `#/project/:id` 则留在原项目路由）；失败不调 `useBusStore.init`，保留恢复视图；
     - `useReconnectedSync` 回调：若 `inFlightRef.current` 为 `true` 直接跳过（防止 `retryRestore` 的 `reconnect()` 触发 `onReopen` 造成双并发 restore 或误弹 `app.resumeSyncFailed`）；若当前 `restoreError !== null`，触发 `runRestore({ initialGate: false, reconnectFirst: false })` 无感自愈；否则走原有 `refreshProjects` 逻辑。
   - `App.tsx` 保持无 `useRef`、极薄壳层：当 `!initializing && restoreError !== null && bridge.startup?.restoreFailureNotice === "runtime-recovery"` 时渲染 `<StartupRecoveryView error={restoreError} retrying={retrying} onRetry={retryRestore} />`（同时保留 `<Toaster />`、`<AuthNoticeBridge />` 等挂载）。
5. **`OnboardingPage.tsx` 修复 `createEmpty` 未门控回落**：
   - 引入 `const runtimeCapabilities = useRuntimeCapabilities();`。
   - 当 `isCreateNameMode && runtimeCapabilities === null` 时，不进入 `: isCreateNameMode ?` 渲染「创建空项目」，而是展示轻量「正在准备本地运行环境…」占位提示；一旦 `runtimeCapabilities !== null`，按既有逻辑展示「快速开始 + 项目市场 + 导入备份」（或在 `createQuickStartProject` 不可用时正常回落到「创建空项目」）。

### 3.4 OAuth 慢跳转兜底、取消恢复与超时错误细分（前端 + `services/cloud`）

改动文件：
- `packages/app/src/lib/host-bridge.ts`
- `packages/browser/src/auth/cloud-auth.ts`
- `packages/browser/src/host-bridge-browser.tsx`
- `packages/app/src/features/settings/AccountPanel.tsx`
- `packages/app/src/features/settings/AuthNoticeBridge.tsx`
- `packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts`
- `services/cloud/internal/supabase/jwks.go`
- `services/cloud/internal/httpapi/auth_handlers.go`
- `services/cloud/openapi.yaml`

设计要点：
1. **跨层类型扩展（`packages/app/src/lib/host-bridge.ts`）**：
   - `CloudAuthState` error code 增加 `"timeout"`；
   - `CloudAuthCallbackNotice` error code 增加 `"upstream_timeout"`；
   - `AuthHostApi` 增加可选 `cancelOAuthSignIn?(): void`。
2. **`packages/browser/src/auth/cloud-auth.ts`**：
   - `BrowserAuthOptions` 新增可选 `stopNavigation?: () => void`、`onBeforeOAuthNavigate?: () => Promise<void>`、`onCancelOAuthNavigate?: () => void`；
   - `signInWithOAuth`：递增 `oauthNavGen`，未注入 `onBeforeOAuthNavigate` 时同步 `navigate(loginUrl)`，注入时先等待 `onBeforeOAuthNavigate().catch(() => {})` 再在 `myGen === oauthNavGen && !disposed` 时 `navigate(loginUrl)`；
   - `cancelOAuthSignIn`：递增 `oauthNavGen`、`try { stopNavigation(); } catch {}`、`onCancelOAuthNavigate?.()`；
   - `parseAndStripCallbackNotice`：映射 `auth_error === "upstream_timeout"`；
   - `fetchAuthState()`：维护 `let timedOut = false`，HTTP 读取完成后立即 `clearTimeout(timer)`（不拖到 `syncRuntimeAndEmit` 之后）；`res.json()` 内层 `catch` 若 `timedOut` 直接转入外层超时处理（发射 `code: "timeout"` 而非 `"invalid_response"`）；
   - `signOut()`：维护 `let timedOut = false`，HTTP 返回后立即 `clearTimeout(timer)`，超时构造 `const err = new Error("Sign out request timed out"); err.name = "TimeoutError"; throw err;`。
3. **`AccountPanel.tsx` 与 `AuthNoticeBridge.tsx`**：
   - `AccountPanel.tsx`：
     - `SIGN_IN_SLOW_HINT_MS = 10_000`：`busy === "signing-in"` 超过 10s 后原地展示 `settings.account.signInSlowHint` 与「取消」按钮（点击调 `auth.cancelOAuthSignIn?.()` 并清 `busy` 与 `signInSlow`）；
     - 监听 `window` `pagehide`（记 `hadPageHideRef = true`）与 `pageshow`（仅当 `event.persisted || hadPageHideRef.current` 时复位 `busy` 与 `signInSlow`，**不**在普通 `visibilitychange` 调 `window.stop()`，避免用户切去密码管理器/通知中心时误杀正常登录跳转）；
     - 错误态区分 `timeout`（`errorTimeout`）、`network`（`errorNetwork`）、`server` / `invalid_response`（`errorServer`）；
     - `handleSignOut` 检查 `(err as { name?: unknown })?.name === "TimeoutError"` 区分 `signOutTimeout` 与 `signOutFailed`。
   - `AuthNoticeBridge.tsx`：
     - `notice.code === "upstream_timeout"` → `settings.account.oauthTimeout`；
     - `signed-in` 校验 `state.status === "error" && state.code === "timeout"` → `settings.account.signInVerifyTimeout`。
4. **`services/cloud`**：
   - `internal/supabase/jwks.go:142`：`fmt.Errorf("%w: %v", ErrJWKSUnavailable, err)` 改为 `fmt.Errorf("%w: %w", ErrJWKSUnavailable, err)`，保留底层超时 unwrap 链；
   - `internal/httpapi/auth_handlers.go`：
     - 新增 `isUpstreamTimeout(err error) bool`：先排除 `err == nil || errors.Is(err, context.Canceled)`，再判 `errors.Is(err, context.DeadlineExceeded)` 或 `net.Error` 且 `Timeout()`；
     - 在 `HandleCallback` 为 `ExchangePKCE` + `sessions.Create` 加总预算上限 `oauthCallbackTimeout = 11 * time.Second`（严格小于 `http.Server.WriteTimeout` 15s，确保有充足余量写出 302 重定向），`EnsureGrant` 仅在剩余预算内以最多 2s 执行；
     - `ExchangePKCE` 或 `sessions.Create` 失败且 `isUpstreamTimeout(err)` 时重定向 `?auth_error=upstream_timeout`，其余维持 `?auth_error=oauth_failed`；
   - `openapi.yaml`：在 `/v1/auth/callback` 302 描述中完整列出 `auth=signed_in` 与 `auth_error` 取值（`cancelled`、`session_expired`、`upstream_timeout`、`oauth_failed`）。

---

## 4. 新增三语 i18n Key 清单

在 `packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts` 同步新增：
- `app.startup.timeoutTitle` / `app.startup.timeoutDesc`
- `app.startup.failedTitle` / `app.startup.failedDesc`
- `app.startup.retry` / `app.startup.retrying` / `app.startup.reload`
- `onboarding.connectingRuntime`
- `settings.account.signInSlowHint` / `settings.account.cancelSignIn`
- `settings.account.errorTimeout`
- `settings.account.oauthTimeout`
- `settings.account.signInVerifyTimeout`
- `settings.account.signOutTimeout`

---

## 5. 测试与验证计划

1. **`packages/browser` 单测**：
   - `packages/browser/src/__tests__/worker-lock.browser.test.ts`：覆盖宽限超时 `steal: true` 恢复、旧持有者 `onStolen` 回调、外部 `signal` 中止不触发 `steal`、Phase 2 等待期中止无锁泄漏、`waitTimeoutMs <= 0` 不触发 `steal`；
   - `packages/browser/src/__tests__/runtime-transport.browser.test.ts`：更新 `BOOT_TIMEOUT_MS` 断言至 `15_000`、更新 `pagehide(persisted=true)` 为同样挂起停机、补充 `gracefulStop`（收到 ack / 超时 / 与 `suspend()` / `shutdown()` / 新 `acquire()` 并发）；
   - `packages/browser/src/__tests__/instance-lock.browser.test.ts`：覆盖 `pagehide(persisted=true)` 同样释放锁并调用 `onBeforePagehideRelease`；
   - `packages/browser/src/__tests__/cloud-auth.node.test.ts`：覆盖 `onBeforeOAuthNavigate` / `cancelOAuthSignIn`、`upstream_timeout` 回调解析、`fetchAuthState` 请求与 body 读取超时分类、成功请求后慢 `syncCloudAuth` 不误判超时、`signOut` 超时抛 `TimeoutError`。
2. **`packages/app` 单测**：
   - `packages/app/src/stores/app-store.test.ts`：覆盖 `restoreProjects` 失败保留 `connection`、写入 `restoreError`（`timeout` / `failed` / `TimeoutError`）、重试成功清错；
   - `packages/app/src/App.test.tsx`（新增）：覆盖 `runtime-recovery` 启动超时保留原路由并展示 `<StartupRecoveryView />`、点击「重试」不闪 `app.loading` 且恢复原路由、`useReconnectedSync` 防重入自愈；
   - `packages/app/src/features/onboarding/OnboardingPage.test.tsx`：覆盖 Browser 端 `runtimeCapabilities === null` 不误露出「创建空项目」；
   - `packages/app/src/features/settings/AccountPanel.test.tsx` & `AuthNoticeBridge.test.tsx`：覆盖 10s 慢连接提示 + 取消、`pageshow(persisted)` 复位而普通 `visibilitychange` 不误杀登录、`timeout` / `invalid_response` / `upstream_timeout` / `signInVerifyTimeout` / `signOutTimeout`。
3. **`services/cloud` Go 测试**：
   - `services/cloud/internal/httpapi/router_test.go`：覆盖 `ExchangePKCE` / `sessions.Create` 返回 `context.DeadlineExceeded` / `net.Error` 超时 / 包装在 `ErrJWKSUnavailable` 内的超时重定向 `?auth_error=upstream_timeout`，`context.Canceled` 与其他错误维持 `?auth_error=oauth_failed`；
   - 运行 `go test -race ./...`。
4. **全量验证链**：
   - `npm run verify`；
   - `npm run test:e2e --workspace=packages/browser`。

---

## 6. Design Review 处理记录

独立 Design Doc Reviewer subagent 对初稿审查产出 2 Critical / 4 Important / 3 Medium / 4 Minor，全部采纳并修订入本版：

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| C1 | critical | `AccountPanel` 在 `pageshow`/`visibilitychange` 直接调 `cancelOAuthSignIn`→`resume/probe` 绕过单实例租约且普通切屏误杀正常 OAuth 跳转 | 已修：`onCancelOAuthNavigate` 经 `main.tsx` 的 `handleResume()` 走单实例租约守卫；`AccountPanel` 仅在 `pageshow(persisted \|\| hadPageHide)` 复位 `busy`，不在普通 `visibilitychange` 调 `window.stop()`（§3.2、§3.4） |
| C2 | critical | 启动失败写入 `connection.baseUrl` 后 `ConnectionCapabilitiesBridge` 会在 `<StartupRecoveryView />` 期间后台连续拉起最多 6 次 Worker 并干扰手动重试 | 已修：`ConnectionCapabilitiesBridge` 在 `restoreError !== null` 时暂停并清 timer，且 `App.tsx` 在恢复视图下不挂载该桥接（§3.3） |
| I3 | important | `App.structure.test.ts:12` 禁止 `App.tsx` 使用 `useRef` | 已修：将启动恢复与重试状态机抽离至 `packages/app/src/hooks/use-startup-restore.ts`（§3.3） |
| I4 | important | `retryRestore` 触发 `reconnect()` 会与 `useReconnectedSync` 竞态、默认 `initialGate: true` 卸载恢复视图、失败后调 `useBusStore.init` 触发二次重连 | 已修：`inFlightRef` 门控 `useReconnectedSync`、重试传 `{ initialGate: false }`、仅首启或重试成功后调 `useBusStore.init`（§3.3） |
| I5 | important | `gracefulSuspend` 与 `shutdown()`/`resume()`/`suspend()` 竞态导致双发 `onClosed` 或误杀新 Worker | 已修：改为同步摘除旧 endpoint 的 `gracefulStop()`（不置 `suspended`），与 `suspend()`/`shutdown()`/`acquire()` 协同（§3.2） |
| I6 | important | `jwks.go:142` 用 `%v` 剥离超时 unwrap 链，且 `HandleCallback` 缺短于 15s `WriteTimeout` 的总预算上限 | 已修：`jwks.go` 改 `%w`、`HandleCallback` 增加 11s 回调预算上限、`isUpstreamTimeout` 显式排除 `context.Canceled`（§3.4） |
| M7 | medium | `worker-lock.ts` Phase 2 中止响应性、`onStolen` 闭包释放与被抢占 Worker 主动退出、`waitTimeoutMs <= 0` 语义 | 已修：Phase 2 挂 `signal` abort 监听、`onStolen` 先 `release()` 再自停并 `self.close()`、明确 `<= 0` 禁用超时（§3.1） |
| M8 | medium | `cloud-auth.ts` body 读取超时误判 `invalid_response`、timer 清理偏晚、`DOMException` 跨 realm `instanceof` | 已修：HTTP 读完即清 timer、`res.json()` 内层 `catch` 检 `timedOut`、`signOut` 抛 `name = "TimeoutError"` 的标准 `Error`（§3.4） |
| M9 | medium | 关闭 `SettingsModal` 后按浏览器停止按钮可能留下 `suspended` Worker | 已修：`gracefulStop` 不置 `suspended = true`，主线程仍持租约时后续调用自动拉起新 Worker（§3.2） |
| m10–m13 | minor | 行号/路径修正、`TimeoutError` 归类、既有单测更新清单、`openapi.yaml` 完整枚举 | 全部采纳并补入 §1、§3.3、§3.4、§5 |

---

## 7. Code Review 处理记录

独立 Code Reviewer subagent 对首版实现 commit `10770f7d` 审查产出 1 Critical / 2 Important / 2 Medium / 3 Minor + 2 项未验证疑点，全部实质问题已采纳修复：

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| C1 | critical | `app-store.restoreProjects` 失败分支无条件覆写 `connection`、调 `syncSharedRpcForConnectionChange` 销毁在用 RPC 客户端并写入 `restoreError`，破坏 Web 端 `MobileConnectPage` 候选连接校验契约 | **已修**：新增显式 `recordRestoreError?: boolean`（默认 `false`），仅 `useStartupRestore` 在 `runtime-recovery` 宿主传入 `true`，且仅在当前 `connection.baseUrl === ""` 时保留已解析连接；并在 `MobileConnectPage.test.tsx` 与 `app-store.test.ts` 补齐回归断言 |
| I1 | important | 非 `runtime-recovery` 宿主启动恢复失败后 `restoreError` 残留冻结 `ConnectionCapabilitiesBridge`，且零项目场景下 `hasRestoreError: true -> false` 未补拉能力 | **已修**：仅 `runtime-recovery` 宿主记录 `restoreError`；`ConnectionCapabilitiesBridge` 在 `!cached`（即使 `activeProjectId === null`）时也触发拉取，并补单测验证 |
| I2 | important | `retryRestore` 吞掉 `rpcClient.reconnect()` 异常后继续调 `restoreProjects`，导致单次重试失败连续拉起两次 Worker 等 30s | **已修**：`RestoreProjectsOptions` 新增 `onBeforeRestore`，将 `rpcClient.reconnect()` 纳入 `restoreProjects` 的单一 `try/catch`，失败直接归类写入 `restoreError` 不再触发二次启动，并补 `App.test.tsx` 回归单测 |
| M1 | medium | `RuntimeWorker.shutdown()` 在 `gracefulStop` 在途且新 `endpoint` 已启动时仅等新 Worker ack 即 `dispose()` 强杀旧 Worker | **已修**：`shutdown()` 通过 `Promise.all` 同时等待 `inFlightStop.promise` 与新 `target` ack 后再 `dispose()`，并补并发单测 |
| M2 | medium | 缺 Phase 2 steal 中止/二次抢占、`gracefulStop` 超时/并发、`App` 重试失败与 `inFlightRef` 抑制、`net.Error` 超时与 `jwks.go` `%w` unwrap 单测 | **已修**：全量补齐 6 个测试文件中的对应回归用例 |
| m1 | minor | `<StartupRecoveryView />` 在 `retrying` 期间禁用「刷新页面」按钮 | **已修**：移除刷新按钮的 `disabled={retrying}` |
| m2 | minor | 后台 `useReconnectedSync` 自动恢复进行中点击「重试」无视觉反馈 | **已修**：非首启恢复若存在 `restoreError` 同步置 `retrying = true` |
| m3 | minor | `useAppStore.clearRestoreError` 全仓无调用方 | **已修**：移除未使用的 `clearRestoreError` 公共 action |
| U1 | 未验证疑点 | 异步 `gracefulStop`（≤1s）后调用 `window.location.assign` 在真机 iOS Safari 实测表现 | 已记录至 `docs/dev/backlog.md` 作为真机回归核验项 |
| U2 | 未验证疑点 | `worker/index.ts` 已在 `handleShutdown` 中超过 5s 后触发 `onStolen` 立即 `self.close()` 的取舍 | 保持现状：新 Worker 已获锁运行，旧 Worker 立即退出比继续并发写 OPFS 更安全，且由存储层 CAS fencing 兜底 |
