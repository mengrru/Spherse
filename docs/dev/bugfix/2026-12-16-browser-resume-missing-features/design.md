# Design: 修复 Browser 版退出重返页面后部分 Feature 消失与后台恢复缺陷

- 日期：2026-12-16
- 状态：implemented（已完成设计评审、实现、独立 code review 全部反馈修复与文档同步；注：iOS Safari Jetsam 自动重载命中 WebKit `NetworkCache` 存量旧 HTML 槽的后续根治见 [`2026-12-16-browser-ios-jetsam-stale-html/design.md`](../2026-12-16-browser-ios-jetsam-stale-html/design.md)）
- 分支：`fix/browser-resume-missing-features-6d2f`（基于 `origin/dev` `b8778bd8`）
- 复现环境：Prod（`https://spherse.app/`）、iOS Safari，确认已拿到 `v0.7.0` 后稳定复现

---

## 1. 背景与根因分析

用户反馈：Browser 版在 iOS Safari 上退出浏览器再直接回到已打开的 `spherse.app` 页面后，部分功能消失（如 `AgentRow` 上直接显示的新建对话 `+` 按钮、`spherse` 供应商等），手动刷新后恢复。

对照最新源码与现网响应头逐一排查，得出主因 + 次因结论：

1. **入口 HTML HTTP 缓存策略缺陷（主因）**
   - `.github/workflows/deploy-browser-prod.yml` 的 Cloudflare Pages `_headers` 仅配置了 `/index.html`（`Cache-Control: no-cache`），**漏配根路径 `/`**。
   - 现网实测 `GET https://spherse.app/` 返回 `200 OK` 与 Cloudflare Pages 默认头 `cache-control: public, max-age=0, must-revalidate`（无 `no-store`），仅 `/index.html` 的 `308 -> /` 重定向命中了 `no-cache`。
   - iOS Safari 在退出后重新打开恢复已打开标签页（Session Restore / Tab Restoration）时，对未声明 `no-store` 的主文档可能命中旧磁盘缓存 / 会话状态缓存，导致加载旧入口或旧快照；手动刷新会绕过缓存重校验从而恢复。
   - 注：经与用户确认，本次**不引入** `build-meta.json` 自动刷新 / 版本漂移轮询，仅补齐 `_headers` 与后台恢复链路全套加固。
2. **Browser DedicatedWorker 后台恢复 / 重建闭环缺失（重要次因）**
   - `packages/browser/src/client/runtime-transport.ts`：`RpcWorkerTransport` 未实现 `onReopen`、`reconnect()` 与 `probe()`。一旦 Worker 在 iOS 后台被系统杀死、因 `onerror` 退出、或因 `pagehide(persisted=false)` 被静默 `dispose()`（`notifyClosed = false`），在途 `RpcClient` 调用永久挂死，且后续懒重建新 Worker 后：
     - `RpcClient` 不会触发 `onReopen` → `useBusStore` 停在 `"closed"` 或旧态不重订阅 bus、不推进 `resumedAt` → `ConnectionCapabilitiesBridge` 不重拉 `connection.capabilities`、`App.tsx` 不补偿刷新项目列表、`SessionLinkRpc` 不重连会话；
     - `packages/browser/src/client/instance-lock.ts`：持有 Web Lock 会阻断 bfcache，iOS Safari 退后台触发 `pagehide(persisted=false)` 时会同时释放 Worker 与 Web Lock；若页面未被真正销毁而在回到前台时复活，既无锁重获门禁也无 resume 探活。
3. **Worker 重建后 `cloud-auth` 未重同步 `settings.syncCloudAuth`（重要次因）**
   - `packages/browser/src/auth/cloud-auth.ts`：`lastSyncedAuth` 缓存在主线程闭包中。Worker 重建后新 `BrowserRpcApp` 内的 `ModelCatalog.cloudAuthStatus` 复位为 `"unknown"`（`getRuntimeConfiguredProviders()` 返回 `{ spherse: false }`），主线程跳过 `settings.syncCloudAuth(true)`，导致默认模型下拉框（`DefaultModelField`）与 Agent 编辑页模型下拉框（`ModelConfigField`）中 **`spherse` 供应商消失**直至刷新。
