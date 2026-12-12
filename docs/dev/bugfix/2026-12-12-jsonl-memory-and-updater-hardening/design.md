# Design: JSONL 存储层防误删记忆与可靠性加固 + Desktop Updater 加固

- 日期：2026-12-12
- 状态：implemented（已完成设计评审、实现、独立 code review 全部反馈修复与文档同步）
- 分支：`fix/jsonl-memory-and-updater-hardening-9c4d`（基于 `origin/dev` `8ac95f76`）
- 关联：
  - [ADR-0022](../../decisions/0022-jsonl-session-memory-storage.md)（分 Chunk JSONL 会话与记忆存储）
  - [docs/official/data-conventions.md](../../../official/data-conventions.md)
  - [docs/official/architecture/desktop.md](../../../official/architecture/desktop.md)
  - [docs/dev/backlog.md](../../backlog.md)（「修复 JSONL / OPFS 存储层数据丢失与 O(N²) 写放大」「加固 Desktop `updater.ts` 超时、URL 校验与状态同步」）

---

## 1. 背景、核实结论与范围边界

### 1.1 纳入本 PR 的修复项

1. **`JsonlMemoryStore.loadEntriesUnlocked` 防误删记忆（P0 数据丢失）**
   - 现状（`packages/core/src/store/jsonl-memory-store.ts:246-266`）：`fsPort.readFile` 抛出的任何非 `ENOENT` 错误（如 Windows `EBUSY` / `EMFILE` / `EACCES` / 临时 `EIO`、OPFS 瞬时读错）均触发 `rename(entries.jsonl, entries.jsonl.corrupt-{ts})` 并将 `this.loaded = true` 重置为空记忆。实际上 `readFile` 仅做磁盘读取与 UTF-8 解码，不会因 JSON 内容损坏而抛错——所有非 `ENOENT` 异常都属于 I/O 或权限故障。
   - 同时发现：`readFile` 成功后若整份文件全量损坏（非空、0 有效行、存在非法行），现逻辑走尾行裁剪 `needsTrimRewrite` 直接以空串覆写原文件，未保留 `.corrupt-*` 备份。
2. **`JsonlSessionStore` 可靠性与资源有界化**
   - **`meta.json` 节流重写**（`packages/core/src/store/jsonl-session-store.ts:612-617`）：每次 `appendEvents` 都触发一次全量原子写 `meta.json`，单轮对话产生数次至数十次无谓磁盘/OPFS 写入；内存已立即可见 `updatedAt`，且 `readAllEventsUnlocked` 已有打开时惰性修复兜底。
   - **索引缓存 LRU 上限**（`chunkCache` / `lastSeqCache`）：`sessions` 为全量列表元数据表（~200B/条，维持全量），但 `chunkCache` 与 `lastSeqCache` 可重建却无淘汰上限且 `archiveSession` 未清理。
   - **`searchMessages` 单会话损坏隔离**（`jsonl-session-store.ts:696`）：保留 ADR-0022 D-JSONL-3「单会话历史 chunk / 中间行损坏打开时强失败」不变量，但为 `searchMessages` 补齐单会话 `readEvents` 异常隔离，避免单个坏会话拖垮全局消息搜索。
