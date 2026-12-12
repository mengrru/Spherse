# Design: Browser 端统一 DedicatedWorker + Web Locks 单实例门禁 + OPFS `createSyncAccessHandle()`

- 日期：2026-12-12
- 状态：implemented（设计评审 4C / 4I / 4M / 4m 与代码审查反馈已全部吸收修正）
- 分支：`feat/browser-dedicated-worker-opfs-sync-4e7b`（基于 `origin/dev` `967fa75f`）
- 关联：
  - [ADR-0022](../../decisions/0022-jsonl-session-memory-storage.md)（分 Chunk JSONL 会话与记忆存储）
  - [docs/official/architecture/desktop.md](../../../official/architecture/desktop.md)（browser 本地版组合根）
  - [docs/official/data-conventions.md](../../../official/data-conventions.md)
  - [docs/dev/backlog.md](../../backlog.md)（「治理 `OpfsFsPort.appendFile` 的 Chromium O(N²) 写放大」「修复 Browser Runtime Worker 生命周期与 OPFS 并发脆弱点」）

---

## 1. 背景、目标与决策

### 1.1 背景问题

1. **OPFS O(N²) 写放大**：`OpfsFsPort.appendFile`（`packages/core/src/store/opfs-fs-port.ts:306-327`）使用 `handle.createWritable({ keepExistingData: true })`，Chromium 每次追加都将整份原文件拷贝到 `.crswap` 后替换，对 1 MiB session chunk 产生数百 MB 的写放大。
2. **`SharedWorker` 平台硬约束**：Web 标准将支持原地 O(1) 追加的 `FileSystemFileHandle.prototype.createSyncAccessHandle()` 限定为 `[Exposed=DedicatedWorker]`，在 `SharedWorker`（原桌面浏览器默认运行时）中不可用；同时 `SharedWorker` 在 Android Chrome / 微信 WebView 等环境不可用（迫使维护双轨分支），且无 `MessagePort` 关闭事件导致 Tab 崩溃/BFCache 订阅泄漏。
3. **`opfs-json.ts` 并发与 Safari 缺口**：`packages/browser/src/worker/opfs-json.ts` 仅使用 `createWritable()`，无 Safari `createSyncAccessHandle()` 降级，且 `spherse-model-settings.json` 并发写未串行化。

### 1.2 核心决策

- **全端统一 `DedicatedWorker`**：移除 `packages/browser` 中的 `SharedWorker` 分支，所有浏览器环境统一使用 `DedicatedWorker` 运行 `BrowserRpcApp`，解锁 `createSyncAccessHandle()` 并消除双轨差异与崩溃端口泄漏。
- **Web Locks 单实例门禁 + `BroadcastChannel` 主动接管**：对齐桌面端单实例语义，在启动 `DedicatedWorker` 前通过 `navigator.locks`（按 `storageKeyScope()` 隔离，`/dev/browser/` 与 `/browser/` 互不互斥）抢占排他锁；带 400ms 宽限防 F5 刷新误报；多开时展示 i18n 提示页，支持「在此标签页接管」（优雅刷盘关停旧 Worker 后释放锁）与「重试」。
- **OPFS 原地追加与并发安全**：
  - `OpfsFsPort` 增加内部两级锁（per-path 串行锁 + 目录级屏障），`appendFile` 优先走 `createSyncAccessHandle()` 原地追加（异常时 `truncate(origSize)` 回滚），`writeFile`/`writeBinaryFile` 在缺 `createWritable` 时降级 `createSyncAccessHandle()`；
  - `opfs-json.ts` 补按文件名串行锁与 `createSyncAccessHandle()` 降级；
  - 主线程 `project-export.ts` 与 `opfs-preview.ts` 对 OPFS 读遇到瞬时跨线程独占锁（`NoModificationAllowedError`）加短退避重试。

---

## 2. 详细设计

### 2.1 `OpfsFsPort`（`packages/core/src/store/opfs-fs-port.ts`）