4. **`media-query-store.ts` 缺少前台复核（边缘次因）**
   - `packages/app/src/hooks/media-query-store.ts` 仅监听 `mql.addEventListener("change")`。在 iOS Safari 退出/后台恢复（`pageshow` / `visibilitychange(visible)`）若浏览器未补发 `MediaQueryList` 的 `change` 事件或既有 `MediaQueryList` 对象状态滞后，`useViewport()` / `usePointer()` 可能停留在旧快照（如 `"wide"` / `"fine"`），导致 `AgentRow` 的 `alwaysShowNewSession = isNarrow || isCoarsePointer` 失效。

---

## 2. 详细设计

### 2.1 Prod Cloudflare Pages `_headers` 修复

改动文件：`.github/workflows/deploy-browser-prod.yml`

将生成 `_headers` 的片段更新为：
```
/
  Cache-Control: no-cache, no-store, must-revalidate

/index.html
  Cache-Control: no-cache, no-store, must-revalidate

/sw.js
  Cache-Control: no-cache, no-store, must-revalidate

/assets/*
  Cache-Control: public, max-age=31536000, immutable
```
- 根路径 `/` 与 `/index.html` 均声明 `no-store`，禁止写入 HTTP 磁盘缓存，避免 iOS Safari / Chrome 在退出重启恢复标签页时复用旧 HTML（同时显式放弃 bfcache，这与 Web Locks 单实例门禁语义一致）；
- `/assets/*` 维持 `immutable` 长期缓存，静态资源仍零重复下载。

### 2.2 DedicatedWorker 心跳探活、`suspend`/`resume` 门禁、`onReopen` 与 `reconnect()`

改动文件：
- `packages/browser/src/worker/index.ts`
- `packages/browser/src/worker/rpc-app.ts`
- `packages/browser/src/client/runtime-transport.ts`

1. **Worker 侧心跳响应**：
   - 控制帧：`PING_SIGNAL = "spherse-worker-ping"`、`PONG_SIGNAL = "spherse-worker-pong"`。
   - `worker/index.ts` 在 `self.addEventListener("message", ...)` 中收到 `{ type: PING_SIGNAL, id }` 时（若 `!shuttingDown`），以 `try/catch` 回发 `{ type: PONG_SIGNAL, id }`。
   - `worker/rpc-app.ts` 在 `port.onmessage` 中忽略 `PING_SIGNAL`（同 `SHUTDOWN_SIGNAL`），不传入 `RpcConnectionHandler.onMessage`。