3. **Desktop `updater.ts` 四项加固 + 关联盲区修补**
   - **`checkForUpdatesViaOss` `fetch` 超时**（`packages/desktop/electron/updater.ts:207`）：补齐与 `fetchOssManifestUpdate` 一致的 10s `AbortController` 超时（覆盖响应头与 `res.json()` 响应体），避免手动检测永久卡死在 `"checking"`。
   - **OSS URL 严格白名单校验**：校验 `https:` 协议、无嵌入凭据、严格 `origin` 与 `/spherse/` 路径前缀（拒绝路径穿越与前缀混淆），同时覆盖 `deriveFeedBaseUrl`、`fetchOssManifestUpdate` 与 `checkForUpdatesViaOss`（堵住 macOS/Linux 经 `openExternal` 跳转非受信源的盲区）；并将 `downloadUpdate()` 中的 `deriveFeedBaseUrl` 移出静默 `catch {}` 块，走 `reportDownloadError` 上报，防止非法 URL 被静默吞掉导致 UI 卡在 `"downloading"`。
   - **`cancelUpdate()` 状态广播与异步窗口竞态**：新增显式 `update-cancelled` 事件（同步 `host-bridge.ts`、`preload.ts`、`use-update-checker.ts`），取消下载时立即广播给 renderer 保持所有订阅方同步；补 `downloadGeneration` 守卫拦截 `downloadInFlight` 异步窗口内的取消竞态。
   - **`createUpdater()` 监听清理与 `startAutoUpdateChecks()` 停止句柄**：给 `Updater` 增加 `dispose(): void` 解绑 3 个全局 `autoUpdater` 监听并取消在途 token；`startAutoUpdateChecks()` 返回停止函数；在 `main.ts` `will-quit` 统一清理。

### 1.2 明确拆出本 PR 的非目标

- **`OpfsFsPort.appendFile` Chromium O(N²) 写放大**：核查 `packages/browser/src/worker/index.ts`，浏览器运行时默认在 `SharedWorker` 执行，而 `createSyncAccessHandle()` 按 Web 标准仅暴露于 `DedicatedWorker`（`SharedWorker` 与主线程 `Window` 均不可用），且独占锁需与并发 `getFile()` / 预览 / 导出协调。完整改造涉及 Worker 架构与 per-path 锁/句柄生命周期，拆出保留在 `docs/dev/backlog.md` 后续专项推进。
- **单会话历史分片损坏抢救 UI / 协议变更**：`SessionEventLog` 硬不变量要求 `seq` 从 0 连续，保持 D-JSONL-3 强失败语义不变；单会话只读抢救/隔离如需支持，另立产品需求。

---

## 2. 详细设计

### 2.1 `JsonlMemoryStore`（`packages/core/src/store/jsonl-memory-store.ts`）

1. **`readFile` 失败分支（L246–266）**：
   - `isMissingFileError(err)`：保持原语义，置 `this.loaded = true` 返回空态。
   - 任意其他错误（`EBUSY` / `EMFILE` / `EACCES` / `EIO` / OPFS 瞬时读错等）：
     - 调用 `this.logger.error({ err, path: this.relEntriesPath }, "failed to read memory entries; keeping file untouched")`。
     - **直接 `throw err`**，绝不调用 `rename` / `unlink` / `writeFile`，不修改 `this.entries` / `this.tombstones`，保持 `this.loaded = false`（后续调用可重试恢复）。
2. **内容解析与全文件损坏隔离（L268–324）**：
   - 遍历非空行时累计 `corruptLineCount`：
     - 遇到 `unsupportedVersion !== undefined`：立即抛升级提示错误，不做任何文件修改或内存写入（保持原行为）。
     - 遇到非法行：`corruptLineCount += 1`；若为最后一行且**此前已有有效行**（`validLines.length > 0`）则标记 `needsTrimRewrite = true` 并 warn 尾部半行修复；中间非法行继续 warn 跳过（0 有效行时不输出误导性的「repaired torn trailing line」warn，留待循环后走全文件隔离）。
   - 循环结束后：
     - **全文件明确损坏分支**（`validLines.length === 0 && corruptLineCount > 0`）：
       - 仅在此处（已成功读取且确认全文件无任何合法条目、且无高版本行）执行隔离：生成 `backup = ${this.relEntriesPath}.corrupt-${Date.now()}`，调用 `await this.fsPort.rename(this.relEntriesPath, backup)`。
       - 若 `rename` 失败：记录 `logger.error` 并向上抛错（不静默覆盖原文件、保持 `this.loaded = false`）。
       - 若 `rename` 成功：清空 `entries` / `tombstones`，复位 `nextOrder = 1`、`totalLines = 0`、`fileBytes = 0`，置 `this.loaded = true`，记录 `logger.warn({ path, backup, corruptLines: corruptLineCount }, "memory entries corrupt, isolated and reset")`，直接返回。
     - **部分有效 + 尾部半行/缺换行**（`validLines.length > 0 && needsTrimRewrite`）：保持原逻辑原子重写 `clean`。
     - **空文件/纯空白行**（`validLines.length === 0 && corruptLineCount === 0`）：不隔离，正常加载为空态。