1. **同步句柄类型与探测**：
   - 本地声明最小接口 `OpfsSyncAccessHandle`（`getSize` / `truncate` / `write` / `flush` / `close`）与 `SyncCapableFileHandle`，不修改全局 tsconfig `lib`。
   - 辅助函数 `writeAllBytes(access, bytes, offset)` 循环写入直至全部字节落盘，若单次 `access.write(...) <= 0` 立即抛 `Error("OPFS sync write made no progress")` 防死循环。
2. **写入与追加策略**：
   - **`appendFile(relPath, content)`**：
     - 优先判断 `typeof syncHandle.createSyncAccessHandle === "function"`：
       - 编码 `bytes = textEncoder.encode(content)`；若 `bytes.byteLength === 0` 则无需打开 `SyncAccessHandle`（空追加直接完成）；
       - 否则打开 `access = await syncHandle.createSyncAccessHandle()`，记录 `const origSize = access.getSize()`，执行 `writeAllBytes(access, bytes, origSize)` 并 `access.flush()`；
       - 若写入中途抛错，在 `catch` 内用独立 `try { access.truncate(origSize); access.flush(); } catch {}` 尽力恢复原长（避免掩盖原错误如 `QuotaExceededError`）再重抛；
       - `finally` 必幂等 `access.close()`，立即释放独占锁（持锁时间微秒级）。
     - 否则回退既有 `createWritable({ keepExistingData: true })` 逻辑（保留 Window/测试环境与不支持 sync handle 的宿主兼容）。
   - **`writeTextInternal` / `writeBinaryInternal`**：
     - 优先 `typeof handle.createWritable === "function"`（保留 Chromium 原子 swap 写）；
     - 否则若 `typeof syncHandle.createSyncAccessHandle === "function"`（Safari 降级；注：覆盖已有文件时 `truncate(0)` + 写入非原子，接受 Safari 降级权衡）：打开 `access`，`access.truncate(0)` → `writeAllBytes(access, bytes, 0)` → `access.flush()`，正常/异常路径均在调用 `rmInternal` **之前**先幂等 `access.close()`（否则 `removeEntry` 会因句柄未关报 `NoModificationAllowedError`）；若 `writeBinaryInternal` 失败且 `!existed`，关闭句柄后再删除孤儿文件。
3. **内部两级并发锁（防同 Worker 内 `NoModificationAllowedError` 与死锁）**：
   - `private readonly pathChains = new Map<string, Promise<unknown>>()`：按规范化 `segments.join("/")` 键控，队尾统一存不 reject 的 `.then(cleanup, cleanup)` 避免异常污染后续队列或产生 unhandled rejection。
   - `private treeChain: Promise<void> = Promise.resolve()` 与 `private activeTreeBarrier: Promise<void> | null = null`（快路径 `null` 时零微任务缝隙同步占位）。
   - **锁规则（严禁公有方法互调，杜绝重入死锁）**：
     - `withPathLock(key, fn)`：`while (this.activeTreeBarrier) await this.activeTreeBarrier;` 后同步读取 `prev = pathChains.get(key)` 构造 `task = prev.then(fn, fn)` 并写入非 reject 尾节点。覆盖：`readFile`、`readBinaryFile`、`writeFile`、`writeBinaryFile`、`writeFileIfMissing`、`appendFile`、`stat`、`unlink`、`mkdirp`、`readdir`。
     - `withPathPairLock(a, b, fn)`：规范化并去重（`a === b` 退化为 `withPathLock`）；`while (this.activeTreeBarrier) await this.activeTreeBarrier;` 后在**同一同步 tick 内（零 `await`）**读取 `prevA`/`prevB`，构造单一 `task = Promise.allSettled([prevA, prevB]).then(() => fn())`，并将同一非 reject `tail` 同步写入 `pathChains.set(a, tail)` 与 `pathChains.set(b, tail)`（严格 DAG，绝不与 `withTreeLock` 交叉死锁）。覆盖：`copyFile`。
     - `withTreeLock(fn)`：进入 `treeChain` 队列，设置新的 `activeTreeBarrier` 阻挡后续新单路径操作进入，再 `await Promise.allSettled([...this.pathChains.values()])` 排空全部在途操作，执行 `fn`，`finally` 释放并清空 `activeTreeBarrier`。覆盖：`rm`、`rename`、`copyTree`、`destroy`。
   - 核查现有实现：所有公有方法均只调用私有 `*Internal` / `*Segments` 辅助函数，无公有方法互调，满足无死锁不变量。

