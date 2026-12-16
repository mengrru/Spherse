# Design: 根治 Browser 会话事件日志重复 seq（`expected seq 8 got 7`）与受损日志自愈

- 日期：2026-12-16
- 状态：implemented（已完成设计评审、实现、独立代码审查与全部反馈修复）
- 分支：`fix/session-event-log-duplicate-seq-5c3a`（基于 `origin/dev` `f5ee7a37`）
- 复现现象：Browser 端 chat 正在流式输出时离开页面，再次回来后整个会话历史加载失败，报错 `Corrupt event log for session xxx: expected seq 8 got 7`

---

## 1. 根因分析

### 1.1 报错源头与调用链

1. `JsonlSessionStore.readAllEventsUnlocked`（`packages/core/src/store/jsonl-session-store.ts:550-568`）在按分片顺序读取事件时逐条校验 `event.seq === all.length`，遇重复/回退 `seq` 立即抛出：
   `Corrupt event log for session ${sessionId}: expected seq ${all.length} got ${event.seq}`。
2. `sessions.messagesPage`（`SessionsService.getRecentSessionHistory` → `derivedHistoryEntries` → `store.sessions.readEvents`）与 `SessionRunner.open`（`SessionEventLog.open` → `store.sessions.readEvents`）均依赖 `readEvents`，报错后会话既无法展示历史也无法恢复。
3. 既有 `parseChunkText` 仅修复末分片的末尾半行/尾空行/缺换行；`repairLog`（`packages/core/src/services/sessions/fold.ts:140-199`）位于 `SessionEventLog.open` 之后、仅修补语义层未闭合 turn，无法介入重复 `seq` 故障。
4. `readEventsAfter` 与 `maxSeqUnlocked` 不校验 `seq` 单调性，在已受损文件上会返回重复 `seq` 或不准确计数。

### 1.2 写入侧根因（架构级缺口）

单个 `JsonlSessionStore` 实例内 `enqueueSession` 串行化 + `maxSeqUnlocked` 校验 `events[0].seq === expectedFirstSeq` + 写后同步更新 `lastSeqCache` / 写失败清空缓存，单实例不可能写出重复 `seq`。磁盘出现 `0..7, 7` 源于以下三项写入侧缺陷叠加：

1. **Browser 单写者锁边界错位：Web Lock 持在主线程而非 Worker 内（W1）**
   - `spherse:browser-instance` 仅由主线程持有（`packages/browser/src/client/instance-lock.ts`），真正打开 OPFS 并维护内存缓存的 DedicatedWorker（`packages/browser/src/worker/index.ts`）未持有任何互斥锁。
   - `Worker.prototype.terminate()` 在浏览器中是异步中止（不等待旧 Worker 线程彻底退出与已派发 OPFS 操作收敛），导致 4 条路径存在新旧 Worker 重叠访问 OPFS 窗口：
     - `RuntimeWorker.probe()` 5s 超时强杀后同 tick 立即 `this.acquire()` 重建（`runtime-transport.ts:397-407`，单标签离开后切回最高频路径，且主线程锁全程未介入）；
     - `pagehide { persisted: false }` 调 `suspendDefaultRuntimeWorker()` 后在 `finally` 同步释放主线程锁（`instance-lock.ts:131-138`）；
     - `RuntimeWorker.reconnect()` 强杀旧 Worker 后同 tick `this.acquire()` 重建（`runtime-transport.ts:360-366`）；
     - Tab takeover 时 `RuntimeWorker.shutdown()` 3s 超时强杀（短于 `SessionRunner.runDispose()` 10s 排空预算）并立即释放主线程锁；以及 `navigator.locks` 不可用时的无锁 fallback。
   - **复现时序**：流式输出期间会话已写 `seq 0..6`（未闭合 turn），Worker #1 内存 `lastSeqCache = 6`、`seqCursor = 7`；离开再切回触发新旧 Worker 重叠 → 新 Worker `SessionRunner.open()` 读 `0..6` 跑 `repairLog()` 写 `seq 7 (turn/end aborted)`，旧 Worker 将 `assistant/message` 或 `turn/end` 以 `seq 7` 追加到同一分片 → 磁盘落盘双 `seq 7`。