2. **`RuntimeWorker` 恢复与单写门禁状态机**（`runtime-transport.ts`）：
   - 构造参数支持可选 `{ probeTimeoutMs?: number }`（默认 `DEFAULT_PROBE_TIMEOUT_MS = 5_000`）。
   - 状态字段：
     - `hasAttemptedBoot = false`（首次调用 `acquire()` 置 `true`）；
     - `everOpenedOrClosed = false`（粘性标志：首次收到 `READY_SIGNAL`、首次启动失败/超时或首次主动通知关闭时置 `true`，镜像 `RpcWsTransport` 语义，保证冷启动失败后重连仍能触发 `onReopen` 恢复 `useBusStore`）；
     - `endpointReady = false`（当前 `endpoint` 是否完成就绪握手，在 `READY_SIGNAL` 到达时于 `resolve()` 之前置 `true`，`resetEndpoint` / `dispose` 时清 `false`）；
     - `suspended = false`（单实例锁释放后的挂起门禁：`pagehide(persisted=false)` 置 `true`，阻止任何并发 RPC 在未重新持有 Web Lock 前偷偷拉起 Worker 破坏 OPFS 单写不变量）；
     - `reconnectPromise: Promise<void> | null = null`（合并并发 `reconnect()` 调用）；
     - `reopenListeners = new Set<() => void>()`；
     - `probeTimer`、`activeProbeId`、`nextProbeId`。
   - **`suspend()` 与 `resume()`**：
     - `suspend()`：若 `this.shutDown` 则返回；置 `this.suspended = true`，清理 `probeTimer`、`bootTimer`；若存在 `this.endpoint`，调 `this.resetEndpoint(this.endpoint, true, new Error("spherse runtime worker suspended"))`——**必须 `notifyClosed = true`**，使 `RpcClient` 立即失败全部在途 `pendingCalls`/`pendingSubs`（防止 `cloud-auth` `pendingRefresh` 或 UI 操作永久挂死）；
     - `handlePagehide(event)`：若 `event.persisted` 为 `false`，调用 `this.suspend()`（同时移除 `pagehide` 监听，待下次 `acquire()` 重新注册）；
     - `resume()`：若 `this.shutDown` 则返回；置 `this.suspended = false`。
     - `acquire()`：若 `this.suspended` 为 `true`，不创建 Worker，直接返回 `{ ready: Promise.reject(new Error("spherse runtime worker suspended")), send: () => {} }`。
     - `send()`：若 `this.shutDown || this.suspended` 直接返回。
   - **首次启动 vs 重建就绪（`READY_SIGNAL`）**：
     - 若 `this.shutDown || this.endpoint !== endpoint || settled` 直接返回；
     - 置 `settled = true`、`this.endpointReady = true`、`this.rejectPendingBoot = null`、`this.clearBootTimer()`；
     - `const shouldNotifyReopen = this.everOpenedOrClosed; this.everOpenedOrClosed = true;`
     - `resolve()`；若 `shouldNotifyReopen`，逐个 `try/catch` 调用 `[...this.reopenListeners]`。
   - **控制帧过滤**：
     - 收到 `PONG_SIGNAL` 且 `data.id === this.activeProbeId` → `clearProbe()`；
     - RPC 帧解析分支忽略 `PING_SIGNAL`、`PONG_SIGNAL`。
   - **`probe()`**：
     - 若 `this.shutDown || this.suspended || !this.hasAttemptedBoot` → 返回；
     - 若 `!this.endpoint` → 调用 `this.acquire().ready.catch(() => {})` 重建 Worker（就绪后自动触发 `onReopen`）；
     - 若 `!this.endpointReady` → 正在启动中，返回；
     - 若 `this.activeProbeId !== null` → 已有在途探活，返回去重；
     - 发送 `{ type: PING_SIGNAL, id }`（`postMessage` 抛错则立刻 `resetEndpoint(endpoint, true)` 并 `acquire().ready.catch(() => {})`）；
     - 启动 `probeTimer`（`probeTimeoutMs`）：超时后检查 `!this.shutDown && !this.suspended && this.endpoint === endpoint && this.activeProbeId === id`，清理探活状态 → `resetEndpoint(endpoint, true)` → `acquire().ready.catch(() => {})`。
   - **`reconnect()`**：
     - 若 `this.shutDown` → reject `"spherse runtime worker shut down"`；
     - 若 `this.suspended` → reject `"spherse runtime worker suspended"`；
     - 若 `this.reconnectPromise` 非空 → 复用返回；
     - 若 `this.endpoint && !this.endpointReady && this.readyPromise` → 复用当前正在启动的 `readyPromise`（不误杀 `probe()` 刚拉起的新 Worker）；
     - 否则若存在 `this.endpoint` 先 `resetEndpoint(this.endpoint, false, new Error("spherse runtime worker reconnecting"))`，再调用 `this.acquire().ready` 并挂载 `reconnectPromise` 直至 settle。
   - **`shutdown()` 与竞态收口**：
     - 入口同步置 `this.shutDown = true`、`this.suspended = false`、`this.clearProbe()`、`this.clearBootTimer()`；
     - `failBoot`、`READY_SIGNAL`、`probeTimer` 全部守卫 `if (this.shutDown) return;`；
     - 结束时 `this.dispose()`（`notifyClosed = false`）并统一触发一次 `closedListeners`，保证绝不双发。
   - **默认实例导出**：
     - 导出 `suspendDefaultRuntimeWorker()`、`resumeDefaultRuntimeWorker()`、`probeDefaultRuntimeWorker()`（与既有 `shutdownDefaultRuntimeWorker()`、`disposeDefaultRuntimeWorker()` 并列）。
   - **`RpcWorkerTransport`**：
     - 补齐 `reconnect()`、`onReopen(handler)`、`probe()`。