### 2.2 `packages/browser/src/worker/opfs-json.ts`

1. 按规范化 `filename`（合并多余 `/`）维护 `fileQueues = new Map<string, Promise<unknown>>()`（尾节点不 reject），串行化 `readOpfsJson` 与 `writeOpfsJson`（消除 `spherse-model-settings.json` 并发写竞态与同文件读写锁冲突）；另导出 `flushOpfsJsonWrites(): Promise<void>` 供 `BrowserRpcApp.dispose()` 排空在途配置写入。
2. `writeOpfsJson`：
   - 优先 `typeof fileHandle.createWritable === "function"`：写 JSON 并在异常时 `await writable.abort().catch(() => {})` 防锁死；
   - 否则若 `typeof fileHandle.createSyncAccessHandle === "function"`：经 `truncate(0)` → `writeAllBytes` → `flush()` → `finally { close() }` 落盘（补齐 Safari 兼容；覆盖旧文件时非原子，接受 Safari 降级权衡）。

### 2.3 `packages/browser/src/project-export.ts` 与 `opfs-preview.ts`

- 主线程或 ServiceWorker 读 OPFS 时，若 Worker 正瞬时持有某文件 `SyncAccessHandle` 或并发修改文件，读取可能短暂抛出 `NoModificationAllowedError` 或 `NotReadableError`。
- 抽出共享小 helper（`packages/browser/src/opfs-lock-retry.ts`）：`isOpfsLockError` 识别 `NoModificationAllowedError`、`isTransientOpfsReadError` 识别 `NoModificationAllowedError` / `NotReadableError`（兼容跨 realm / mock 错误），最多 5 次短退避重试（20ms → 40ms → 80ms → 160ms → 320ms），非瞬态错立即透传：
  - `project-export.ts`：包装传给 `exportProjectZip` 的 `OpfsFsPort` 只读方法（`readFile` / `readBinaryFile` / `stat` / `readdir`）；
  - `sandbox/opfs-preview.ts`：`openProjectFileHandle` 返回 `FileSystemFileHandle`，在重试闭包内统一执行 `handle.getFile()`、ETag/Range 计算与 `file.text()` / `file.arrayBuffer()`，确保每次重试拿到最新 `File` 快照（避免 Safari 降级同步写期间预览误报 404 或旧快照 `NotReadableError`）。

### 2.4 Browser Worker 统一 `DedicatedWorker` 与优雅关停

1. **`packages/browser/src/worker/registry.ts` 与 `rpc-app.ts`**：
   - `BrowserProjectRegistry` 新增 `async closeAll(): Promise<void>`（幂等）：置 `closing = true` 拒绝新 open，排空 `pendingOpens` / `removing` / `persistChain`，对 `this.records` 全部项目调用 `closeProject(record.handle, this.chatHub, this.rpcLogger)`（经 Cordis `fiber.dispose()` 触发 `JsonlSessionStore.close()` 刷盘全部待刷 `meta.json` 与 `JsonlMemoryStore.close()`）并清空内存 `this.records`，**不修改磁盘 `spherse-registry.json`**。
   - `BrowserRpcApp` 保存 `private readonly host: AgentHost` 与已接入的 `handlers: Set<RpcConnectionHandler>`，新增幂等 `async dispose(): Promise<void>`：先对所有活跃 `handler` 调 `onClose()` 并忽略后续帧 → `await this.registry.closeAll()` → `await flushOpfsJsonWrites()` → `await this.host.dispose()`。
2. **`packages/browser/src/worker/index.ts`**：
   - 移除 `SharedWorkerScope` 与 `"onconnect" in self` 分支，直接对 DedicatedWorker 全局 `self` 绑定消息处理。
   - 在模块顶层**同步注册** `self.addEventListener("message", ...)` 处理控制帧 `{ type: "spherse-worker-shutdown" }`（早于 `BrowserRpcApp.create()` 完成，防止启动中途接管丢帧）：置 `shuttingDown = true`，若已有在途或已就绪的 `appPromise` 则等待并 `await app.dispose()`（不因失败而重新拉起 `BrowserRpcApp.create()`），无论成功失败均回发 `{ type: "spherse-worker-shutdown-ack" }`。
   - `attachPort` 中对控制帧 `{ type: "spherse-worker-shutdown" }` 静默忽略，避免交给 `RpcConnectionHandler.onMessage` 记误报日志。