2. **存储层缺少写入 fencing（CAS 预期偏移校验与防覆盖新建）（W2）**
   - `JsonlSessionStore.appendEvents` 命中缓存时不重读磁盘，直接调用 `fsPort.appendFile(last.relPath, payload)`。
   - `OpfsFsPort.appendFile`（`packages/core/src/store/opfs-fs-port.ts:482-504`）获取独占 `createSyncAccessHandle()` 后无条件在 `origSize = access.getSize()` 处追加，未校验 `origSize === last.bytes`；一旦发生跨 Worker（或无 Web Locks 降级、Desktop 双进程并发打开同目录）写入，过期写者会在新 EOF 上盲目追加重复 `seq`。
   - 新建分片（首分片或 1MiB 滚动）调用 `fsPort.writeFile` 而非跨 Worker 原子的 `writeFileIfMissing`，存在并发覆盖风险。
   - `chunkCache` 与 `lastSeqCache` 作为两张独立 LRU Map，存在单边淘汰导致 `lastSeq` 与 `last.bytes` 失配的潜在隐患。
3. **次生写入 Bug：`appendEvents` 后置 `meta.json` 写失败触发 `SessionEventLog` 误回滚（W3）**
   - `JsonlSessionStore.appendEvents`（`jsonl-session-store.ts:741-760`）在事件分片已落盘并更新 `lastSeq` 后，若同步 `persistMetaUnlocked` 抛错，`SessionEventLog.appendBatchAndFlush` 会误回滚 `seqCursor` 且不置 `persistError`，导致活会话后续写入永久卡死在 `Event seq must continue at N+1`（Browser 与 Desktop 均受影响）。

---

## 2. 详细设计

### 2.1 Browser Worker 级独占 Web Lock 屏障（修复 W1）

新增/改动文件：
- 新增 `packages/browser/src/worker/worker-lock.ts`
- 修改 `packages/browser/src/worker/index.ts`

设计要点：
1. 锁名：`defaultWorkerRuntimeLockName()` 返回 `` `spherse:worker-runtime${storageKeyScope()}` ``，与主线程 `spherse:browser-instance${storageKeyScope()}` 严格隔离，绝不与主线程锁构成死锁。
2. `acquireWorkerRuntimeLock(options?: { lockName?: string; signal?: AbortSignal }): Promise<WorkerRuntimeLock>`：
   - 入口先检查 `if (options?.signal?.aborted)`：无论 `navigator.locks` 是否可用，立即 reject `AbortError`（避免降级路径在已中止时仍返回有效句柄）。
   - 若 `typeof navigator === "undefined" || typeof navigator.locks?.request !== "function"` 或抛 `SecurityError` / `NotSupportedError`，优雅降级返回空操作 `{ release: () => {} }`（由 §2.2 存储层 CAS fencing 兜底）。
   - 否则调用 `navigator.locks.request(lockName, { mode: "exclusive", ...(signal ? { signal } : {}) }, ...)`：
     - 拿锁回调内先检查 `if (settled || options?.signal?.aborted) { releaseLock(); return; }`，防止 abort 与授权竞态造成锁泄漏；
     - 为 `requestPromise` 挂载 `.catch(...)` 转发错误或处理不支持锁的降级，杜绝 unhandled rejection；
     - 返回幂等 `release()` 句柄。
3. `packages/browser/src/worker/index.ts` 启动与关闭生命周期：
   - 维护模块级 `shutdownAbortController = new AbortController()` 与 `workerLock: WorkerRuntimeLock | null = null`。
   - `getApp()` 内部先 `const lock = await acquireWorkerRuntimeLock({ signal: shutdownAbortController.signal })`：
     - 拿锁后若 `shuttingDown === true`，立刻 `lock.release()` 并中止启动，不触碰 OPFS；
     - 保存 `workerLock = lock` 再调用 `BrowserRpcApp.create()`；
     - 若 `BrowserRpcApp.create()` 抛错，在 `catch` 中立刻 `lock.release()` 并清零 `workerLock` 与 `appPromise`。
   - `handleShutdown()`：
     - 置 `shuttingDown = true` 并调用 `shutdownAbortController.abort()`（若仍在等锁则立刻退出，避免挂起 `SHUTDOWN_ACK`）；
     - 等待 `appPromise` 收敛（忽略 init/abort 错误），若 `app` 已创建则 `await app.dispose()`（完整排空 `SessionRunner`、`eventLog.flush()`、`JsonlSessionStore.close()` 与 `flushOpfsJsonWrites()`）；
     - 在 `finally` 中调用 `workerLock?.release()`、置 `workerLock = null`，最后发送 `SHUTDOWN_ACK_SIGNAL`。
   - 当旧 Worker 被 `worker.terminate()` 强杀时，浏览器引擎保证旧 Worker agent 彻底销毁并关闭同步句柄后才释放该 Web Lock，新 Worker 必然在其后才进入 `BrowserRpcApp.create()`。
   - 保持 `RuntimeWorker` 现有 5s `probe()` 与 3s `shutdown()` 超时策略不变（决策 3A）。

