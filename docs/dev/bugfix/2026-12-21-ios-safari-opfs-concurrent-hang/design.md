# Design: 修复 iOS Safari 聊天时打开默认侧边面板导致 OPFS / Worker 读写全挂

- 日期：2026-12-21
- 状态：implemented（已完成实现、回归测试、全量 verify / E2E 与独立代码评审修订）
- 分支：`fix/ios-safari-opfs-concurrent-hang-6a3f`（基于 `origin/dev` `604d1966`）
- 复现环境：iOS Safari、Browser 版（`https://spherse.app/`）

---

## 1. 背景与根因分析

### 1.1 复现现象
用户反馈：iOS Safari 聊天时打开默认侧边面板并展开文件夹，可能出现：
1. 展开文件夹一直显示「加载中」（`content.list` pending 不返回）；
2. 当前 chat 停在「思考中」（事件流中断、疑似 event log 写不进去）；
3. 切换到其它 chat 页顶部一直显示「连接已断开，正在重连…」；
4. 切换到其它 HTML 或文件一直显示「加载中」；
5. 整个 OPFS 读写不可用，必须手动刷新页面才能恢复。

### 1.2 决定性证据与双层根因

切换到其它 chat 页时，`session-link-rpc.ts:53-56` 将状态置为 `connecting`（展示「连接已断开，正在重连…」）并发送 `{ type: "sub", scope: "chat:..." }`。Worker 侧 `RpcConnectionHandler.handleChatSub`（`packages/rpc/src/host/connection.ts:169-214`）是 **100% 同步**回复 `{ type: "snapshot", id, events: [] }` 的，不 `await` 任何 OPFS I/O。该订阅一直收不到 `snapshot`，同时 `content.list` / `content.read` 均停留在 pending（未快速 reject），证明：**主线程 `RuntimeWorker` 仍认为 `endpointReady === true`，但 DedicatedWorker 本身已停止处理任何 `onmessage`（要么静默死亡，要么线程被同步 OPFS IPC 冻死）**。

端到端核查确认由两层缺陷叠加构成：

1. **诱因层（iOS Safari OPFS 并发争用与写放大）**
   - iOS Safari（WebKit）不支持 `FileSystemFileHandle.createWritable()`，`OpfsFsPort`（`packages/core/src/store/opfs-fs-port.ts`）的所有写操作（`writeFile`、`writeBinaryFile`、`writeFileIfMissing`、`appendFile`）均走独占 `createSyncAccessHandle()`（同步 IPC 至 WebKit Storage 进程）。
   - `OpfsFsPort` 当前仅按单路径 `pathChains` 串行，不同文件/目录（如聊天持续 `appendFile(".../00000000.jsonl")` / `writeFile(".../meta.json")` 与展开目录 `stat` / `readdir` `dir.values()`）会在同一 Worker 内并发撞车，且零瞬态锁重试（`NoModificationAllowedError` / `NotReadableError`）、零单操作超时、永久缓存 `this.root` 不刷新；一旦单次底层 OPFS 调用挂起叠加 `withTreeLock`，`activeTreeBarrier` 将永久堵死全项目读写。
   - `DataStore.persistLocked`（`packages/core/src/plugins/data/data-store.ts:117-120`）未像 `JsonlSessionStore` / `JsonlMemoryStore` 那样检查 `fsPort.capabilities.atomicRename`，在 OPFS（`atomicRename: false`）上仍无条件执行 `writeBinaryFile(tmp)` + `fsPort.rename(tmp, rel)`，把单次写入放大为 3 次 OPFS 操作并触发全局 `withTreeLock` 屏障。
   - `packages/browser/src/worker/opfs-json.ts`（Worker 读写 `spherse-registry.json` / `spherse-model-settings.json`）缺乏瞬态锁重试且按文件拆队列，与主线程/SW `packages/browser/src/sandbox/opfs-preview.ts` 读 `spherse-registry.json` 存在短暂锁竞争。
   - `OpfsFsPort.appendFile`（`opfs-fs-port.ts:577-582`）遇到瞬态 `NoModificationAllowedError` 零重试即转为致命 `ConflictError`，易误触发 `SessionEventLog.failPersist` 驱逐活会话。