### 2.3 Browser 前台恢复探活与单实例锁恢复

改动文件：
- `packages/browser/src/client/browser-resume-probe.ts`（新增）
- `packages/browser/src/main.tsx`

1. **`setupBrowserResumeProbe(options)`**：
   - 入参：`{ onResume: () => void; debounceMs?: number; now?: () => number }`（默认 `debounceMs = 1_500`）。
   - 状态：`hasBeenHidden = false`、`lastResumeAt = -Infinity`。
   - 规则：
     - `visibilitychange` → `"hidden"`：置 `hasBeenHidden = true`；
     - `pagehide`：置 `hasBeenHidden = true` 且 **`lastResumeAt = -Infinity`**（确保真实挂起/退后台周期绝不被此前去抖吞掉）；
     - `visibilitychange` → `"visible"`：仅当 `hasBeenHidden` 为 `true` 时清零 `hasBeenHidden` 并在满足去抖时触发 `onResume()`；
     - `pageshow`：仅当 `event.persisted || hasBeenHidden` 时清零 `hasBeenHidden` 并在满足去抖时触发 `onResume()`（冷启动首次 `pageshow(false)` 不误触发）；
     - `online`：仅当 `document.visibilityState !== "hidden"` 且满足去抖时触发 `onResume()`。
   - 返回 cleanup 函数移除全部 4 个事件监听。
2. **`packages/browser/src/main.tsx` 集成与 Web Lock 重获门禁**：
   - `bootBrowserApp()`、`handleTakeover`、`handleRetry` 传 `onBeforePagehideRelease: suspendDefaultRuntimeWorker`；
   - `mountApp(lease)` 中：
     - `handleTakenOver` 缓存共享 `takeoverPromise`（重入直接返回同一 Promise，保证 `instance-lock` 必定等待 `shutdownDefaultRuntimeWorker()` 完成后才 `release()`），并在首行调用 `disposeResumeProbe?.()`；
     - 维护 `activeLease = lease`、`reacquirePromise: Promise<void> | null = null`；
     - `onResume` 回调：
       - 若 `takenOverHandled` → 返回；
       - 若 `activeLease.isActive()` → 调 `resumeDefaultRuntimeWorker()`（容错防御）与 `probeDefaultRuntimeWorker()`；
       - 若 `!activeLease.isActive()`（因 `pagehide(persisted=false)` 释放锁并挂起 Worker）：
         - 串行复用 `reacquirePromise`：在 `try/catch/finally` 中调用 `acquireBrowserInstanceLock({ onBeforePagehideRelease: suspendDefaultRuntimeWorker, onTakenOver: handleTakenOver })`（经 options 直接注入 `onTakenOver`，消除注册间隙）：
           - 若 `result.status === "acquired"`：若此时 `takenOverHandled` 已置位则 `result.lease.release()` 返回；否则更新 `activeLease = result.lease`，若 `!activeLease.isActive()` 则触发 `handleTakenOver()`，否则调用 `resumeDefaultRuntimeWorker()` + `probeDefaultRuntimeWorker()`；
           - 若 `result.status === "blocked"` 或抛出意外异常：触发 `void handleTakenOver()` 切至 `SingleInstanceGate("taken-over")`（并永久关闭 Worker），严格守住 OPFS 单写不变量。

### 2.4 `cloud-auth` 串行化运行时同步、Worker 重建重同步与 `AgentDialogForm` 联动

