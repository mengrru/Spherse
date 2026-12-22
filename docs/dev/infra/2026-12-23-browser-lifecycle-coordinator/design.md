# Browser 主线程单一 `BrowserLifecycleCoordinator` 与前台恢复调度器统一设计

- **日期**：2026-12-23
- **分支**：`refactor/browser-lifecycle-coordinator-8a4e`（stacked on PR #272 `refactor/browser-sw-worker-preview-gateway-3c7f`）
- **定位**：Browser 架构收敛路线图 PR 3 / 4

## 1. 背景与问题

经过 iOS Safari 多轮修复后，`packages/browser` 主线程存在 4 处相互独立的 DOM 生命周期监听与 2 套平行前台恢复调度器：

1. `packages/browser/src/client/instance-lock.ts`：监听 `pagehide`，经 `onBeforePagehideRelease` 回调调用 `suspendRuntimeAndBridge()` 后释放 Web Lock。
2. `packages/browser/src/client/runtime-transport.ts`：`RuntimeWorker` 自己通过 `registerPagehide()` 监听 `pagehide` 再次调用 `this.suspend()`，与 `instance-lock` 在同一 `pagehide` 事件上双调 `suspend()`。
3. `packages/browser/src/client/browser-resume-probe.ts`：独立监听 `visibilitychange` / `pagehide` / `pageshow` / `online`，手写 `hasBeenHidden` + `1500ms` 去抖逻辑，与 `packages/app/src/lib/resume-probe-scheduler.ts` 重复。
4. `packages/browser/src/auth/cloud-auth.ts`：独立监听 `visibilitychange` / `pagehide` / `pageshow`，维护独立的 `hasBeenHidden`，且回到前台时直接触发 `ensureRuntimeSynced()` / `/v1/auth/me`，可能抢在 Worker 恢复与重获锁之前发 RPC。
5. `packages/browser/src/host-bridge-browser.tsx`：`onBeforeOAuthNavigate` 直接调用 `gracefulStopDefaultRuntimeWorker()` 而未同步停用 `swPreviewBridge`（PR #272 review 遗留收敛项）。

## 2. 目标与非目标

### 目标
1. 扩展 `@spherse/app` 共享纯逻辑 `createResumeProbeScheduler`，支持 `onPageHide()` 与 `onPageShow(persisted, now)`（兼容 `hiddenThresholdMs: 0` 与 web 端 `30_000ms` 语义），并以子路径 `@spherse/app/resume-probe-scheduler` 导出供 `packages/browser` 复用。
2. 新增 `packages/browser/src/client/lifecycle-coordinator.ts`（`createBrowserLifecycleCoordinator`），成为 `packages/browser/src` 内**唯一**监听 `pagehide` / `pageshow` / `visibilitychange` / `online` 的主线程协调器，按确定顺序编排 `swPreviewBridge`、`RuntimeWorker`、`BrowserInstanceLease`、`cloud-auth` 与 SW 更新检查。
3. 清理 `instance-lock.ts`、`runtime-transport.ts`、`cloud-auth.ts` 内全部直接 DOM 生命周期监听；删除 `browser-resume-probe.ts` 及其独立测试文件，迁移并扩充协调器单测。
4. 通过 `lifecycle.prepareForOAuthNavigate()` 统一协调 OAuth 跳转前停用 `swPreviewBridge` 与 `gracefulStopDefaultRuntimeWorker()`。

### 非目标
- 不重写 `RuntimeWorker` 内部状态机或 Worker 消息信封协议（留给 PR 4）。
- 不改动 `packages/app/src/lib/web-resume-probe.ts` 的既有外部行为与阈值（`30s` / `10s`）。
- 不改动 `AuthHostApi` 公共接口（`@spherse/app/host-bridge`）。

## 3. 详细设计

### 3.1 扩展共享 `createResumeProbeScheduler`（`@spherse/app/resume-probe-scheduler`）

在 `packages/app/src/lib/resume-probe-scheduler.ts` 保持纯逻辑（无 DOM 访问）：

```ts
export interface ResumeProbeScheduler {
  onVisibilityChange(visibility: "visible" | "hidden", now: number): boolean;
  onPageHide(): void;
  onPageShow(persisted: boolean, now: number): boolean;
  onPageShowPersisted(now: number): boolean;
  onOnline(now: number): boolean;
}
```