3. **`packages/browser/src/client/runtime-transport.ts`**：
   - `createWorkerEndpoint()` 移除 `SharedWorker` 分支，统一 `new Worker(new URL("../worker/index.ts", import.meta.url), { type: "module", name: "spherse-runtime" })`。
   - 类名由 `RpcSharedWorkerTransport` 更名为 `RpcWorkerTransport`（更新全部包内引用与测试）。
   - `RuntimeWorker` 新增终态栓 `private shutDown = false`：一旦进入 `shutdown()` 立即置 `shutDown = true`，此后任何迟到的 `acquire()`（如卸载时的 `rpcClient.unsubscribe`、Query 重试、bus 回调）均直接返回 `{ ready: Promise.reject(new Error("spherse runtime worker shut down")), send: () => {} }`，**绝不在失锁后复活新 `DedicatedWorker`**。
   - `RuntimeWorker.resetEndpoint` 同时 reject 尚未 settle 的 `readyPromise`（防止启动中途关停导致 `connect()` 永久挂起），消息分发过滤 `spherse-worker-shutdown-ack`。
   - `pagehide`（`!event.persisted`）直接终止 `DedicatedWorker`（`dispose()`），防止刷新期间旧 Worker 继续写 OPFS。
   - `RuntimeWorker` 新增 `async shutdown(timeoutMs = 3_000): Promise<void>`：置 `shutDown = true`，若存在活跃 `endpoint` 则发 `{ type: "spherse-worker-shutdown" }` 等待 ack 或 `timeoutMs` 超时后调 `this.dispose()` 终止 Worker。
   - 导出 `shutdownDefaultRuntimeWorker()` 与 `disposeDefaultRuntimeWorker()`；`host-bridge-browser.tsx` 移除未使用的 `setupBrowserRuntime()` 及连带无用导入 `isLocalRuntimeBaseUrl`、`RpcSharedWorkerTransport`。

### 2.5 Web Locks 单实例门禁与接管 UI

1. **`packages/browser/src/client/instance-lock.ts`**：
   - 锁名与 `BroadcastChannel` 名：`spherse:browser-instance${storageKeyScope()}`（`/dev/browser/` 与 `/browser/` 独立隔离）。
   - 常量：`INITIAL_LOCK_GRACE_MS = 400`、`TAKEOVER_WAIT_MS = 5_000`。
   - 接口：
     ```ts
     export interface BrowserInstanceLease {
       readonly tabId: string;
       isActive(): boolean;
       onTakenOver(handler: () => Promise<void> | void): () => void;
       release(): void;
     }

     export type AcquireInstanceResult =
       | { readonly status: "acquired"; readonly lease: BrowserInstanceLease }
       | { readonly status: "blocked" };
     ```
   - `acquireBrowserInstanceLock(options?: { timeoutMs?: number; lockName?: string; tabId?: string; onTakenOver?: () => Promise<void> | void; onBeforePagehideRelease?: () => void })`：
     - 若运行环境无 `navigator.locks?.request`，或 `navigator.locks.request` 同步/异步抛 `SecurityError` / `NotSupportedError`，直接降级返回 `acquired`（空 release、`isActive: () => true`），保证旧环境或受限上下文仍可启动。
     - 通过 `AbortController` + `setTimeout(timeoutMs)` 调用 `navigator.locks.request(lockName, { mode: "exclusive", signal }, () => holdPromise)`：
       - 若在 `timeoutMs` 内获得锁：立即 `clearTimeout`，建立 `BroadcastChannel` 监听 `{ type: "takeover-request", requesterId }`（忽略自身 `tabId` 且幂等只触发一次）；支持在 `options.onTakenOver` 直接传入接管回调消除空窗期，若请求早于 `onTakenOver` 注册到达则记 `takenOver = true`，待 `onTakenOver` 注册时立即执行并随后 `release()`；页面 `pagehide` 且 `!event.persisted` 时先执行 `onBeforePagehideRelease()`（终止 DedicatedWorker）再 `release()` 锁（BFCache `persisted: true` 场景受 WebKit 冻结限制，若冻结期间被接管由新页超时提示手动关闭或刷新恢复）。
       - 若超时 `AbortError`：返回 `{ status: "blocked" }`。
   - `requestBrowserInstanceTakeover(options?: AcquireInstanceOptions)`：
     - 生成 `requesterId`（或复用传入 `tabId`），打开 `BroadcastChannel` 发送 `{ type: "takeover-request", requesterId }`，并将同一个 `tabId: requesterId` 传给 `acquireBrowserInstanceLock({ timeoutMs: TAKEOVER_WAIT_MS, tabId: requesterId })`（避免锁已空闲时收到自身迟到广播触发自接管）；保持 channel 开启直至 settle 后 `finally { channel.close(); }`，返回 `AcquireInstanceResult`。