### 2.2 存储层 CAS Fencing、缓存统一、冲突驱逐与 `meta.json` 解耦（修复 W2、W3）

改动文件：
- `packages/core/src/store/fs-port.ts`
- `packages/core/src/store/opfs-fs-port.ts`
- `packages/core/src/node/node-fs-port.ts`
- `packages/core/src/store/jsonl-session-store.ts`
- `packages/core/src/services/sessions/event-log.ts`
- `packages/core/src/services/sessions/sessions-service.ts`

设计要点：
1. **`FsPort.appendFile` 可选 `expectedSize` 参数**：
   - 在 `fs-port.ts` 新增 `export interface FsAppendOptions { expectedSize?: number; }`，将 `FsPort.appendFile` 签名为 `appendFile(relPath: string, content: string, options?: FsAppendOptions): Promise<void>;`（向后兼容既有实现与测试 mock，且不扩大 `@spherse/core` 根导出面）。
2. **`OpfsFsPort.appendFile` 原子偏移校验与防幽灵空文件**：
   - 若 `options?.expectedSize !== undefined && options.expectedSize > 0`：先经 `fileForRead(segments, relPath)` 打开文件（`create: false`），遇 `NotFoundError` 直接抛出 `new ConflictError(...)`（不创建父目录与 0 字节幽灵文件）；否则沿用 `fileForWrite`。
   - `createSyncAccessHandle()` 分支：若 `bytes.byteLength > 0 || options?.expectedSize !== undefined`，打开独占 `SyncAccessHandle` 并读取 `origSize = access.getSize()`；
     - 若 `options?.expectedSize !== undefined && origSize !== options.expectedSize`：直接抛出 `ConflictError`（不写入、不 truncate，`finally` 正常 `access.close()`）；
     - 若 `bytes.byteLength === 0`（空 payload CAS 校验通过）：跳过 `writeAllBytes` 与 `access.flush()`，直接关闭返回；
     - 仅在真正开始写入后记录 `rollbackSize = origSize`，写失败时才执行 `access.truncate(rollbackSize)`。
   - `createWritable({ keepExistingData: true })` 降级分支：读 `size = (await handle.getFile()).size` 后校验 `options?.expectedSize !== undefined && size !== options.expectedSize`，不符直接抛 `ConflictError` 且不开写流。
3. **`OpfsFsPort.writeFileIfMissing` 跨 Worker 原子性**：
   - 先做既有 `fileForRead` 快速判存；当文件不存在且 `createSyncAccessHandle` 可用且 `content.length > 0` 时，经 `fileForWrite` 获取句柄并打开独占 `SyncAccessHandle`，检查 `if (access.getSize() > 0) return false;` 后再写入并 `flush()`，消除无 Web Locks 降级下两个 Worker 并发创建首分片的 TOCTOU 覆盖窗口。
4. **`NodeFsPort.appendFile` 过期缓存偏移校验**：
   - 若 `options?.expectedSize !== undefined`，先 `const st = await this.stat(rel); const actualSize = st?.size ?? 0;`；若 `actualSize !== options.expectedSize` 抛出 `ConflictError`（明确定位为跨实例/外部修改的 stale-cache fencing，不承诺跨 OS 进程原子性）。
5. **`JsonlSessionStore` 统一每会话 LRU 缓存与写路径加固**：
   - **合并单表 LRU**：将 `chunkCache` 与 `lastSeqCache` 合并为单一 `sessionCache: Map<string, { chunks: ChunkRef[]; lastSeq?: number }>`（上限 `maxCachedSessions`），结构上根除单边淘汰导致 `lastSeq` 与 `last.bytes` 脱节。
   - **新建分片防覆盖**：当 `chunks.length === 0` 或 `last.bytes >= this.maxChunkBytes` 时，调用 `await this.fsPort.writeFileIfMissing(relPath, payload)`；返回 `false` 时抛 `ConflictError` 并由外层 `catch` 清除该会话缓存。
   - **追加分片 CAS**：追加末分片时传入 `{ expectedSize: last.bytes }`；遇 `ConflictError` 或其他写错误清除该会话缓存并向上抛。
   - **后置 `meta.json` 写失败解耦（W3）**：先更新内存 `this.sessions.set(sessionId, next)`，再在 `try/catch` 内执行 `await this.persistMetaUnlocked(sessionId, next)`；失败仅 `logger.warn` 并置 `dirtyMetaVersions` + `scheduleMetaFlush()`，绝不向上抛错破坏已落盘事件事务语义。