改动文件：
- `packages/browser/src/auth/cloud-auth.ts`
- `packages/browser/src/host-bridge-browser.tsx`
- `packages/app/src/features/agent-dialog/AgentDialogForm.tsx`

1. `BrowserAuthOptions` 新增可选 `onRuntimeReopen?: (listener: () => void) => () => void`（不改动 `@spherse/app` 公共 `AuthHostApi` 类型）。
2. `host-bridge-browser.tsx` 将 `rpcClient.onReopen` 注入 `createBrowserAuthApi`。
3. `createBrowserAuthApi` 内部状态机升级：
   - 引入单调 `runtimeEpoch = 0`、`authGen = 0`、`desiredAuth: boolean | null = null`、`syncedRuntimeEpoch = -1`、`syncedAuth: boolean | null = null`、`syncLoopPromise: Promise<boolean> | null = null`。
   - 串行 `ensureRuntimeSynced()` 循环：只要 `!disposed && desiredAuth !== null && (syncedRuntimeEpoch !== runtimeEpoch || syncedAuth !== desiredAuth)`，针对当前 `(targetEpoch, targetAuth)` 调用 `onSyncAuthToRuntime(targetAuth)`；仅当返回时仍匹配 `(targetEpoch, targetAuth)` 才推进 `(syncedRuntimeEpoch, syncedAuth)`；失败跳出循环返回 `false`，不覆盖较新的期望态。
   - `signOut()`：登出请求成功后立刻递增 `authGen += 1`、置 `desiredAuth = false` 再 `await ensureRuntimeSynced()`，杜绝并发 Worker 重建将旧 `signed-in` 反向同步进新 Worker。
   - `fetchAuthState()`：请求前捕获 `gen = authGen`；响应解析后若 `disposed || gen !== authGen` 丢弃过期结果；否则置 `desiredAuth = parsed.authenticated` → `await ensureRuntimeSynced()` → 再次校验 `gen === authGen` 后 `emit(next)`。
   - `onRuntimeReopen` 回调 `handleRuntimeReopen()`：递增 `runtimeEpoch += 1`；若 `desiredAuth !== null` 则 `await ensureRuntimeSynced()`，同步成功且当前 `currentState` 仍与 `desiredAuth` 一致时 `emit(currentState)`（驱动已打开的 `SettingsTabs` / `AgentDialogForm` 刷新 `configured["spherse"]`）；若 `desiredAuth === null` 则触发 `void runRefresh(true)`。
   - `handleVisibilityChange` 与新增 `window` `pageshow`（守卫 `typeof window !== "undefined"`）监听：若 `desiredAuth !== null` 且尚未同步到最新 `runtimeEpoch`，即使在 30s 冷却期内也立刻补发 `ensureRuntimeSynced()` 并在成功后 `emit(currentState)`；冷却期满后照常 `runRefresh(true)`。
   - `dispose()` 清理 `unsubscribeRuntimeReopen` 与 `pageshow` 监听。
4. `packages/app/src/features/agent-dialog/AgentDialogForm.tsx`：
   - 与 `SettingsTabs` 对齐：若 `cloud-auth` 启用且存在 `bridge.auth`，订阅 `bridge.auth.onAuthStateChange` 在 `signed-in` / `signed-out` 时仅刷新 `configuredProviders`（调用 `globalClient.getModelSettings()`），确保编辑 Agent 对话框跨 Worker 重建或早于 auth 同步打开时也能即时出现 `spherse` 选项。

### 2.5 `media-query-store.ts` 前台与 `pageshow` 复核

改动文件：
- `packages/app/src/hooks/media-query-store.ts`

1. 维护 `resumeListenersBound = false`，在 `ensureBound()`（当 `listeners.size > 0`）绑定：
   - `window.addEventListener("pageshow", handleResume)`（守卫 `typeof window !== "undefined" && typeof window.addEventListener === "function"`）；
   - `document.addEventListener("visibilitychange", handleVisibilityChange)`（守卫 `typeof document !== "undefined" && typeof document.addEventListener === "function"`，仅 `document.visibilityState === "visible"` 时调 `handleResume()`）。