2. **自愈盲区层（Worker 静默死亡或同步冻死后主线程永久黑洞）**
   - PR #259 在 `packages/browser/src/worker/index.ts:27-36` 新增 `onStolen` → `handleShutdown()` → `self.close()`，但 `self.close()` 不触发主线程 `worker.onerror`，且 `packages/browser/src/client/runtime-transport.ts:385-400`（第 395 行）在活连接上直接丢弃 `SHUTDOWN_ACK_SIGNAL`；一旦活 Worker 主动退出，主线程永久维持 `endpointReady === true` 并向死 Worker 投递 RPC。
   - 前台运行期间 `RuntimeWorker.probe()` 从不运行（仅在切后台回来的 `visibilitychange` / `pageshow` / `online` 触发一次），`RpcClient.call` / `subscribe` 无停滞探活；一旦 Worker 被 WebKit 静默杀掉或卡死在同步 OPFS IPC，主线程永不重置重建。
   - PR #259 将 `BOOT_TIMEOUT_MS` 缩至 `15_000ms`，而 `worker-lock.ts` 僵尸锁恢复需先等 `5_000ms` 再 `steal: true`，仅留 `10_000ms` 给移动 Safari 冷启动 `registry.load()` 预热多项目。

---

## 2. 已确认决策

1. **采用方案 2B（保持单一 `packages/browser/src/sandbox/opfs-preview.ts` 通路，不额外引入第二套 Worker 二进制预览通道）**：`host-sandbox.ts` 与 `sw/index.ts` 继续共用 `opfs-preview.ts` 与 `retryOnOpfsLock`，避免与 SW 双通路维护负担。
2. **层 1（`packages/core`）**：`OpfsFsPort` 单实例全操作 FIFO 串行 + 瞬态锁退避重试 + 单操作超时防毒化与按需根句柄刷新；`DataStore` 尊重 `fsPort.capabilities.atomicRename`。
3. **层 3（`packages/browser`）**：Worker 自停主线程即时感知 + 前台在途请求停滞自动探活与自动重建自愈 + `BOOT_TIMEOUT_MS` 调至 `20_000ms` + `opfs-json.ts` 单一 FIFO 串行与瞬态锁重试 + 明确诊断日志。

---

## 3. 详细设计

### 3.1 `OpfsFsPort` 串行化、瞬态锁重试、超时防毒化与根句柄刷新

改动文件：
- `packages/core/src/store/opfs-fs-port.ts`

设计要点：
1. **构造选项（向后兼容，不扩大 `@spherse/core` 根导出面）**：
   - 在 `opfs-fs-port.ts` 内 `export interface OpfsFsPortOptions`（满足 `.d.ts` 声明引用、不在 `packages/core/src/index.ts` 重导出以保持 `exports.test.ts` 快照不变），作为 `OpfsFsPort.open(rootDirName: string, options?: OpfsFsPortOptions)` 可选参数：
     - `readonly opTimeoutMs?: number`（默认 `15_000`；`<= 0` 或非有限值时禁用超时）；
     - `readonly lockRetryDelaysMs?: readonly number[]`（默认 `[20, 40, 80, 160, 320]`）。
2. **单一 FIFO 串行队列（替代 `pathChains` + `treeChain` + `activeTreeBarrier`）**：
   - 维护 `private opChain: Promise<void> = Promise.resolve();`。
   - 所有公共方法入口先做同步路径校验 `assertRelInside`（与既有参数错误语义一致），再通过 `enqueueOp<T>(fn: (signal: AbortSignal) => Promise<T>)` 排队串行执行。
   - **收益**：同一 `OpfsFsPort` 内任意时刻至多有一个 OPFS 操作在途，彻底消除同 Worker 内 `createSyncAccessHandle()` 与 `dir.values()` / `getFile()` / `removeEntry()` 并发争用，且结构上彻底移除 `activeTreeBarrier` 死锁面；所有 `watch` 回调仍在操作末尾同步触发，保持既有确定性事件序（且无重入公共方法风险）。