状态与规则：
- `hiddenAt: number | null = null`
- `pageHidden = false`
- `lastProbeAt = -Infinity`
- `onVisibilityChange("hidden", now)`：`hiddenAt ??= now`，返回 `false`。
- `onVisibilityChange("visible", now)`：
  - 若 `pageHidden` 为真：清零 `pageHidden = false; hiddenAt = null;`，走 `shouldProbe(now)`。
  - 否则若 `hiddenAt !== null`：计算 `hiddenFor = now - hiddenAt`，清零 `hiddenAt = null`，当 `hiddenFor >= options.hiddenThresholdMs` 时走 `shouldProbe(now)`；否则返回 `false`。
  - 否则（未曾 hidden）返回 `false`。
- `onPageHide()`：置 `pageHidden = true`，并重置 `lastProbeAt = -Infinity`，保证快速 suspend → resume 永不被去抖吞掉。
- `onPageShow(persisted, now)`：
  - 若 `persisted === true`：清零 `pageHidden = false; hiddenAt = null;`，走 `shouldProbe(now)`。
  - 若 `persisted === false`：
    - 若 `pageHidden` 为真：清零 `pageHidden = false; hiddenAt = null;`，走 `shouldProbe(now)`（覆盖 iOS Safari 非 persisted `pagehide` → `pageshow`）。
    - 若 `hiddenAt !== null`：计算 `hiddenFor = now - hiddenAt`，先无条件清零 `hiddenAt = null`，当 `hiddenFor >= options.hiddenThresholdMs` 时走 `shouldProbe(now)`，否则返回 `false`（与 `onVisibilityChange("visible")` 保持一致，避免残留过期 `hiddenAt`）。
    - 否则（页面首次加载的 `pageshow { persisted: false }`）：返回 `false`。
- `onPageShowPersisted(now)`：委托 `onPageShow(true, now)`（兼容现有单测与调用方）。
- `onOnline(now)`：若 `pageHidden` 为真直接返回 `false`（不更新 `lastProbeAt`，避免 `pagehide` 期间的 `online` 污染去抖窗口导致后续 `pageshow` 被吞）；否则走 `shouldProbe(now)`。

在 `packages/app/package.json` `exports` 增加 `"./resume-probe-scheduler": "./src/lib/resume-probe-scheduler.ts"`。

### 3.2 `BrowserLifecycleCoordinator`（`packages/browser/src/client/lifecycle-coordinator.ts`）

#### 接口

```ts
export interface BrowserLifecycleSession {
  readonly lease: BrowserInstanceLease;
  readonly onTakenOver: () => Promise<void>;
}

export interface BrowserLifecycleCoordinatorOptions {
  readonly acquireLock: (options?: AcquireInstanceOptions) => Promise<AcquireInstanceResult>;
  readonly suspendRuntime: () => void;
  readonly resumeRuntime: () => void;
  readonly probeRuntime: () => void;
  readonly gracefulStopRuntime?: () => Promise<void>;
  readonly checkSwUpdate?: () => void;
  readonly onError?: (err: unknown) => void;
  readonly debounceMs?: number;
  readonly now?: () => number;
  readonly windowTarget?: LifecycleWindowTarget | null;
  readonly documentTarget?: LifecycleDocumentTarget | null;
}

export interface BrowserLifecycleCoordinator {
  bindSession(session: BrowserLifecycleSession): () => void;
  onForegroundResume(listener: () => void): () => void;
  prepareForOAuthNavigate(): Promise<void>;
  isSuspended(): boolean;
  dispose(): void;
}
```

#### 状态与不变量
- 内部持有一个 `createResumeProbeScheduler({ hiddenThresholdMs: 0, debounceMs: options.debounceMs ?? 1_500 })`。构造时若 `documentTarget?.visibilityState === "hidden"`，立即调用一次 `scheduler.onVisibilityChange("hidden", now())`，保证后台新建的标签页在首次切到前台时也能触发探活与 `cloud-auth` 同步。
- `isSuspendedByPagehide: boolean`：
  - `pagehide` 置 `true`；
  - `pageshow` 或 `visibilitychange("visible")` 置 `false`（无论是否有绑定会话，避免状态滞后）；
  - `isSuspended()` 返回 `isSuspendedByPagehide`。
- `activeSession: SessionState | null`：
  - 持有当前 `lease`、`onTakenOver`、`takeoverPromise: Promise<void> | null`、`unsubTakeover`、`reacquirePromise: Promise<void> | null` 与 `detached: boolean`。
- `foregroundResumeListeners: Set<() => void>`：供 `cloud-auth` 订阅。

#### 确定性事件编排