2. `handleResume()` 逻辑：
   - 校验 `typeof window !== "undefined" && typeof window.matchMedia === "function"`；
   - 重新读取 `const fresh = window.matchMedia(query)`；
   - 若 `mql && fresh.matches !== mql.matches`：先从旧 `mql` 移除 `"change"` 监听，再更新 `mql = fresh` 与 `boundMatchMedia = window.matchMedia` 并给 `fresh` 挂单监听（先删后加，保持单监听不变量）；
   - 调用 `handleChange()`（`useSyncExternalStore` 内部以 `Object.is` 比较快照，未变化零重渲染，已变化立刻刷新 `useViewport()` / `usePointer()`）。
3. `unbind()` 完整移除 `mql` `"change"`、`window` `"pageshow"` 与 `document` `"visibilitychange"` 监听，并将 `resumeListenersBound = false`。

---

## 3. 边界条件矩阵

| 场景 | 预期行为 |
|---|---|
| iOS Safari 退出重开恢复 `spherse.app` 标签页 | `/` 与 `/index.html` 均带 `Cache-Control: no-cache, no-store, must-revalidate`，不落 HTTP 磁盘缓存，避免恢复旧版 HTML |
| iOS Safari 切后台/锁屏短时间（<30s）后回到页面，Worker 正常存活 | `browser-resume-probe` 发 `spherse-worker-ping`，<1ms 收到 `pong`，无重建、零闪烁 |
| iOS Safari 切后台期间系统杀掉 Worker（无 `onerror`）或 Worker 假死 | `probe()` 5s 超时 → `resetEndpoint(..., true)` + `acquire()` 重建新 Worker → 触发 `onReopen` → `useBusStore` 重订阅 + `ConnectionCapabilitiesBridge` 重拉能力 + `cloud-auth` 补发 `settings.syncCloudAuth(true)` |
| iOS Safari 退后台触发 `pagehide(persisted=false)` 释放锁并挂起 Worker，随后页面复活 | `pagehide` 立即 `suspend()`（`notifyClosed = true`，阻断并发 RPC 偷起 Worker）；前台恢复先重申请 Web Lock：成功则 `resume()` + `probe()` 重建 Worker；若已被其他标签页接管则 `handleTakenOver()` 切至 `SingleInstanceGate("taken-over")` |
| `pagehide` 发生在快速切屏（<1.5s）后 | `pagehide` 清零 `lastResumeAt`，下次 `visible`/`pageshow` 绝不被去抖吞掉 |
| Worker 在 `signOut()` 或初始 `fetchAuthState()` 在途时重建 | `runtimeEpoch` + `authGen` + 串行 `ensureRuntimeSynced()` 保证新 Worker 最终收敛到最新 `desiredAuth`，不会反向写入旧登录态 |
| 冷启动首次 Worker 初始化失败后切后台再回来 | `everOpenedOrClosed` 允许 `probe()` 重建并在就绪后派发 `onReopen`，恢复 `useBusStore` |
| 已被 takeover 停机（`shutDown === true`）后切回前台 | `probe()` / `resume()` / `onResume` 均为 no-op，绝不复活旧标签页 Worker |
| iOS Safari 后台恢复时 `matchMedia` 漏发 `change` 或 `MediaQueryList` 状态滞后 | `media-query-store` 在 `pageshow` / `visibilitychange(visible)` 复核 `window.matchMedia(query)` 并刷新订阅者，零额外重渲染 |

---

## 4. 测试与验证计划