6. **冲突时确保过期 Runner 被驱逐**：
   - `SessionEventLog.appendBatchAndFlush`（`event-log.ts:192-202`）：捕获 `err instanceof ConflictError` 时，即使 `!op.streamedAfter` 也调用 `this.failPersist(err)`（仍不改动 `this.entries`，保持既有 `event-log.test.ts:180` 契约），确保 `hasWriteError === true` 触发 `abort` 与驱逐。
   - `SessionsService.withdrawLastTurn`（`sessions-service.ts:260-262`）：补齐 `try/finally { await this.evictIfDiverged(sessionId, entry); }`，与 `sendMessage` / `retryLastTurn` 一致。

### 2.3 读取侧确定性自愈与损坏备份（决策 1A + 2A）

新增/改动文件：
- 新增 `packages/core/src/store/session-event-repair.ts`（纯函数、browser-safe）
- 修改 `packages/core/src/store/jsonl-session-store.ts`
- 修改 `packages/core/src/store/project-zip.ts`

设计要点：

1. **纯函数 `reconcileSessionEventSequence(events: readonly SessionEvent[], sessionId: string)`**：
   - **快路径**：扫描 `events[i].seq === i`，全部连续直接返回 `{ events: [...events], repaired: false, stats }`。
   - **严格故障边界与简化判定**：维护 `highestSeenSeq = -1`。逐条遍历 `event`：
     - 若 `event.seq > highestSeenSeq + 1`（**前向断号**，如 `[seq 5]` 或 `[0, 1, 3]`）：直接抛出 `Corrupt event log for session ${sessionId}: expected seq ${highestSeenSeq + 1} got ${event.seq}`，不掩盖缺失分片或中段丢失。
     - 若 `event.seq === highestSeenSeq + 1`（严格新序号）：更新 `highestSeenSeq = event.seq`，直接追加 `{ origSeq: event.seq, event }`。
     - 否则（`event.seq <= highestSeenSeq`，重复或回退冲突）：按以下分级规则归约（策略 1A）：
       1. **规则 1（幂等完全重复）**：`kept` 中已存在同 `origSeq`、同 `type` 且规范化 `data` 相等（递归排序对象 key 且忽略 `undefined` 值属性，匹配 `JSON.stringify` 语义）的事件 → 丢弃当前重复项（`droppedDuplicates += 1`）。
       2. **规则 2（冗余/冲突 `turn/end` 避让，保持 turn 边界不变量）**：
          - 查找 `kept` 中最后一个 `origSeq === event.seq` 的项 `existingIdx`。
          - **分支 2a（当前事件是 `turn/end`）**：
            - 若 `existingIdx !== -1` 且 `kept[existingIdx].event.type === "turn/end"`：
              - 若已有为 `aborted` 且当前为非 `aborted`（`completed` / `error`）：若 `existingIdx` 之后存在新的 `turn/start` 或 `existingIdx === kept.length - 1`，就地替换 `kept[existingIdx]`；若其后有同 turn 的非 `turn/end` 事件，移除 `kept[existingIdx]` 并将当前 `turn/end` 追加到末尾；记 `droppedRedundantTurnEnds += 1`。
              - 否则丢弃当前冗余 `turn/end`（`droppedRedundantTurnEnds += 1`）。
            - 否则若当前 `kept` 尾部 turn **已闭合**（`!isTurnOpen(kept)`）：任意 `turn/end` 均视为冗余，直接丢弃（`droppedRedundantTurnEnds += 1`）。
            - 否则（当前 turn 仍未闭合，如 `7: assistant/message` 后同 `seq` 紧跟 `7: turn/end(aborted)`）：保留并追加至 `kept`。
          - **分支 2b（当前事件是非 `turn/end` 真实事件，且 `existingIdx !== -1` 处为 `turn/end(aborted)`）**：
            - 若 `existingIdx` 之后**不存在**新的 `turn/start`：移除该冲突的 `turn/end(aborted)`，将当前真实事件追加至 `kept`（`droppedRedundantTurnEnds += 1`；若其后无 `turn/end`，`SessionRunner.open()` 随后的 `repairLog` 会在正确末尾补回 `turn/end(aborted)`）。
            - 若 `existingIdx` 之后**已存在**新的 `turn/start`（后续新 turn 已开始）：保留该 `turn/end(aborted)` 以维持 Turn 1 闭合，并将当前迟到事件插入 `existingIdx` 之前（`kept.splice(existingIdx, 0, { origSeq: event.seq, event })`）。
       3. **规则 3（其余不同真实内容冲突）**：
          - 全部保留并追加至 `kept`。
   - **单趟前向连续重排与控制事件 `seq` 引用重映射**：
     - 单趟 `for (let newSeq = 0; newSeq < kept.length; newSeq += 1)`：
       - 先仅用 `0 .. newSeq - 1` 已填充的 `origToNew: Map<number, number[]>` 重映射当前控制事件引用（天然保证所有映射值 `< newSeq`，且防御性校验 `Array.isArray(...)`）：
         - `turn/retried`：`abandonedSeqs`（若为数组）逐项展开为 `origToNew.get(s) ?? (s < newSeq ? [s] : [])` 并去重；
         - `compaction/applied`：`excludedSeqs`（若为数组）同上展开去重；`anchorSeq` 映射为 `origToNew.get(anchorSeq)` 末项（无记录则保持原值且不超过 `newSeq - 1`）；
         - `turn/withdrawn`：`seq` 映射为 `origToNew.get(seq)` 首项（无记录则保持原值）；
       - 将 `newSeq` 写入 `origToNew.get(entry.origSeq)`；
       - 若 `newSeq !== entry.origSeq`，计 `resequenced += 1`。
   - 返回 `{ events, repaired: true, stats: { originalCount, repairedCount, droppedDuplicates, droppedRedundantTurnEnds, resequenced } }`。