### 2.2 `JsonlSessionStore`（`packages/core/src/store/jsonl-session-store.ts`）

1. **构造选项扩展（向后兼容）**：
   ```ts
   export interface JsonlSessionStoreOptions {
     logger?: Logger;
     onSessionChange?: (payload: SessionChangePayload) => void;
     maxChunkBytes?: number;
     metaFlushIntervalMs?: number;
     maxCachedSessions?: number;
   }
   ```
   - 默认值：`DEFAULT_META_FLUSH_INTERVAL_MS = 5_000`、`DEFAULT_MAX_CACHED_SESSIONS = 256`（均经 `Number.isFinite(...)` 守卫，非有限数回退默认值；`maxCachedSessions` 归一为 `Math.max(1, Math.floor(...))`，`metaFlushIntervalMs` `< 0` 归一为 `0`）。
2. **`meta.json` 节流重写 + 尾刷 + `close()` 幂等排空**：
   - 新增内部状态：
     - `metaPersistedAt = new Map<string, number>()`（经 `lruGet` / `lruSet` 读写，记录上次成功落盘时刻；`createSession` / `persistMetaUnlocked` 成功时写入 `Date.now()`，`loadAllMeta` 不写入以便打开后首次 `appendEvents` 立刻落盘）
     - `dirtyMetaVersions = new Map<string, number>()`（每次节流跳过写盘时为该 `sessionId` 递增脏版本号，`persistMetaUnlocked` 成功或 `archiveSession` 时删除；用于区分「本轮刷盘失败残留」与「刷盘期间新产生的脏写」，防止持续磁盘故障如 `ENOSPC`/`EROFS` 触发无限 5s 重试循环）
     - `metaFlushTimer: ReturnType<typeof setTimeout> | null = null`
     - `metaFlushPromise: Promise<void> | null = null`
     - `closePromise: Promise<void> | null = null`
   - `persistMetaUnlocked(sessionId, meta)`：调用 `await this.writeMeta(sessionId, meta)`，成功后 `this.setMetaPersistedAt(sessionId, Date.now())` 并 `this.dirtyMetaVersions.delete(sessionId)`。
   - `appendEvents` 写入 chunk 成功后：
     - 计算 `now = Date.now()`、`next = { ...session, updatedAt: now }`。
     - 若 `this.metaFlushIntervalMs <= 0 || now - (this.getMetaPersistedAt(sessionId) ?? 0) >= this.metaFlushIntervalMs`：
       - 立即 `await this.persistMetaUnlocked(sessionId, next)`，随后 `this.sessions.set(sessionId, next)`（保持立即写失败时语义一致）。
     - 否则（节流窗口内）：
       - 立即更新内存 `this.sessions.set(sessionId, next)`（`getSession` / `listSessions` 立即可见最新 `updatedAt`），递增 `this.dirtyMetaVersions.set(sessionId, (this.dirtyMetaVersions.get(sessionId) ?? 0) + 1)` 并调用 `this.scheduleMetaFlush()`。
   - `scheduleMetaFlush()`：
     - 若 `this.metaFlushTimer !== null || this.closed` 直接返回。
     - `setTimeout(() => { this.metaFlushTimer = null; this.triggerMetaFlush(); }, this.metaFlushIntervalMs)`；若返回值具备 `unref` 方法（Node 环境）调用 `.unref()` 避免拖住进程退出。
   - `flushDirtyMetas()`：
     - 捕获快照 `snapshot = new Map(this.dirtyMetaVersions)`，以 `Promise.allSettled` 为所有快照 `sessionId` 经 `this.enqueueSession(sessionId, async () => { ... })` 串行落盘最新 `this.sessions.get(sessionId)`（落盘前二次确认仍在 `dirtyMetaVersions`，防止已被 `updateSessionTitle` / `archiveSession` / 后续 `appendEvents` 抢先落盘）。
     - 单个 session 刷盘失败仅 `logger.warn`，保留 `dirtyMetaVersions` 等待下次写入或 `close()` 重试，**不触发无限重试定时器**；仅当刷盘结束后存在新脏条目（不在 `snapshot` 中或版本号大于快照）且 `!this.closed` 时才调用 `this.scheduleMetaFlush()`。
   - `updateSessionTitle` / `archiveSession` / `readAllEventsUnlocked` 惰性修复：统一改走 `persistMetaUnlocked`，自然覆盖同 session 的待刷 `updatedAt` 并清除 dirty 标记。
   - `close()`（幂等）：
     - 若 `this.closePromise` 已存在直接返回之；否则创建单飞 `closePromise`：
     1. 置 `this.closed = true`，清除 `this.metaFlushTimer`（若有）。
     2. `await Promise.allSettled` 等待 `metaLoadPromise`、`metaFlushPromise` 与当前 `[...this.sessionQueues.values()]` 全部完成（确保在途 `appendEvents` 与在途定时刷盘已完成）。
     3. 若 `this.dirtyMetaVersions.size > 0`，执行 `await this.flushDirtyMetas()`（不校验 `assertOpen()`，经 `enqueueSession` 串行落盘）确保关闭前所有已确认的 `updatedAt` 全部落盘。