3. **单操作超时计时起点、中止守卫与防误删**：
   - **计时起点与递归续期**：在 `enqueueOp` 中**拿到 FIFO 槽位（`await prev` 之后）即将执行 `fn(controller.signal, touch)` 时才启动 `setTimeout(..., opTimeoutMs)`**，防止突发并发排队时队尾合法操作被前序操作拖死；`copyTreeInternal` / `rename` 在每个文件/目录条目处理前后调用 `touch()` 续期看门狗，防止健康大目录复制/移动被固定 15s 误杀，同时单次挂起仍受 15s 上限约束。
   - **防毒化与防 unhandledRejection**：
     - 每次操作创建独立 `AbortController`；
     - 为底层 `work = fn(controller.signal)` 预先挂 `work.catch(() => {})` 避免超时后迟到拒绝引发 unhandledRejection；
     - 超时时调 `controller.abort()`、置 `this.root = null` 并以 `name = "TimeoutError"` 的 `Error` reject；
     - `finally` 清除 timer 并释放队列 `release()`，保证单次超时绝不毒化后续排队操作。
   - **全路径中止守卫（绝不迟到写盘、绝不误删后继文件、绝不泄漏句柄）**：
     - 将 `signal: AbortSignal` 透传至所有内部方法；
     - 在每个写/删/提交边界前检查 `assertNotAborted(signal)`：
       - `fileForWrite` / `ensureDir` 之后；
       - `createSyncAccessHandle()` 返回后：若 `signal.aborted`，立刻 `access.close()` 并抛超时错；
       - `createWritable()` 返回后及 `writable.write(...)` 返回后、`writable.close()` 之前：若 `signal.aborted`，立刻 `await writable.abort().catch(() => {})` 并抛超时错；
       - `dir.removeEntry(...)` 之前；
       - `copyTreeInternal` 每次递归/循环与 `rename` 执行 `rmInternal(fromSegments)` 之前（防止大目录半拷贝超时后还删源目录）；
       - `emitCreatedDirs` / `emitWatch` 之前；
     - **孤儿文件清理守卫**：`writeBinaryInternal` 与 `writeFileIfMissing` 的错误分支中，所有 `this.rmInternal(...)` 孤儿清理均以 `if (!signal.aborted)` 保护——防止超时释放队列后，迟到错误把后续操作刚写入的同名文件误删（非超时写错仍正常清理孤儿文件以保持既有契约）。
4. **参数化根句柄刷新 `getRoot(create: boolean, signal?: AbortSignal)`**：
   - 保留 `private root: FileSystemDirectoryHandle | null`。
   - `destroy()` 执行结束后将 `this.root = null`。
   - `getRoot(create, signal)`：
     - 若 `this.root !== null` 直接返回；
     - 否则经 `navigator.storage.getDirectory()` 逐段 `getDirectoryHandle(part, { create })`：
       - 只读/遍历/stat/unlink/rm 路径传 `create = false`（目录已删除时遇 `NotFoundError` 按原语义返回 `null` / 抛 `NotFoundError` / no-op，**绝不复活已销毁目录**）；
       - 写/mkdirp/copyTree 目标路径传 `create = true`；
     - 回填缓存前检查 `if (!signal?.aborted) this.root = dir;`（防止超时迟到的旧 `getRoot` 覆盖新根句柄）。
   - 遇到 `InvalidStateError` / `UnknownError` 或超时时置 `this.root = null`，供下次操作自动刷新。