1. **`pagehide`（唯一入口）**：
   1. 若 `disposed` 直接返回。
   2. `scheduler.onPageHide()`。
   3. `isSuspendedByPagehide = true`。
   4. `options.suspendRuntime()`（在 `main.tsx` 中同步执行 `swPreviewBridge.deactivate()` → `suspendDefaultRuntimeWorker()`）。
   5. 若存在未 detached 的 `activeSession` 且未处于 takeover：`activeSession.lease.release()`（必须在 Worker 与预览桥停用后释放 Web Lock）。

2. **前台恢复事件分发**：
   - `visibilitychange`：
     - `hidden` → `scheduler.onVisibilityChange("hidden", now())`；
     - `visible` → `isSuspendedByPagehide = false`；若 `scheduler.onVisibilityChange("visible", now())` 为 `true`，执行 `void handleForegroundResume()`。
   - `pageshow`：
     - `isSuspendedByPagehide = false`；若 `scheduler.onPageShow(Boolean(event.persisted), now())` 为 `true`，执行 `void handleForegroundResume()`。
   - `online`：
     - 若 `isSuspendedByPagehide || documentTarget?.visibilityState === "hidden"` 直接忽略；
     - 否则若 `scheduler.onOnline(now())` 为 `true`，执行 `void handleForegroundResume()`。

3. **`handleForegroundResume()`（确定顺序）**：
   1. 若 `disposed`、`isSuspendedByPagehide`、无 `activeSession`、`activeSession.detached` 或 `activeSession.takeoverPromise` 非空：直接返回。
   2. 捕获当前 `session = activeSession`。
   3. 若 `session.lease.isActive()`：
      - 同步执行 `options.resumeRuntime()` → `options.probeRuntime()` → `notifyForegroundResume()` → `options.checkSwUpdate?.()`。
   4. 若 `!session.lease.isActive()`（例如 `pagehide` 释放了锁）：
      - 若 `session.reacquirePromise` 非空，直接复用返回（避免并发恢复调用者重复触发阶段 B/C）。
      - 否则创建单一 `session.reacquirePromise`（在 `finally` 中 `if (session.reacquirePromise === p) session.reacquirePromise = null`）：
        - 调用 `options.acquireLock({ onTakenOver: session.triggerTakenOver })`；
        - 若获取成功 (`status === "acquired"`)：
          - 若期间触发了 `session.takeoverPromise`：`try { await session.takeoverPromise; } finally { result.lease.release(); }` 并结束（保序：等 `shutdownDefaultRuntimeWorker()` 完成再释放新锁）；
          - 若期间 `disposed || session.detached || isSuspendedByPagehide`：`result.lease.release()` 并结束（防止 `pagehide` 期间泄漏孤儿锁）；
          - 先退订旧 `session.unsubTakeover()`，更新 `session.lease = result.lease`，绑定 `const unsub = result.lease.onTakenOver(session.triggerTakenOver)`（若注册期间同步触发 takeover 或已 detached，立即 `unsub()`）；
          - 若 `!result.lease.isActive()`：`try { await session.triggerTakenOver(); } finally { result.lease.release(); }` 并结束；
          - 按序执行 `options.resumeRuntime()` → `options.probeRuntime()`；
          - 二次确认 `!disposed && session === activeSession && !session.detached && !session.takeoverPromise && !isSuspendedByPagehide`，随后依次执行 `notifyForegroundResume()` 与 `options.checkSwUpdate?.()`。
        - 若获取被阻塞 (`status === "blocked"`)：
          - 若 `!disposed && !session.detached && !isSuspendedByPagehide`：`await session.triggerTakenOver()`。
        - 若抛出异常：
          - `options.onError?.(err)`；
          - 若 `!disposed && !session.detached && !isSuspendedByPagehide`：`await session.triggerTakenOver()`。

4. **`prepareForOAuthNavigate()`**：
   - 调用 `options.gracefulStopRuntime?.()`（在 `main.tsx` 中先 `swPreviewBridge.deactivate()` 再 `gracefulStopDefaultRuntimeWorker()`）。