3. **LRU 有界缓存（`chunkCache` / `lastSeqCache`）**：
   - 抽出泛型/轻量 helper `lruGet` / `lruSet`（利用 ES `Map` 插入序实现 O(1) 命中提升与超限淘汰最久未用 key）。
   - `listChunksUnlocked` / `createSession` / `maxSeqUnlocked` / `readAllEventsUnlocked` / `appendEvents` 全部经 `lruGet` / `lruSet` 访问 `chunkCache` 与 `lastSeqCache`。
   - `archiveSession` 成功后主动从 `chunkCache`、`lastSeqCache`、`metaPersistedAt`、`dirtyMetaVersions` 移除该 `sessionId`。
   - `metaPersistedAt` 同步走 `lruGet` / `lruSet` 避免无限增长（被淘汰的条目下次 `appendEvents` 仅多写一次 `meta.json`，语义完全安全）。
4. **`searchMessages` 单会话损坏隔离**：
   - `worker` 内对 `await this.readEvents(session.id)` 加 `try / catch`：
     - `err instanceof StoreClosedError`：直接重抛，遵守关闭契约；
     - 其余异常（如单会话历史分片损坏、schema 版本过高、单文件读错）：记录 `logger.warn({ err, sessionId: session.id }, "skipping unreadable session during message search")` 并 `continue`。

### 2.3 Desktop `updater.ts` 及跨包事件同步

改动文件：
- `packages/app/src/lib/host-bridge.ts`
- `packages/app/src/features/settings/use-update-checker.ts`
- `packages/app/src/features/settings/use-update-checker.test.ts`、`use-update-checker.hook.test.tsx`
- `packages/desktop/electron/preload.ts`
- `packages/desktop/electron/updater.ts`
- `packages/desktop/electron/main.ts`
- `packages/desktop/electron/updater.test.ts`
- 官方文档同步：`docs/official/data-conventions.md`、`docs/official/architecture/desktop.md`、`docs/dev/backlog.md`

1. **`UpdateEvent` 新增 `update-cancelled`**：
   - `packages/app/src/lib/host-bridge.ts`：
     ```ts
     | {
         type: "update-cancelled";
         version?: string;
         releaseNotes?: string;
         downloadUrl?: string;
         inAppUpdate?: boolean;
       }
     ```
   - `packages/desktop/electron/preload.ts`：`UPDATE_EVENT_CHANNELS` 增 `"update-cancelled"`。
   - `packages/app/src/features/settings/use-update-checker.ts`：
     - `Action` 增 `{ type: "DOWNLOAD_CANCELLED"; version?: string; releaseNotes?: string; downloadUrl?: string; inAppUpdate?: boolean }`，reducer 仅写入非 `undefined` 字段构造 `{ status: "available", ... }`（避免显式 `undefined` 键）。
     - `onUpdateEvent` 增加 `case "update-cancelled"` 分发 `DOWNLOAD_CANCELLED`。
     - `cancelDownload` 保留 `await updater.cancelUpdate()` + `getUpdateState()` 幂等兜底，确保非 `downloading` 态取消（如静默 toast 发起尚未进入 `downloading`）也能与主进程一致。