5. **全分支瞬态 OPFS 锁重试**：
   - 内置 `retryTransientOpfs(fn, delays, shouldRetry, signal)`（睡眠监听 `signal` 立即中止，绝不拖延超时）：
     - 读/遍历/stat 路径（`readFile`、`readBinaryFile`、`statSegments`、`readdirSegments`、`copyFileInternal` 源读、`appendFile` 的 `createWritable` 降级分支 `handle.getFile()`）：对 `NoModificationAllowedError` / `NotReadableError` 重试；
     - 写句柄获取路径（`writeTextInternal`、`writeBinaryInternal`、`writeFileIfMissing` 含非空与空内容两分支、`appendFile` 同步与 `createWritable` 两分支）：对 `NoModificationAllowedError` 重试；仅在**获取句柄阶段**重试，绝不在已写入字节后重试；
     - 删除路径（`unlink`、`rmInternal` 的 `dir.removeEntry`）：对 `NoModificationAllowedError` 重试（`NotFoundError` 保持幂等返回）；
     - `appendFile(..., { expectedSize })` 与 `writeFileIfMissing` 在重试耗尽后保持既有契约：前者将 `NoModificationAllowedError` 映射为 `ConflictError`，后者返回 `false`。
   - 备注：`packages/browser/src/project-export.ts` 既有的 `wrapFsPortWithLockRetry` 可传 `{ lockRetryDelaysMs: [] }` 给 `OpfsFsPort.open` 以避免内外 5×5 重试放大（同时保持导出重试语义完全一致）。

### 3.2 `DataStore` 尊重 `fsPort.capabilities.atomicRename`

改动文件：
- `packages/core/src/plugins/data/data-store.ts`

设计要点：
- `persistLocked`（`data-store.ts:116-120`）改为与 `JsonlSessionStore.writeTextAtomic` / `JsonlMemoryStore.writeEntriesAtomic` 一致：
  ```ts
  await fsPort.mkdirp(dirname(rel));
  if (fsPort.capabilities.atomicRename) {
    const tmp = tmpRelFor(rel);
    await fsPort.writeBinaryFile(tmp, bytes);
    await fsPort.rename(tmp, rel);
  } else {
    await fsPort.writeBinaryFile(rel, bytes);
  }
  ```
- Desktop / Node（`atomicRename: true`）行为零变化；Browser OPFS（`atomicRename: false`）省去 `.spdata.tmp` 写 + 读 + 写 + 删 4 步，改为受 `FileWriteMutex` 与 `OpfsFsPort` FIFO 队列保护的单次 `writeBinaryFile`。

### 3.3 `opfs-json.ts` 单一 FIFO 串行与瞬态锁重试

改动文件：
- `packages/browser/src/worker/opfs-json.ts`

设计要点：
- 将 per-file `fileQueues` 简化为单一 FIFO 串行链 `opChain`（`flushOpfsJsonWrites` 直接等待该链收敛），避免 `spherse-registry.json` 与 `spherse-model-settings.json` 在同 Worker 内并发触发 `createSyncAccessHandle()`；
- `readOpfsJson` 的 `fileHandle.getFile()` + `file.text()` 接入 `retryOnOpfsLock(..., isTransientOpfsReadError)`；
- `writeOpfsJson` 的 `createWritable()` / `createSyncAccessHandle()` 句柄获取接入 `retryOnOpfsLock(..., isOpfsLockError)`。

### 3.4 Worker 自停主线程即时感知 + 前台停滞自动探活与重建

改动文件：
- `packages/browser/src/worker/index.ts`
- `packages/browser/src/client/runtime-transport.ts`

设计要点：
1. **Worker 自停显式通知主线程（复用 `failBoot` 守卫，不自动 `acquire()` 防抢锁风暴）**：
   - 新增控制信号 `CLOSED_SIGNAL = "spherse-worker-closed"`：
     - `worker/index.ts` 的 `onStolen` 开头检查 `if (shuttingDown) return;`，立即置 `shuttingDown = true`、`shutdownAbortController.abort()`、`releaseWorkerLock()`、向 `workerPort.postMessage({ type: CLOSED_SIGNAL, reason: "lock-stolen" })`，随后直接 `self.close()`（不再在失锁后执行 `handleShutdown()` 写盘 OPFS）；
   - `runtime-transport.ts` 在活连接第一 `message` 监听中捕获 `CLOSED_SIGNAL` 与非预期 `SHUTDOWN_ACK_SIGNAL`，统一走 `failBoot(...)`（已内置 `if (this.shutDown || this.endpoint !== endpoint) return;`、`console.warn` 日志、未 `settled` 拒启动、已 `settled` 调 `resetEndpoint(endpoint, true)`，与 `shutdown()` / `gracefulStop()` 并发绝不双发 `onClosed`）。
   - **设计意图说明**：收到 `CLOSED_SIGNAL`（被抢锁自停）仅 `resetEndpoint(endpoint, true)` 而**不自动 `acquire()` 重建**，避免两页签互相 `steal` 造成无限抢锁风暴；后续由用户交互/单实例门禁/重连按需拉起。
   - 第二帧分发监听将 `CLOSED_SIGNAL` 加入控制信号过滤列表，不进入 `parseRpcServerFrame`。