2. **`JsonlSessionStore` 损坏备份与崩溃安全的多分片重写（策略 2A）**：
   - 在 `readAllEventsUnlocked` 汇总所有分片事件后调用 `reconcileSessionEventSequence`。
   - 当 `repaired === true`：
     1. **备份原损坏分片**：生成时间戳 `ts = Date.now()`，遍历原 `chunks` 将每个分片经 `fsPort.copyFile(chunk.relPath, \`${chunk.relPath}.corrupt-${ts}\`)` 备份（备份失败仅 `logger.warn` 不阻断恢复）。
     2. **按 `maxChunkBytes` 规范化切分（使用 `EVENT_SCHEMA_VERSION`）**：仅当 `currentChunk.length > 0 && currentBytes >= this.maxChunkBytes` 时滚动新分片（避免单条超大事件产生空分片）。
     3. **崩溃安全重写顺序**：在 `try/catch` 内执行（失败时清除该会话缓存并重抛）：
        - 第一步：先经 `writeTextAtomic(..., ".sptrim.tmp")` 写入**新路径**分片（不在旧分片集合中）；
        - 第二步：再经 `writeTextAtomic(..., ".sptrim.tmp")` 覆盖**既有路径**分片；
        - 第三步：最后 `unlink` 不再属于新分片集合的过时旧分片。
        - 任意时刻崩溃最多留下重叠重复分片（下次读取可继续自愈），绝不出现不可恢复的前向断号。
     4. 刷新 `sessionCache` 并输出结构化 `this.logger.warn({ sessionId, ...stats, backups }, "repaired duplicate/regressed seq in session event log")`。
   - **统一读取入口**：
     - `maxSeqUnlocked` 与 `readEventsAfter` 对每个读入的分片先整片扫描 `hasNonMonotonicChunkSeq(chunkEvents, prevSeq)`（在 `sinceSeq`/`limit` 提前 `break` 之前执行），并检查分片间 `startSeq` 非递增或 `chunkEvents[0].seq < chunk.startSeq`；一旦异常立刻转交 `await this.readAllEventsUnlocked(sessionId)` 执行统一自愈。
     - 边界说明：`maxSeqUnlocked`（冷读末分片）与 `readEventsAfter`（二分定位 `startIdx > 0`）为保持 O(单分片) 读放大不扫描更早分片；完整跨分片自愈由 `readEvents`（`SessionRunner.open` 与冷读 `derivedHistoryEntries` 必经路径）保障。

3. **项目导出过滤内部 `.corrupt-*` 备份文件**：
   - 在 `packages/core/src/store/project-zip.ts` 的 `isProjectExportSkippedEntry` 中，新增仅限定在 `.spherse/agents/<slug>/(sessions|memory)/` 下的过滤正则：
     `/^\.spherse\/agents\/[^/]+\/(?:sessions|memory)\/.*\.corrupt-[^/]+$/i`
     （覆盖 session 备份 `{chunk}.corrupt-{ts}` 与 memory 隔离文件 `entries.jsonl.corrupt-{ts}`，且绝不误伤用户工作区同名文件）。

---

## 3. 边界条件矩阵