2. **统一 OSS manifest 请求超时与取消传播**：
   - 新增常量 `OSS_MANIFEST_TIMEOUT_MS = 10_000` 与共用函数 `fetchOssManifestJson(signal?: AbortSignal)`：使用 `AbortController` + `setTimeout`（10s），通过 `AbortSignal.any` 合并外部 `signal`（如 `disposeController.signal` 与 `downloadAbortController.signal`），覆盖 `fetch` 响应头与 `res.json()` 响应体，`finally` 必 `clearTimeout`；同时校验 JSON 根为非 null 非数组对象，否则抛明确错误 `"Invalid OSS manifest payload"`。
   - `checkForUpdatesViaOss`、`fetchOssManifestUpdate` 统一复用 `fetchOssManifestJson`；`fetchReleaseNotes(version, signal)` 同样合并 `disposeController.signal`（3s 超时不变），确保 `dispose()` 立即中止在途请求并清零全部 timer。
3. **OSS 下载 URL 严格白名单校验**：
   - 基于 `OSS_BUCKET_BASE_URL` 预解析 `OSS_BUCKET_ORIGIN` 与 `OSS_BUCKET_PATH_PREFIX`（`"/spherse/"`）。
   - 新增纯校验函数 `assertTrustedOssUrl(rawUrl: unknown): URL`：
     - 强制 `typeof rawUrl === "string"` 且 `new URL(rawUrl)` 可解析；
     - 强制 `url.protocol === "https:"`；
     - 强制 `url.username === "" && url.password === ""`；
     - 强制 `url.origin === OSS_BUCKET_ORIGIN`；
     - 强制 `url.pathname.startsWith(OSS_BUCKET_PATH_PREFIX)` 且 `url.pathname.length > OSS_BUCKET_PATH_PREFIX.length && !url.pathname.endsWith("/")`（拒绝裸目录前缀 `/spherse/` 或尾部斜杠目录）；
     - 对路径各段逐段 `decodeURIComponent` 校验，拒绝 `URIError`、`.`、`..` 及解码后含 `/` / `\` 的段（防百分号编码穿越）。
   - 强制执行点：
     - `deriveFeedBaseUrl(downloadUrl)`：首行调用 `assertTrustedOssUrl(downloadUrl)`，剥离末段文件名后再断言 `url.pathname.startsWith(OSS_BUCKET_PATH_PREFIX)`，清空 `search` / `hash` 返回。
     - `fetchOssManifestUpdate(signal)`：解析出 `downloadUrl` 后校验并返回规范化 `trustedUrl.toString()`。
     - `checkForUpdatesViaOss()`：在 `await fetchReleaseNotes(version)` **之前**校验（fast-fail，避免浪费 3s 日志请求），将规范化 `trustedUrl.toString()` 写入 `currentState` 并随 `update-available` 下发（校验失败进 `catch`：手动检查转 `error` + `update-error(phase: "check")`，静默检查吞掉不上报，**绝不把非受信 URL 下发给 renderer 调 `openExternal`**）。
     - `downloadUpdate()`：将 `deriveFeedBaseUrl(manifest.downloadUrl)` 移至静默 `catch {}` 之外的独立 `try/catch`，抛错时调用 `reportDownloadError(err)` 并 `return`。
4. **`cancelUpdate()` 广播、残余事件防护与 `downloadInFlight` 竞态保护**：
   - `createUpdater` 内增 `let downloadGeneration = 0`、`let downloadCancelled = false`、`let activeDownloadAbortController: AbortController | null = null`、`let activeDownloadPromise: Promise<void> | null = null`、`let disposed = false` 与 `const disposeController = new AbortController()`。
   - **屏蔽取消后迟到事件**：全部 3 个 `autoUpdater` 监听入口均检查 `if (disposed || downloadCancelled) return;`（`downloadCancelled` 初始为 `false`，在 `cancelUpdate()` 置 `true`，在新的 `downloadUpdate()` 入口复位 `false`），防止取消后迟到的 `download-progress` / `update-downloaded` / `error`（含无法中止的在途 `autoUpdater.checkForUpdates()` 失败）把状态拉回 `downloading`/`error`/`downloaded`。
   - **`downloadUpdate()` 防重入与取消后重下不卡死**：
     - 若 `disposed || !inAppUpdateSupported()` 返回；
     - 若 `!downloadCancelled && (activeDownloadPromise !== null || currentState.status === "downloading" || currentState.status === "downloaded")` → 重复点击直接 no-op；
     - 若上一轮已被取消但 `activeDownloadPromise` 仍在后台收尾（例如 `autoUpdater.checkForUpdates()` 尚未 resolve），捕获 `prev = activeDownloadPromise`，复位 `downloadCancelled = false` 并推进 `generation = ++downloadGeneration`，在新 task 内先 `await prev.catch(() => {})` 再继续，避免两轮 `autoUpdater` 并发冲突同时杜绝 UI 卡在 0%。
     - 为本次下载创建 `downloadAbortController = new AbortController()` 传入 `fetchOssManifestUpdate(AbortSignal.any([disposeController.signal, downloadAbortController.signal]))`；在 `fetchOssManifestUpdate` 的 `catch` 内部以及每个 `await` 之后、任何 `reportDownloadError` 之前均检查 `if (disposed || generation !== downloadGeneration) return;`；`finally` 仅当 `activeDownloadPromise === task` 时清零。
   - `cancelUpdate()`：
     - 若 `disposed || !inAppUpdateSupported()` 返回；
     - 置 `downloadCancelled = true`，递增 `downloadGeneration`，中止并清空 `activeDownloadAbortController` 与 `activeCancellationToken`；
     - 若 `currentState.status === "downloading"`：切回 `{ status: "available", version, releaseNotes, downloadUrl, inAppUpdate }` 并立即 `sendEvent({ type: "update-cancelled", ... })`；
     - 若 `activeDownloadPromise !== null && currentState.status === "available"`（renderer 已乐观进入 `downloading` 但主进程尚在前置检查窗口）：同步广播 `update-cancelled` 复位 renderer；若从静默 toast 发起且主进程仍处 `idle`（无可用元数据），仍中止在途请求并由 `useUpdateChecker.cancelDownload` 的 `getUpdateState()` 复位。
5. **`createUpdater().dispose()` 与 `startAutoUpdateChecks()` 清理**：
   - `Updater` 接口增加 `dispose(): void`（仅主进程内部接口，不暴露到 preload/IPC）。
   - `checkForUpdates()` / `checkForUpdatesViaOss()`（入口、每次 `await` 后及 `catch`）与 `sendEvent()` 均增加 `if (disposed) return;` 守卫。
   - `createUpdater()` 绑定具名监听函数 `onDownloadProgress` / `onUpdateDownloaded` / `onError`，`dispose()` 幂等置 `disposed = true`、`downloadCancelled = true`、递增 `downloadGeneration`、中止 `disposeController` / `activeDownloadAbortController` / `activeCancellationToken`，并调用 `autoUpdater.removeListener(...)` 解绑全部 3 个监听。
   - `startAutoUpdateChecks(): () => void` 返回停止函数，清除 `startupTimer` 与 `intervalTimer` 并置 `stopped = true`。
   - `packages/desktop/electron/main.ts` 保存 `stopAutoUpdateChecks`，在 `app.on("will-quit", ...)` 调用 `stopAutoUpdateChecks?.()`、`updater.dispose()`、`destroyTray()`。

---

## 3. 测试与验证计划

1. **`packages/core/src/__tests__/store/jsonl-memory-store.test.ts`**：
   - `readFile` 遇 `EBUSY` / `EMFILE` / `EIO` 时直接抛错，**绝不调用 `rename`/`unlink`**，原 `entries.jsonl` 完好，且错误恢复后重试 `list()` 可完整读回全部记忆。
   - `readFile` 成功但整份文件全量内容损坏（非空、0 有效行）时，正确 `rename` 隔离为 `.corrupt-*`、重置为空态且后续 `save()` 正常；若隔离 `rename` 失败则报错不覆写原文件。
   - 纯空白文件 / 含高版本 op 文件不触发隔离；有效行 + 尾半行 / 坏中间行保留原有恢复语义。
2. **`packages/core/src/__tests__/store/jsonl-session-store.test.ts`**：
   - `meta.json` 节流重写：短时间多次 `appendEvents` 在内存立即可见递增 `updatedAt`，但 `meta.json` 写次数被节流；等待 `metaFlushIntervalMs`（或 `close()`）后最新 `updatedAt` 全部落盘；`updateSessionTitle` / `archiveSession` 立即落盘且不丢失较新的 `updatedAt`。
   - `chunkCache` / `lastSeqCache` LRU 上限：超过 `maxCachedSessions` 后自动淘汰最久未用会话、再次访问可从磁盘无损重建；`archiveSession` 清理对应缓存。
   - `searchMessages` 单会话损坏隔离：一个会话历史分片损坏时，仍能返回其他健康会话的搜索命中并记录 warn；`close()` 后仍抛 `StoreClosedError`。
3. **`packages/desktop/electron/updater.test.ts`**：
   - 更新 `autoUpdaterMock` 补齐 `removeListener`、更新测试 fixture URL（含 `deriveFeedBaseUrl` 用例）至 `OSS_BUCKET_BASE_URL` 域下、更新既有 `fetchMock` 断言适配 `{ signal }` 并在 `startAutoUpdateChecks` 用例调用返回的 stop 函数清理定时器。
   - `checkForUpdatesViaOss` 超时测试（headers 挂起与 body `res.json()` 挂起均在 10s 中止并落入 `error` / `update-error(phase: "check")`，timer 归零；silent 超时静默不改状态）。
   - `deriveFeedBaseUrl` / `checkForUpdates` / `downloadUpdate` 白名单安全测试：拒绝 `http:`、`file:`、`javascript:`、非白名单域名、子域仿冒、路径前缀仿冒（`/spherse-evil/`）、裸目录前缀（`/spherse/`）、路径穿越（`/spherse/../other/`、`%2e%2e`）、嵌入凭据（`https://u:p@...`）；验证 `downloadUpdate` 中非法 URL 不会被静默吞掉而是进入 `error(phase: "download")` 并触发 `update-error`。
   - `cancelUpdate()` 广播 `update-cancelled` 事件；屏蔽取消后迟到的 `download-progress`/`error`/`update-downloaded`；验证 `downloadInFlight` 窗口内取消中止 manifest fetch、拦截后续 `autoUpdater.downloadUpdate` 且不触发过期 `reportDownloadError`，再次触发 `downloadUpdate()` 不卡死。
   - `createUpdater().dispose()` 移除全部 3 个 `autoUpdater` 监听、中止在途请求与定时器、后续事件与调用不再转发且可幂等调用；`startAutoUpdateChecks()` 返回的 stop 函数清理全部定时器。
4. **`packages/app/src/features/settings/use-update-checker.test.ts` & `use-update-checker.hook.test.tsx`**：
   - `DOWNLOAD_CANCELLED` reducer 单测与 `update-cancelled` 事件驱动 hook 从 `downloading` 同步回 `available` 的测试。
5. **全量验证链**：
   - `npm run verify`（含 lint + build + typecheck + 全包单元测试 + i18n check）
   - 若受影响：`packages/core` browser OPFS 契约测试与 `packages/desktop` 单元测试确认通过。