2. **前台在途请求停滞自动探活（Stall Probe）**：
   - `RuntimeWorkerOptions` 新增可选 `readonly stallProbeDelayMs?: number`（默认 `4_000`ms；`<= 0` 或非有限值时禁用）。
   - `RuntimeWorker` 维护：
     - `private readonly pendingRequests = new Map<number, number>();`（按请求 ID 引用计数，兼容多 `RpcClient` 共享同一 `RuntimeWorker` 实例而不发生 ID 冲突）；
     - `private stallTimer: ReturnType<typeof setTimeout> | null = null;`
   - **严格时序与边界规则**：
     - `send(message)` 在 `this.endpoint.postMessage(message)` **成功返回之后**再更新状态：
       - 若 `message.type === "close"`：清空 `pendingRequests` 并 `clearStallTimer()`（防止关连接后残留 ID 导致每 4s 空转 ping/pong）；
       - 若 `message.type === "call" || message.type === "sub" || message.type === "unsub"`：将 `message.id` 引用计数 +1；若当前无 `stallTimer` 且 `activeProbeId === null`，调用 `scheduleStallTimer()`；
     - `scheduleStallTimer()` 开头总是先 `clearStallTimer()`，仅在 `stallProbeDelayMs > 0 && pendingRequests.size > 0 && activeProbeId === null && endpointReady && !shutDown && !suspended` 时设 `setTimeout(..., stallProbeDelayMs)`；
     - `probe()` 在置 `this.activeProbeId = id` 后、调用 `target.postMessage({ type: PING_SIGNAL, id })` **之前**调用 `clearStallTimer()`（防止测试或环境同步回 `PONG` 时重排的 `stallTimer` 被紧接着误清）；
     - 收到匹配 `PONG_SIGNAL` 时：先 `clearProbe()`，再调 `scheduleStallTimer()`（若仍有在途长请求则继续护航下一周期）；
     - 收到合法 `RpcServerFrame` 时：**先**处理内部状态（若为 `result`/`snapshot` 将对应 `frame.id` 计数 -1 并在归零时删除；若 `activeProbeId !== null` 调 `clearProbe()`；调 `scheduleStallTimer()` 刷新/清除停滞计时），**最后**再遍历调用 `frameListeners`（避免 listener 内同步 `send()` 或 `resetEndpoint()` 与定时器操作重入冲突）；
     - `stallTimer` 到期时调 `this.probe()`；若 `probeTimeoutMs`（5s）内无 `PONG` 或合法帧，触发 `probe-timeout`：`resetEndpoint(target, true)` 强杀卡死/静默死亡 Worker 并立即 `this.acquire().ready.catch(() => {})` 重建新 Worker，就绪后发 `onReopen` 自动恢复 chat / bus / 文件树；
     - `resetEndpoint` / `gracefulStop` / `suspend` / `shutdown` / `dispose` 一律清空 `pendingRequests` 与 `stallTimer`。
3. **启动超时余量调整**：
   - `BOOT_TIMEOUT_MS` 由 `15_000` 调整至 `20_000`（5s Worker Web Lock 宽限等待 + `steal: true` 后仍留足 15s 给 iOS Safari 冷启动预热全部项目）。

---

## 4. 边界条件矩阵