1. **`packages/browser` 单测**：
   - `runtime-transport.browser.test.ts`：覆盖 `suspend`/`resume`（阻止无锁拉起、触发 `onClosed` 失败在途调用、`resume` 后 `probe` 重建触发 `onReopen`）、`probe()`（健康 pong、超时重建、`postMessage` 抛错重建、并发去重、首启失败后可恢复、`shutdown` 期间取消 `probeTimer` 不双发 `onClosed`）、`reconnect()` 并发合并；
   - `browser-resume-probe.browser.test.ts`（新增）：覆盖冷启动 `pageshow(false)` 不误触发、`hidden -> visible`、`pagehide` 清去抖、`pageshow(persisted=true)`、后台 `online` 忽略、前台 `online` 触发、双事件去抖、cleanup；
   - `cloud-auth.node.test.ts`：覆盖 `onRuntimeReopen` 重发 `syncCloudAuth` 与 `emit`、并发 `signOut` 不被旧 Worker 重建或过期 `fetchAuthState` 反转、同步失败后 `visibilitychange`/`pageshow` 冷却期内仍补发同步并 `emit`、`dispose()` 清理监听；
   - `worker-rpc-lifecycle.browser.test.ts`：覆盖 `BrowserRpcApp` 端口忽略 `spherse-worker-ping` 不干扰 RPC。
2. **`packages/app` 单测**：
   - `hooks/use-viewport.test.ts` & `hooks/use-pointer.test.ts`：覆盖 `pageshow` 与 `visibilitychange(visible)` 主动复核、旧 `MediaQueryList` 滞后时重绑单监听、卸载后完整清理监听器；
   - `features/agent-dialog/AgentDialogForm.test.tsx`：覆盖 `bridge.auth.onAuthStateChange` 触发时刷新 `configuredProviders`。
3. **验证链**：
   - 全量 `npm run verify`；
   - `packages/browser` Playwright E2E（`npm run test:e2e --workspace=packages/browser`）。

---

## 5. 文档同步计划

实现并验收后按 `doc-sync` 检查并更新：
- `docs/official/architecture/frontend.md`
- `docs/official/architecture/chat.md`（修正 L94 browser resume probe 描述）
- `docs/official/architecture/desktop.md`（同步 browser 壳 Web Locks + DedicatedWorker 挂起/恢复描述）
- `docs/official/project-structure.md`（同步新增 `browser-resume-probe.ts`）
- `docs/dev/backlog.md`

---

## 6. Design Review 处理记录

独立 subagent 对初稿审查发现 2 critical / 4 important / 4 medium / 2 minor，全部采纳并修订入本版：

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| C1 | critical | `pagehide(persisted=false)` 释放锁后到异步重获锁窗口内，任意 RPC 调用可绕过锁直接 `acquire()` 拉起 Worker 破坏 OPFS 单写 | 采纳：`RuntimeWorker` 引入 `suspend()` / `resume()` 门禁，`pagehide` 先 `suspend()` 阻断新 Worker 创建，待重获锁成功后才 `resume()` + `probe()`（§2.2、§2.3） |
| C2 | critical | `pagehide(persisted=false)` 静默 `dispose()`（`notifyClosed=false`）导致 `RpcClient` 在途调用与 `cloud-auth` `pendingRefresh` 永久挂死 | 采纳：`suspend()` 拆旧 endpoint 时以 `notifyClosed=true` 通知 `closedListeners`，`shutdown()` 仍走 `dispose()` 避免双发（§2.2） |
| I3 | important | `cloud-auth` 的 `handleRuntimeReopen` 与 `signOut` / 在途 `fetchAuthState` 存在状态反转与丢同步竞态 | 采纳：引入 `runtimeEpoch` + `authGen` + 串行 `ensureRuntimeSynced()` 循环（§2.4） |
| I4 | important | `shutdown()` 未取消 `probeTimer`，且 `probeTimer` / `READY_SIGNAL` 未守卫 `this.shutDown` | 采纳：`shutdown()` 入口立清 `probeTimer`/`bootTimer`，三处回调均守卫 `this.shutDown`（§2.2） |
| I5 | important | `browser-resume-probe` 去抖可能吞掉紧接 `pagehide` 的真实恢复，且后台 `online` 会误触锁申请 | 采纳：`pagehide` 清零 `lastResumeAt`，`online` 忽略 `hidden` 态（§2.3） |
| I6 | important | `main.tsx` 重获锁缺异常兜底、`onTakenOver` 存在注册间隙、`handleTakenOver` 重入未返回共享 Promise、`getSharedRpcClient().probe()` 有建客户端副作用 | 采纳：补 `try/catch/finally`、经 options 传 `onTakenOver`、共享 `takeoverPromise`、改调 `probeDefaultRuntimeWorker()`（§2.2、§2.3） |
| M7 | medium | 首次启动失败后 `hasBootedOnce=false` 导致 `probe()` 与 `onReopen` 均失效 | 采纳：改用 `hasAttemptedBoot` + `everOpenedOrClosed`（§2.2） |
| M8 | medium | 并发 `reconnect()` 互相误杀刚启动中的新 Worker | 采纳：合并 `reconnectPromise` 且复用正在启动中的 `readyPromise`（§2.2） |
| M9 | medium | `cloud-auth` 冷却内重试漏 `emit`、缺 `window` 守卫、`AgentDialogForm` 未订阅 `onAuthStateChange` | 采纳：同步成功后 `emit`、补 `typeof window` 守卫、`AgentDialogForm` 补订阅（§2.4） |
| M10 | medium | `media-query-store` 重绑漏更新 `boundMatchMedia` 且需防 `window`/`document` 监听重复注册 | 采纳：重绑同步更新 `boundMatchMedia`、加 `resumeListenersBound` 标记并在 `unbind()` 全清（§2.5） |
| m11–m12 | minor | `_headers` `no-store` 说明、`worker/index.ts` `postMessage` `try/catch`、`worker-rpc-lifecycle` 隔离、`doc-sync` 漏 `chat.md`/`desktop.md` | 全部采纳并补入 §2.1、§2.2、§4、§5 |