2. **`packages/browser/src/SingleInstanceGate.tsx`**：
   - 复用 `@spherse/app/ui/button` 与语义 CSS token（`bg-background`、`text-foreground`、`text-muted-foreground`，无硬编码色、无 `dark:`）。
   - locale 解析与 `host-bridge-browser.tsx` / `settings-store.ts` 保持同一口径：读取 `localStorage` 中 `spherse:prefs${storageKeyScope()}` 的 `locale` 并经 `normalizeLocale` 归一，缺失时回退 `DEFAULT_LOCALE`（`"zh-CN"`），确保同浏览器多开标签页与主应用展示语言严格一致。
   - 支持两种模式：
     - `mode="blocked"`（新开多开 Tab）：标题、说明、主按钮「在此标签页接管」、次按钮「重试」。接管中禁用按钮防重复点击；接管失败展示 `browser-instance.takeoverFailed`。
     - `mode="taken-over"`（被其他 Tab 接管的旧 Tab）：标题、说明、按钮「在此标签页重新打开」——点击后调用 `requestBrowserInstanceTakeover()`，**仅当返回 `acquired` 时**释放锁并 `window.location.reload()` 以全新状态重启；若仍返回 `blocked` 则不刷新、展示 `browser-instance.takeoverFailed` 错误提示。
3. **`packages/browser/src/main.tsx`**：
   - 保持 `@spherse/app/main` 的**静态导入**（确保 `packages/app/src/styles.css` 在渲染 `<SingleInstanceGate>` 前即随入口 CSS 加载）。
   - 统一封装 `mountGate(props)` 与 `mountApp(lease)`，切换前必先调用前一个 React `Root.unmount()` 再创建新 root，避免同一 `#root` 重复 `createRoot`。
   - `lease.onTakenOver` 顺序：
     1. 卸载 `appRoot` 并渲染 `<SingleInstanceGate mode="taken-over" />`；
     2. 调用 `disposeSharedRpcClients()`（`@spherse/app/lib/rpc/shared`）断开共享 RPC 客户端；
     3. 调用 `await shutdownDefaultRuntimeWorker()`（优雅刷盘并终止 `DedicatedWorker`、置终态栓禁止复活）；
     4. 回调返回后 `lease` 自动释放 Web Lock。
   - 若在挂载 `appRoot` 前 `lease.isActive()` 已为 `false`，直接停留在 `taken-over` 不启动应用。
4. **新增 i18n 键（`packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts`）**：
   - `browser-instance.blockedTitle`
   - `browser-instance.blockedBody`
   - `browser-instance.takeover`
   - `browser-instance.takingOver`
   - `browser-instance.retry`
   - `browser-instance.takeoverFailed`
   - `browser-instance.takenOverTitle`
   - `browser-instance.takenOverBody`
   - `browser-instance.reopenHere`
   - 同步在 `packages/browser/package.json` 补显式依赖 `"@spherse/i18n": "*"` 并更新 `package-lock.json`。

### 2.6 测试与 E2E 适配