| 场景 | 预期行为 |
|---|---|
| 聊天流式 `appendFile` + `meta.json` 写与侧边栏 `readdir`/`stat` 并发 | `OpfsFsPort` 单一 FIFO 串行排队，Worker 内零并发 `createSyncAccessHandle` vs `dir.values()`/`getFile()` 撞车 |
| `DataStore` 在 OPFS（`atomicRename: false`）写入 `quick-start/state.data.json` | 直接 `writeBinaryFile(rel, bytes)`，不写 `.spdata.tmp`、不调 `rename` |
| 跨线程 `opfs-preview.ts` 读与 Worker 写同文件短暂碰上 `NoModificationAllowedError` | `OpfsFsPort` / `opfs-json.ts` 短退避重试成功，不误抛致命 `ConflictError` 驱逐会话 |
| `appendFile(..., { expectedSize })` / `writeFileIfMissing` 持续被对端持锁 | 5 次退避重试耗尽后仍保持原契约：前者抛 `ConflictError`、后者返回 `false` |
| 单次底层 OPFS 调用在 WebKit 永久挂起 | `await prev` 后启动的 `opTimeoutMs` 到期 → reject `TimeoutError`、置空 `this.root`、中止迟到写/删/孤儿清理/watch 并立即关闭迟到句柄、释放队列，后续操作刷新根句柄恢复 |
| `destroy()` 后调用 `stat` / `readdir` / `readFile` | `getRoot(false)` 遇 `NotFoundError` 按原语义处理，绝不复活已删除目录 |
| Worker 触发 `onStolen` 自停并 `self.close()` | Worker 立即发 `CLOSED_SIGNAL`，主线程经 `failBoot` 即刻 `resetEndpoint(endpoint, true)`（与 `shutdown()` 并发不双发 `onClosed`），不自动重建防抢锁风暴 |
| Worker 在前台静默被 WebKit 杀掉或卡死在同步 OPFS IPC | 在途 `content.list`/`content.read`/`sub` 经 4s 停滞检测触发 `probe()`，5s 无 `PONG` 自动强杀重建并触发 `onReopen` 自愈，无需手动刷新 |
| 正常慢 LLM 请求 / 耗时工具调用（> 10s） | 每 4s 轻量 `PING` → 活 Worker 毫秒级回 `PONG` 重置停滞计时，绝不误杀 |
| 页面空闲无在途 RPC 或发送 `{ type: "close" }` | `pendingRequests` 清空，零 `stallTimer` 定时器 |

---

## 5. 测试与验证计划

1. **`packages/core` 单测与浏览器 Worker 测试**：
   - `packages/core/src/__tests__/store/opfs-sync-worker.ts` + `opfs-fs-port.worker.browser.test.ts`：
     - 验证串行化不变量（同一 `OpfsFsPort` 并发操作不同路径不重叠进入底层 OPFS）；
     - 验证瞬态 `NoModificationAllowedError` / `NotReadableError` 自动重试成功（`readFile`、`stat`、`writeFile`、`appendFile(..., { expectedSize })`、`unlink`），且持久锁冲突耗尽后仍保持 `ConflictError` / `false` 契约；
     - 验证单次 OPFS 挂起超时（低 `opTimeoutMs`）：排队等待期不提前超时、超时后队列不毒化、刷新根句柄恢复、迟到 `createSyncAccessHandle` 立即 `close()` 且不覆写/不误删后继新文件/不发 watch 事件。
   - `packages/core/src/__tests__/plugins/data/data-store-write.test.ts`：
     - 新增 `atomicRename: false` 路径单测：验证直接走 `writeBinaryFile(rel, bytes)`、不写 `.spdata.tmp`、不调用 `rename`，并发写与 `ifVersion` / `onChange` 语义不变。