| 场景 | 预期行为 |
|---|---|
| Browser 离开切回触发 `probe-timeout` / `reconnect` / `pagehide` / takeover | 新 Worker 在 `acquireWorkerRuntimeLock` 等待旧 Worker 彻底 `dispose()` 或被引擎终止，零 OPFS 重叠 |
| 新 Worker 尚在等锁时收到 `SHUTDOWN_SIGNAL`（或信号已提前 aborted） | 立即中止等锁并 reject `AbortError`，跳过 `BrowserRpcApp.create()` 并回复 `SHUTDOWN_ACK_SIGNAL`，不泄漏锁 |
| `BrowserRpcApp.create()` 初始化失败 | 释放已持有的 Worker Web Lock 并清 `appPromise`，后续启动可正常拿锁重试 |
| 过期 `JsonlSessionStore`（或无 Web Locks 降级双 Worker）追加同 session | 先写者成功；后写者在 `OpfsFsPort`（`SyncAccessHandle` 内）或 `NodeFsPort` 命中 `origSize !== expectedSize` 抛 `ConflictError`，不写入任何字节，清缓存并触发 `SessionEventLog.failPersist` 驱逐过期 runner |
| `expectedSize > 0` 但目标 chunk 文件缺失 | `OpfsFsPort.appendFile` 走 `fileForRead` 直接抛 `ConflictError`，不创建 0 字节幽灵文件 |
| 双 Worker 并发创建首分片 `00000000.jsonl` | `OpfsFsPort.writeFileIfMissing` 在独占 `SyncAccessHandle` 内检查 `getSize() > 0` 返回 `false`，后写者抛 `ConflictError` 不覆盖先写者 |
| `appendEvents` 事件分片落盘后 `meta.json` 写失败 | 先更新内存 `sessions`，捕获写错记 warn + 置 `dirtyMetaVersions` 异步重试；`appendEvents` 正常返回，`SessionEventLog` 不误回滚 `seqCursor` |
| 存量 OPFS 文件为 `0..6, 7(aborted), 7(assistant), 8(completed)` | 移除冲突 `7(aborted)`，保留 `7(assistant)` 与 `8(completed)`，备份原分片并重写规范分片 |
| 存量 OPFS 文件为 `0..1, 2(aborted), 3(user), 4(turn/start), 5(asst), 6(completed), 2(late asst)` | 因 `2(aborted)` 后已开启新 turn，不删除 `2(aborted)`，将迟到 `2(late asst)` 插入其前保持 Turn 1 闭合 |
| 存量 OPFS 文件为 `0..6, 7(assistant), 8(completed), 7(aborted)` 或 `7(error)` | 尾部 turn 已闭合，丢弃冗余 `turn/end`，保留 `0..8` |
| 存量 OPFS 文件为 `0..6, 7(msgA), 7(msgB)` 及后续控制事件 | 两条全部保留重排为 `7, 8`，单趟前向重映射控制事件 `seq` 引用 |
| 多 chunk 重写期间中断 | 新路径先写 → 旧路径覆盖 → 过时旧分片最后删，永不引入前向断号 |
| 存量文件存在前向断号（`0, 1, 5`）或中间坏 JSON 或未来 `schemaVersion` | 继续强报错，绝不静默掩盖真正损坏 |
| 导出包含 `.spherse/agents/.../sessions/*.corrupt-*` 与用户目录 `notes/a.corrupt-1` | 跳过 `.spherse` 内部损坏备份，保留用户工作区文件 |

---

## 4. 测试与验证计划

1. **`packages/core` 纯逻辑与存储单测**：
   - 新增 `packages/core/src/__tests__/store/session-event-repair.test.ts`：全覆盖幂等去重、五种真实碰撞顺序、跨后续 turn 迟到事件保闭合、非 `aborted` 冗余 `turn/end`、两条不同内容保留与重排、`compaction/applied`（含缺省 `excludedSeqs`）/`turn/retried`/`turn/withdrawn` 单趟前向重映射、前向断号强抛错。
   - 更新 `packages/core/src/__tests__/store/jsonl-session-store.test.ts`：覆盖过期 `JsonlSessionStore` 并发追加/建首分片被 CAS `ConflictError` 拦截且不产生重复 `seq`、统一 LRU 缓存淘汰不脱节、后置 `meta.json` 写失败更新内存且不触发 `SessionEventLog` 回滚、受损日志 `readEvents`/`readEventsAfter`/`maxSeq` 自愈与 `.corrupt-{ts}` 备份回写、多 chunk 自愈崩溃安全顺序与旧分片清理。
   - 更新 `packages/core/src/__tests__/node/event-log.test.ts`：覆盖 `ConflictError` 在 `appendBatchAndFlush` 中触发 `failPersist` 且不改动内存 `events`。
   - 更新 `packages/core/src/__tests__/store/opfs-fs-port.worker.browser.test.ts` & `opfs-sync-worker.ts`：验证 DedicatedWorker 下 `OpfsFsPort.appendFile(..., { expectedSize })` 拦截偏移失配、缺失文件 `expectedSize > 0` 不建 0 字节幽灵文件、以及 `writeFileIfMissing` 在 `createSyncAccessHandle` 下跨并发不覆盖。
   - 更新 `packages/core/src/__tests__/utils/zip.test.ts`：验证 `.spherse/agents/*/(sessions|memory)/*.corrupt-*` 导出时被跳过而用户工作区同名文件保留。