---

## 7. Code Review 处理记录

对首版实现 commit `fb1d5e95` 派发独立 subagent 审查，共 0 critical / 1 important / 3 medium / 3 minor，全部采纳并修复：

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| I1 | important | `main.tsx` 重获锁期间遇并发 `takeoverPromise` 未等待关停完成即同步 `result.lease.release()`，可提前放锁给接管方 | **已修**：抽出 `createBrowserResumeHandler`，发现 `takeoverPromise` 时先 `await pendingTakeover` 再 `finally { result.lease.release(); }`，并补单测验证放锁顺序 |
| M1 | medium | `AgentDialogForm` 初始加载与 `onAuthStateChange` 刷新 `configuredProviders` 缺请求序号守卫，存在乱序覆写竞态 | **已修**：增加共享 `settingsRequestIdRef` 单调序号守卫并补乱序回归单测 |
| M2 | medium | `cloud-auth.ts` 的 `handlePageShow` 仅响应 `persisted: true`（在 prod `no-store` 下几乎不触发）且缺 `pageshow` 与 `window` 清理单测 | **已修**：引入 `hasBeenHidden` 配合 `pagehide` / `pageshow`，允许 `event.persisted \|\| hasBeenHidden` 触发补同步，补齐 `pageshow` 与 `window.removeEventListener` 单测 |
| M3 | medium | 测试覆盖缺口（`probe` `postMessage` 抛错、`reconnect` 复用启动中 Worker、`authGen` 丢过期 `fetchAuthState`、`media-query-store` 卸 `pageshow`/`visibilitychange`、`createBrowserResumeHandler` 全分支） | **已修**：全部补齐回归单测 |
| m1 | minor | `RuntimeWorker.probe()` 在 `postMessage` 同步回 pong 时仍会挂起无效 5s `probeTimer` | **已修**：`setTimeout` 前增加 `activeProbeId !== id` 等守卫 |
| m2 | minor | `disposeDefaultRuntimeWorker` 已无调用方，属冗余导出 | **已修**：移除冗余导出 |
| m3 | minor | `cloud-auth.ts` 的 `ensureRuntimeSynced()` 在 `disposed === true` 时返回 `true` | **已修**：入口及循环末守卫 `disposed` 返回 `false` |