5. **`bindSession(session)` 与 Takeover 处理**：
   - 若 `disposed`：立即 `session.lease.release()` 并返回 `() => {}`。
   - 先解绑任何旧 session（设 `detached = true`、`unsubTakeover()`）。
   - 创建 `sessionState`（预置 `unsubTakeover = () => {}`），并先写入 `activeSession = sessionState`。
   - `triggerTakenOver` 幂等且防陈旧会话误触发：若 `disposed || sessionState.detached` 直接返回 `Promise.resolve()`；首次调用时置 `sessionState.takeoverPromise = Promise.resolve().then(() => session.onTakenOver())` 或同步调用 `session.onTakenOver()` 并立即捕获并记录异常，取消 `unsubTakeover()`，同时保留 `activeSession = sessionState`（直到下一次 `bindSession` 或 `dispose`），以确保并发 `reacquirePromise` 可等待 `takeoverPromise`。
   - 绑定 `const unsub = session.lease.onTakenOver(triggerTakenOver)`；若同步触发了 `takeoverPromise` 或 `detached` 则立即调用 `unsub()`，否则赋值 `sessionState.unsubTakeover = unsub`。
   - 若 `!session.lease.isActive()` 且尚未 `takeoverPromise`，立即触发 `triggerTakenOver()`（附 `.catch(onError)`）。
   - 若 `!sessionState.takeoverPromise && isSuspendedByPagehide`（`bootBrowserApp` / `handleTakeover` / `handleRetry` 等待锁期间发生了 `pagehide`）：立即调用 `options.suspendRuntime()` 与 `session.lease.release()`，同时保留 `activeSession = sessionState`（持失活 lease），让后续 `pageshow`/`visibilitychange("visible")` 走标准重获锁恢复。
   - 返回 `unbind()`：若 `activeSession === sessionState`，置 `detached = true`、`unsubTakeover()`、`activeSession = null`。

### 3.3 清理旧监听点

1. **`packages/browser/src/client/instance-lock.ts`**：
   - 移除 `AcquireInstanceOptions.onBeforePagehideRelease` 字段。
   - 移除 `onPagehide` 闭包及 `globalThis.addEventListener/removeEventListener("pagehide", onPagehide)`。
   - 保持 `acquireBrowserInstanceLock` 与 `requestBrowserInstanceTakeover` 为纯 Web Locks + BroadcastChannel 原语。
2. **`packages/browser/src/client/runtime-transport.ts`**：
   - 移除 `pagehideRegistered`、`handlePagehide`、`registerPagehide()`、`unregisterPagehide()` 及其在 `acquire()` / `suspend()` / `shutdown()` 中的调用。
   - `RuntimeWorker` 的挂起与恢复完全由外部显式调用 `suspend()` / `resume()` / `probe()` 驱动。
3. **`packages/browser/src/auth/cloud-auth.ts`**：
   - 移除 `document.addEventListener("visibilitychange", ...)`、`window.addEventListener("pagehide", ...)`、`window.addEventListener("pageshow", ...)` 与局部 `hasBeenHidden` 状态。
   - 在 `BrowserAuthOptions` 新增 `onForegroundResume?: (listener: () => void) => () => void`（与既有 `onRuntimeReopen` 模式一致），订阅后回调内部 `handleForegroundResume()`，在 `dispose()` 中退订。
4. **删除 `packages/browser/src/client/browser-resume-probe.ts` 及 `browser-resume-probe.browser.test.ts`**。
5. **`packages/browser/src/host-bridge-browser.tsx`**：
   - 新增可选 `CreateBrowserHostBridgeOptions`（`onForegroundResume`、`onBeforeOAuthNavigate`），透传给 `createBrowserAuthApi`。
6. **`packages/browser/src/main.tsx`**：
   - 模块级创建唯一 `lifecycle = createBrowserLifecycleCoordinator(...)`。
   - `mountApp(lease)` 先调用 `lifecycle.bindSession({ lease, onTakenOver: handleTakenOver })`，若同步触发 `takeoverPromise` 立即退出不挂载 `createAppRoot`；仅当 `!lifecycle.isSuspended()` 时调用 `resumeRuntimeAndBridge()`，并把 `lifecycle.onForegroundResume` 与 `lifecycle.prepareForOAuthNavigate` 注入 `createBrowserHostBridge`。
   - `handleTakenOver()` 中**不**调用 `unbindSession()`，保留 `activeSession`（含 `takeoverPromise`）直到下一次 `bindSession` 或 `dispose`，确保并发 `reacquirePromise` 能等待 `takeoverPromise`。
   - `bootBrowserApp` 与 `renderGate` 中 `acquireBrowserInstanceLock()` / `requestBrowserInstanceTakeover()` 不再传 `onBeforePagehideRelease`。

## 4. 风险与边界场景检查