2. **`packages/browser` Worker 锁与生命周期单测**：
   - 新增 `packages/browser/src/__tests__/worker-lock.browser.test.ts`：验证真实 Chromium Web Locks 下同锁名独占排队、旧锁 `release()` 后新锁接棒、已中止与等待中 `AbortSignal` 拒绝且不泄漏锁、`navigator.locks` 不可用降级。
   - 更新 `packages/browser/src/__tests__/worker-rpc-lifecycle.browser.test.ts`：覆盖含重复 `seq 7` 的受损 OPFS 会话重启后自愈打开并可继续追加对话。
3. **全量验证链**：
   - `npm run verify`
   - `npm run test:e2e --workspace=packages/browser`

---

## 5. Design Review 处理记录

独立 Design Doc Reviewer subagent 对初稿审查发现 3 critical / 4 important / 4 medium / 4 minor，全部采纳并修订入本版：

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| C1 | critical | `reconcileSessionEventSequence` 规则 2 在跨后续 turn 删 `turn/end(aborted)`、就地替换 `turn/end(aborted)` 以及非 `aborted` 冗余 `turn/end` 三处边界会破坏 turn 结构 | 采纳：按 `existingIdx` 后是否存在新 `turn/start` 分类处理（有新 turn 则插其前保闭合；同 turn 升级则移至末尾），且对已闭合 turn 拦截任意冗余 `turn/end`（§2.3） |
| C2 | critical | 全局构建 `origToNew` 在控制事件之后再出现碰撞 `origSeq` 时会取到 `>= newSeq` 的错误映射，且缺 `Array.isArray` 防御 | 采纳：改为单趟前向递增构建 `origToNew` 并对 `excludedSeqs`/`abandonedSeqs` 加 `Array.isArray` 守卫（§2.3） |
| C3 | critical | 多 chunk 自愈按顺序覆盖重写若中途崩溃/配额满，会丢失已移位事件变成不可恢复前向断号 | 采纳：严格按「新路径先写 → 旧路径覆盖 → 过时旧分片最后删」执行并 `try/catch` 清缓存（§2.3） |
| I4 | important | `SessionEventLog.appendBatchAndFlush` 在 `!op.streamedAfter` 时捕获 `ConflictError` 未调用 `failPersist`，且 `SessionsService.withdrawLastTurn` 未调用 `evictIfDiverged` | 采纳：`ConflictError` 一律触发 `failPersist`（不改内存 `events`），并为 `withdrawLastTurn` 补齐 `evictIfDiverged`（§2.2） |
| I5 | important | `OpfsFsPort.appendFile` 在 `expectedSize > 0` 文件缺失时会创建 0 字节幽灵文件；`OpfsFsPort.writeFileIfMissing` 存在跨 Worker TOCTOU 覆盖窗口 | 采纳：`expectedSize > 0` 改走 `fileForRead` 遇缺失直接抛 `ConflictError`；`writeFileIfMissing` 在 `createSyncAccessHandle` 可用时于独占句柄内判 `getSize() > 0`（§2.2） |
| I6 | important | `readEventsAfter` 若在 `limit` 提前 `break` 后才检单调性会漏检同分片重复；需明确跨分片检测边界 | 采纳：整片预扫单调性并校分片 `startSeq`，并在 §2.3 明示 `readEvents` 为全量跨分片自愈权威路径 |
| I7 | important | `NodeFsPort.appendFile` 的 `stat` + `appendFile` 非跨进程原子，并行 `Promise.all` 测试可能偶发抖动 | 采纳：明确界定为 stale-cache fencing，Node 侧用确定性序贯过期缓存测试，真并发在 OPFS `SyncAccessHandle` 浏览器测试验证（§2.2、§4） |
| M8 | medium | `worker-lock.ts` 需处理入口已 aborted、`grant` 与 abort 竞态防锁泄漏及 `requestPromise` unhandled rejection | 采纳：全部纳入 §2.1 |
| M9 | medium | `reconcileSessionEventSequence` 无冲突分支可简化为 `event.seq === highestSeenSeq + 1` 并明确 `stats.resequenced` 口径 | 采纳：简化判定并明确 `resequenced` 为最终 `newSeq !== origSeq` 计数（§2.3） |
| M10 | medium | `project-zip.ts` 全局跳过 `.corrupt-*` 会误伤用户工作区文件 | 采纳：正则收窄至 `.spherse/agents/<slug>/(sessions\|memory)/.*\.corrupt-[^/]+$`（§2.3） |
| M11 | medium | `chunkCache`/`lastSeqCache` 独立 LRU 易单边淘汰；W3 失败时需先更新内存 `this.sessions` 否则延迟刷盘写旧值 | 采纳：合并为统一 `sessionCache` LRU Map，并在 `persistMetaUnlocked` 前先更新 `this.sessions`（§2.2） |
| m12 | minor | `OpfsFsPort.appendFile` 空 payload CAS 通过应跳过 `writeAllBytes`/`flush` | 采纳：纳入 §2.2 |
| m13 | minor | 自愈重切分需防单条超大事件生成空分片，并明示用 `EVENT_SCHEMA_VERSION` | 采纳：纳入 §2.3 |
| m14 | minor | 规则 1 规范化 JSON 相等需忽略 `undefined` 值属性 | 采纳：纳入 §2.3 |
| m15 | minor | 导出跳过测试落点应为 `packages/core/src/__tests__/utils/zip.test.ts` | 采纳：修正 §4 |