2. **`packages/browser` 单测**：
   - `packages/browser/src/__tests__/runtime-transport.browser.test.ts`：
     - 更新 `BOOT_TIMEOUT_MS` 断言至 `20_000`；
     - 覆盖活 Worker 发出 `CLOSED_SIGNAL` / 非预期 `SHUTDOWN_ACK_SIGNAL`（含启动期与已就绪期、与 `shutdown()` 并发不双发 `onClosed`、不自动重建）；
     - 覆盖前台停滞探活：在途 `call`/`sub` 超过 `stallProbeDelayMs` 自动发 `PING`、同步/异步 `PONG` 均不误杀且持续护航、合法 `RpcServerFrame` 重置计时、多客户端同 `id` 引用计数不冲突、`{ type: "close" }` 与空闲无 pending 不发 `PING`；
     - 覆盖静默死 Worker / 冻结 Worker：`stallTimer` → `probe-timeout` → 自动 `onClosed` + 重建新 Worker → `READY` 触发 `onReopen`。
   - `packages/browser/src/__tests__/opfs-json.browser.test.ts`：
     - 覆盖 `readOpfsJson` / `writeOpfsJson` 遇瞬态 `NoModificationAllowedError` / `NotReadableError` 自动重试成功。
3. **全量验证链**：
   - `npm run verify`
   - `npm run test:e2e --workspace=packages/browser`

---

## 6. 文档同步计划

完成后按 `doc-sync` 检查并更新：
- `docs/official/architecture/desktop.md`（browser 壳 Worker 自停感知、前台停滞探活自愈、`BOOT_TIMEOUT_MS` 20s、`opfs-json.ts` 串行重试）
- `docs/official/architecture/core.md`（`OpfsFsPort` 串行队列、瞬态锁重试与超时保护）
- `docs/official/architecture/chat.md`（browser 壳前台在途停滞探活补充）
- `docs/official/data-conventions.md`（活网页数据 `*.data.json` 在 `atomicRename: false` 下的直接写入说明）
- `packages/core/README.md`（更新 `OpfsFsPort` 并发模型描述，替换旧 per-path/pair/tree 表述）
- `docs/dev/backlog.md`（补充真机回归核验条目，如有）

---

## 7. Design Review 处理记录

独立 Design Doc Reviewer subagent 对初稿审查产出 2 Critical / 4 Important / 5 Medium / 1 Minor，全部采纳并修订入本版：

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| C1 | critical | `OpfsFsPort` 超时迟到错误触发孤儿清理 `rmInternal` 会误删后继操作刚写入的同名文件，且 `writable.write()` 后未在 `close()` 前检 `signal.aborted` | 已修：全内部路径透传 `AbortSignal`，在每个写/删/提交边界前检 `signal.aborted`（迟到 `writable` 走 `abort()`），孤儿清理均以 `!signal.aborted` 守卫（§3.1） |
| C2 | critical | `getRoot()` 固定 `{ create: true }` 会破坏 `destroy()` 后只读不重建目录的契约，且迟到 `getRoot` 可能覆盖新根句柄 | 已修：`getRoot(create, signal)` 参数化区分读写，回填缓存前检 `!signal?.aborted`，`destroy()` 置空 `this.root`（§3.1） |
| I3 | important | `opTimeoutMs` 若在入队即计时会在突发并发排队时误杀队尾合法操作 | 已修：明确在 `await prev` 获得槽位后才启动超时定时器（§3.1） |
| I4 | important | 遗漏 `copyFileInternal`、`appendFile` writable 分支、`writeFileIfMissing` 空内容分支与 `dir.removeEntry` 重试，以及 `copyTreeInternal`/`rename` 删源前中止守卫 | 已修：全部分支纳入统一重试与中止守卫（§3.1） |
| I5 | important | 活连接处理 `CLOSED_SIGNAL` 若不校验 `!this.shutDown` 会与 `shutdown()` 并发双发 `onClosed` | 已修：统一复用 `failBoot()` 且 `worker/index.ts` `onStolen` 先判 `if (shuttingDown) return`（§3.4） |
| I6 | important | `probe()` 清 `stallTimer` 须在 `postMessage` 前避免误清同步 `PONG` 重排；`RpcServerFrame` 须先更新状态再调 `frameListeners` | 已修：严格固定调用顺序（§3.4） |
| M7 | medium | `pendingRequestIds` 在 `{ type: "close" }` / 多客户端同 ID / `postMessage` 抛错下可能泄漏或冲突 | 已修：改用 `Map<number, number>` 引用计数、发送后更新、`close` 时清空（§3.4） |
| M8 | medium | `opfs-json.ts` per-file `fileQueues` 仍有跨文件同 Worker 并发 `createSyncAccessHandle` 风险 | 已修：简化为单一 FIFO 链（§3.3） |
| M9 | medium | doc-sync 清单遗漏 `packages/core/README.md`、`docs/official/architecture/core.md`、`chat.md` | 已修：全部纳入 §6 |
| M10 | medium | 需写明 `CLOSED_SIGNAL` 不自动 `acquire()` 的防抢锁风暴设计意图 | 已修：补充于 §3.4 |
| M11 | medium | `OpfsFsPortOptions` 须模块内 `export` 满足 `.d.ts` 但不从 `index.ts` 重导出；`project-export.ts` 避免双层重试放大 | 已修：补充于 §3.1 |
| m12 | minor | 行号（`runtime-transport.ts:395`）、路径（`packages/browser/src/sandbox/opfs-preview.ts`）、快速测试配置与无注释红线 | 全部修正入文 |