1. **`packages/core/src/__tests__/store/fs-port.contract.browser.test.ts`（+ 真实 DedicatedWorker 测试）**：
   - 新增专门的 DedicatedWorker 内 `OpfsFsPort` 测试（在 Playwright Chromium 浏览器里通过 `new Worker(..., { type: "module" })` 真实运行 `OpfsFsPort`）：
     - 验证 `appendFile` 走 `createSyncAccessHandle()`（而非 `createWritable`）、多次连续追加（如 200 次）内容完整无损；
     - 验证高并发同路径 `appendFile` + `readFile` + `stat` 与并发 `rm`/`rename`/`copyFile` 无 `NoModificationAllowedError` 冲突、无死锁；
     - 验证写入中途失败回滚原长度不留撕裂脏字节，且 `!existed` 失败时先关闭句柄再清理孤儿文件。
   - 现有 Window 下 `OpfsFsPort` 契约测试保持全通过（覆盖 `createWritable` 降级路径）。
2. **`packages/browser/src/__tests__/opfs-json.browser.test.ts`**：
   - 验证并发 `writeOpfsJson` 串行化不互踩；
   - 验证在 `DedicatedWorker` 且模拟无 `createWritable`（Safari 场景）时走 `createSyncAccessHandle()` 正常读写。
3. **`packages/browser/src/__tests__/instance-lock.browser.test.ts`**：
   - 验证单实例抢锁、锁持有期间第二请求在宽限期后返回 `blocked`、`BroadcastChannel` 接管触发旧方 `onTakenOver` 并释放锁让新方成功获取、以及无 `navigator.locks` 时的降级。
4. **`packages/browser/src/__tests__/project-import-export.browser.test.ts`**：
   - 验证主线程导出遇瞬时 `NoModificationAllowedError` 时重试成功，非锁错误立即透传。
5. **`packages/browser/src/__tests__/runtime-transport.browser.test.ts`**：
   - 更新为 `RpcWorkerTransport`（始终使用 `DedicatedWorker`），更新 `pagehide` 终止 Worker 行为断言，补充 `shutdown()` 优雅握手机制、超时强制终止、及 `shutdown()` 后 `acquire()` 永不复活新 Worker 用例。
6. **`packages/browser/e2e/helpers/mini-rpc.ts` & `browser-runtime.spec.ts`**：
   - 拆分 `installMiniRpcHook(page)` 于 `page.goto("/")` 之前通过 `page.addInitScript` 包装 `window.Worker`，捕获 `name === "spherse-runtime"` 的 `DedicatedWorker` 实例并立即监听记录 `"spherse-worker-ready"` 状态（避免 `setupMiniRpc` 晚调用时错过已触发的 ready 事件）；
   - `setupMiniRpc(page)` 复用已捕获 Worker 与高起始正整数 ID（`>= 1_000_000`，符合 `@spherse/contracts` `Type.Integer({ minimum: 1 })`）；
   - `browser-runtime.spec.ts` 新增「双标签页单实例互斥 + 主动接管保留已创建项目」端到端用例。

---

## 3. 文档同步清单

- `docs/official/architecture/desktop.md`（browser 本地版组合根：SharedWorker → DedicatedWorker + Web Locks 单实例门禁 + 主动接管 + 优雅关停）
- `docs/official/data-conventions.md`（OPFS 写入方式与 `opfs-json.ts` 降级说明）
- `docs/official/project-structure.md`（新增 `client/instance-lock.ts`、`SingleInstanceGate.tsx`、`opfs-lock-retry.ts`）
- `packages/core/README.md`、`packages/app/README.md`、`packages/rpc/README.md`、`scripts/check-bundle-size.mjs`（同步 SharedWorker → DedicatedWorker 描述）
- `docs/dev/backlog.md`：
  - 删除已完成的「治理 `OpfsFsPort.appendFile` 的 Chromium O(N²) 写放大」；
  - 更新「修复 Browser Runtime Worker 生命周期与 OPFS 并发脆弱点」（①② 已随本 PR 解决，收窄为仅保留 ③ `removeAll()` 核实条目）；
  - 更新「收敛三壳重复工具」中已删除 `setupBrowserRuntime()` 的子项描述。