---

## 6. Code Review 处理记录

独立 Code Reviewer subagent 对主实现 commit `afee3745` 及周边调用链审查发现 3 important / 2 medium / 2 minor + 2 项未验证疑点，逐项处理如下：

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| R1 | important | `OpfsFsPort.writeFileIfMissing` 与 `appendFile(..., { expectedSize })` 竞争 `createSyncAccessHandle()` 抛原始 `NoModificationAllowedError`，未映射为 `false` / `ConflictError`，降级并发场景无法触发 runner 驱逐 | 已修：`writeFileIfMissing` 捕获 `NoModificationAllowedError` 返回 `false`；`appendFile` 在 `expectedSize !== undefined` 时映射为 `ConflictError`；补齐 DedicatedWorker 并发回归测试 |
| R2 | important | `JsonlSessionStore.appendEvents` 缓存未命中时的 `seq` 冲突仍抛普通 `Error`，LRU 淘汰后过期 runner 不会被 `evictIfDiverged` 驱逐 | 已修：改为抛出 `ConflictError`（继承 `Error`，保持既有测试契约兼容） |
| R3 | important | 三处测试未真正触达目标分支（顺序调用 `writeFileIfMissing`、热缓存调 `maxSeq`、缺 `withdrawLastTurn` 驱逐契约测试与多 chunk 重写顺序/失败清缓存验证） | 已修：在 `opfs-sync-worker.ts` 补 `Promise.all` 真并发与锁冲突映射用例，在 `jsonl-session-store.test.ts` 补独立冷实例 `maxSeq()` 自愈、多 chunk 重写操作序与失败清缓存验证，在 `sessions-service.test.ts` 补 `withdrawLastTurn` 遇 `ConflictError` 驱逐 runner 契约测试 |
| R4 | medium | `persistRepairedChunksUnlocked` Step 2 升序覆盖既有分片在扩容重切分且复用高位文件名时若中途崩溃会静默丢失移位事件 | 已修：Step 2 改为按 `planned` 逆序（高位 `startSeq` 优先）覆盖已有分片 |
| R5 | medium | `reconcileSessionEventSequence` 规则 2a/2b 仅以 `hasTurnStartAfter` 判后继边界，遇到 `turn/withdrawn` / `compaction/applied` / `turn/retried` / `user/message` 会错位排布 | 已修：扩为 `hasPostTurnBoundaryAfter` 覆盖全部后继边界事件，并补充回归单测 |
| R6 | minor | `OpfsFsPort.writeFileIfMissing` 同步写失败残留 0 字节孤儿文件、非同步分支重复 `fileForWrite` | 已修：写失败在 `access.close()` 后清理 0 字节文件，并消除重复 `fileForWrite` |
| R7 | minor | `worker-lock.browser.test.ts` `finally` 清理条件多余且缺 `SecurityError` 降级与预 `aborted` 断言 | 已修：改为无条件 `vi.restoreAllMocks()` 并补齐降级与预中止断言 |
| U1 | 未验证疑点 | 只读审查未执行验证命令 | 已验证：补修后将完整运行 `npm run verify` 与 `packages/browser` Playwright E2E |
| U2 | 未验证疑点 | 未在双真实独立 Worker 进程下测 `worker.terminate()` 释放 Web Lock 耗时 | 暂不新增重型双进程测试：`worker-lock.browser.test.ts` 已在真实 Chromium 验证 Web Locks 独占语义与中止释放，`packages/browser` Playwright E2E 完整覆盖单实例抢占与 Worker 启动切换 |