---

## 8. Code Review 处理记录

独立 Implementation Code Reviewer subagent 对 `604d1966..94a9aeb4` 审查产出 0 Critical / 0 Important / 3 Medium / 3 Minor / 2 Unverified，逐条处理如下：

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| M1 | medium | `OpfsFsPort.rename`/`copyTree` 将整棵 `copyTreeInternal` 包在单一固定 15s 超时内，健康大目录复制/移动可能误超时 | 已修：`enqueueOp` 提供 `touch()` 续期回调，`copyTreeInternal` 按文件/目录步进续期并补回归测试 |
| M2 | medium | `opfs-json.browser.test.ts` 未覆盖 `createWritable = undefined` 下的 `createSyncAccessHandle` 锁重试与跨文件 FIFO 串行（`maxActive === 1`） | 已修：扩展 `opfs-json-worker.ts` 与 `opfs-json.browser.test.ts` 补齐 DedicatedWorker 内同步句柄锁重试与跨文件串行断言 |
| M3 | medium | `opfs-sync-worker.ts` 中 `serialize-cross-path-ops` 未插桩 `dir.values`/`createWritable`；超时恢复测试未分别验证入槽后再计时、根句柄重新 `getDirectory()` 与 `rename` 半途超时不删源目录 | 已修：全量插桩 `createSyncAccessHandle`/`createWritable`/`getFile`/`dir.values`，并新增 `timeout-slot-refresh-rename-and-copy-touch` 覆盖全部 4 项断言 |
| m1 | minor | `worker/index.ts` `onStolen` 在发完 `CLOSED_SIGNAL` 后继续跑 `handleShutdown()` 写 OPFS，存在失锁后写盘及与主线程 `terminate()` 竞态风险 | 已修：`onStolen` 立即置 `shuttingDown = true`、`abort()`、`releaseWorkerLock()`、发 `CLOSED_SIGNAL` 后直接 `self.close()` |
| m2 | minor | `OpfsFsPort.writeFileIfMissing` 与 `appendFile` 的 `createWritable` 分支对 `NoModificationAllowedError` 的处理未与 `createSyncAccessHandle` 分支完全对齐 | 已修：`writeFileIfMissing` 移入 `try` 并将锁错映射 `false`（不删他方文件），`appendFile` 将 `expectedSize` 锁错映射为 `ConflictError` |
| m3 | minor | `worker-rpc.browser.test.ts` 的 `.spdata.tmp` 过滤断言在 `DataStore` 改为 OPFS 直写后变成空校验 | 已修：在同用例中显式写入并删除 `docs/.app.data.json.spdata.tmp`，真实覆盖 `fs-watch` 过滤逻辑 |
| U1 | unverified | iOS Safari 真机行为（WebKit 同步 IPC 冻结、后台切换、高并发侧边栏操作）无法在桌面 Chromium 自动化模拟 | 已登记至 `docs/dev/backlog.md`「验证补全」，合并后真机回归 |
| U2 | unverified | `doc-sync` 尚未同步 `packages/core/README.md` 与 `docs/official/` 对应文档 | 已同步全部受影响文档并通过 `npm run check:docs` |