1. **`pagehide` 期间无重复 `suspend()`**：`instance-lock` 与 `RuntimeWorker` 不再监听 `pagehide`，单次 `pagehide` 严格执行一次 `swPreviewBridge.deactivate() → suspendDefaultRuntimeWorker() → lease.release()`。
2. **`pagehide` 发生于 `bootBrowserApp` / `handleTakeover` / `handleRetry` / `reacquirePromise` 期间**：`isSuspendedByPagehide` 变为 `true`，`bindSession` 与 `reacquirePromise` 均立即释放新锁并保持挂起态，杜绝孤儿锁泄漏与挂起中误唤醒 Worker；若随后发生 `pageshow`，`isSuspendedByPagehide` 复位并走标准重获锁恢复。
3. **`pagehide` 期间收到 `online`**：`scheduler.onOnline()` 与协调器 `online` 回调均在 `pageHidden`/`isSuspendedByPagehide` 下短路且不更新 `lastProbeAt`，防止污染去抖窗口吞掉后续 `pageshow`。
4. **Takeover 并发于 `reacquirePromise`**：沿用既有不变量，`reacquirePromise` 必须 `await session.takeoverPromise` 后在 `finally` 中释放新获取的锁，确保旧 Worker shutdown 完成前不会让渡锁。
5. **`cloud-auth` 同步时机更可靠**：此前 `cloud-auth` 独立监听 `visibilitychange`/`pageshow` 可能在 Worker 仍处于 `suspended` 时尝试 `settings.syncCloudAuth`；收口后在阶段 A 恢复并探活 Worker 后再触发 `cloud-auth` 前台同步，且顺带获得 `online` 网络恢复重试（受 30s 冷却与静默刷新保护，属有意改进）。
6. **`browser` 端零散 DOM 监听清零**：改造后在 `packages/browser/src`（不含 `__tests__`）搜索 `addEventListener("pagehide"|"pageshow"|"visibilitychange"|"online")` 仅命中 `lifecycle-coordinator.ts` 一处。

## 5. 测试与文档同步计划

### 自动化测试
- `packages/app/src/lib/resume-probe-scheduler.test.ts`：补充 `hiddenThresholdMs: 0`、`onPageHide()` 重置去抖、`onPageShow(false, ...)` 区分首次加载与 `pagehide`/hidden 后恢复、`onPageHide()` 后 `onVisibilityChange("visible", ...)` 的用例。
- `packages/browser/src/__tests__/lifecycle-coordinator.browser.test.ts`（替代旧 `browser-resume-probe.browser.test.ts`）：
  - `pagehide` 确定性顺序（`suspendRuntime` → `lease.release()`，且单次 `pagehide` 仅调用一次 `suspendRuntime`）；
  - 首次非 persisted `pageshow` 忽略、`hidden -> visible` 立即恢复、1.5s 去抖、以及 `pagehide` 重置去抖；
  - `online` 在 hidden 时忽略、visible 时触发；
  - 锁活跃直接 `resumeRuntime` → `probeRuntime` → `onForegroundResume` → `checkSwUpdate` 顺序断言；
  - `pagehide` 释锁后前台恢复重获锁并按序触发 `resumeRuntime` → `probeRuntime` → `onForegroundResume` → `checkSwUpdate`；
  - `reacquire` 并发 `takeoverPromise` 时等 takeover 完成再释放新锁；
  - `reacquire` 期间发生 `pagehide` 立即释放新锁且不恢复 Worker；`pagehide` 后再次 `pageshow` 正常接管；
  - `reacquire` 返回 `blocked` 或抛错时触发 `onTakenOver` 且不触发 `onForegroundResume`；
  - `prepareForOAuthNavigate()` 委托 `gracefulStopRuntime`；
  - `dispose()` 移除全部 4 个 DOM 监听器。
- 更新 `packages/browser/src/__tests__/instance-lock.browser.test.ts`（移除 `pagehide` 自动释放断言，验证纯锁行为不受 `pagehide` 影响）。
- 更新 `packages/browser/src/__tests__/runtime-transport.browser.test.ts`（将 4 处依赖隐式 `pagehide` 监听的用例改为显式调 `runtime.suspend()`，并加断言确认 `pagehide` 不再隐式终止独立 `RuntimeWorker`）。
- 更新 `packages/browser/src/__tests__/cloud-auth.node.test.ts`（将 2 处依赖直接 `document`/`window` 监听的用例改为注入 `onForegroundResume` 验证回调触发与 `dispose` 退订）。
- 跑全量 `npm run verify`、`npm run check:bundle -- --strict` 与 `e2e/browser-runtime.spec.ts`。

### 文档同步
- `docs/official/architecture/chat.md`：更新 browser 前台恢复入口指向 `client/lifecycle-coordinator.ts` 及共享 `resume-probe-scheduler.ts`。
- `docs/official/architecture/desktop.md`：更新 Browser 生命周期协调描述（单一 `BrowserLifecycleCoordinator`）。
- `docs/official/project-structure.md`：更新 `packages/browser/src/client/` 目录摘要。
- `docs/dev/backlog.md`：移除已完成的 PR 3 条目。
