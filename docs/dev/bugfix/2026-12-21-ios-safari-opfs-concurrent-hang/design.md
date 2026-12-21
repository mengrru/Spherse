# Design: 单一 OPFS Gateway 架构收敛与 iOS Safari 并发挂死根治

- 日期：2026-12-21
- 状态：implemented（已完成单一 OPFS Gateway 重构、独立设计评审、独立代码评审全部修订与全量验证）
- 分支：`fix/ios-safari-opfs-concurrent-hang-6a3f`（基于 `origin/dev` `604d1966`）
- 复现环境：iOS Safari、Browser 版（`https://spherse.app/`）

---

## 1. 背景与根因

### 1.1 复现现象
iOS Safari（Browser 版）在聊天期间打开默认侧边面板并展开文件夹时，可能出现：
1. 展开文件夹一直显示「加载中」（`content.list` pending 不返回）；
2. 当前 chat 停在「思考中」（事件流中断）；
3. 切换到其它 chat 页顶部一直显示「连接已断开，正在重连…」；
4. 切换到其它 HTML 或文件一直显示「加载中」；
5. 整个 OPFS 读写不可用，必须手动刷新页面才能恢复。

### 1.2 结构性根因（架构错配 + 自愈盲区）
1. **无单一 OPFS Owner，4 处入口各自直连 OPFS 撞锁**：
   - 每个打开项目各自一个 `OpfsFsPort` 实例（原本仅按单路径 `pathChains` 串行）；
   - Worker 内 `opfs-json.ts` 另写一套 125 行 `createSyncAccessHandle`/`createWritable` 读写 `spherse-registry.json` 与 `spherse-model-settings.json`；
   - Worker 内 `registry.ts` `opfsProjectDirExists` 绕过队列直调 `navigator.storage.getDirectory()`；
   - 主线程 `host-sandbox.ts`（HTML 卡片 / 侧边面板 / 欢迎页 / 预览）与 `project-export.ts`（ZIP 导出）直接从主线程碰 OPFS，跨线程撞击 Worker 的独占 `createSyncAccessHandle()`；
   - `DataStore.persistLocked` 在 OPFS（`atomicRename: false`）上仍走 `.spdata.tmp` + `rename` 放大写入。
2. **Chrome / Safari 写入路径分裂与过度臃肿**：
   - `OpfsFsPort` 同时在每个写方法里维护 `createWritable` 与 `createSyncAccessHandle` 双套实现，且优先 `createWritable`，导致 Chrome 与 Safari 在 Worker 内走完全不同的写入路径，问题仅在 iOS Safari 真机暴露；
   - 第一版在 `OpfsFsPort` 内部叠了 `opTimeoutMs` + `AbortSignal` + `touch()` 续命状态机（膨胀至 ~980 行），与外层 `RuntimeWorker` 停滞探活重启职责重复。
3. **Worker 静默退出 / 冻结后主线程无感知**：
   - PR #259 `onStolen` 触发 `self.close()` 不触发主线程 `worker.onerror`，且活连接丢弃 `SHUTDOWN_ACK_SIGNAL`；
   - 前台运行期无停滞探活，Worker 死亡或同步 OPFS IPC 冻死后主线程永久维持 `endpointReady === true`；
   - `BOOT_TIMEOUT_MS`（`15_000ms`）扣除 `worker-lock` 5s 宽限等待后仅剩 10s。

---

## 2. 架构目标与核心原则

1. **单一 OPFS Owner（Worker 内唯一全局调度队列）**：
   - **主线程 0 处直接访问 OPFS**：HTML 侧边面板/卡片/文件预览（`host-sandbox.ts`）与 ZIP 导出（`project-export.ts`）全部通过 `RuntimeWorker` 二进制通道经 DedicatedWorker 读写并 Transferable `ArrayBuffer` 零拷贝回传；
   - **Worker 内单一全局队列**：所有项目 `OpfsFsPort`、`opfs-json.ts`、`registry.ts` 目录探测、Worker 内预览读取与 ZIP 导出，**全部共享同一个模块级 `OpfsDriver` 全局 FIFO 队列**；
   - **Service Worker（`sw/index.ts`）最小必要直读**：`sw/index.ts` 仅服务同源非文档子资源（如页面重载早期尚未建立 Worker 连接时的 `<link id="custom-theme-link">` 与 `<img>`），继续复用 `opfs-preview.ts` 共享响应构建与轻退避读重试；文档/iframe 预览一律经 `host-sandbox.ts` → Worker Gateway。
2. **统一 DedicatedWorker 写入路径（消除 Chrome/Safari 分叉）**：
   - `OpfsDriver` 对所有写操作（`writeBytes`、`appendBytes`、`writeBytesIfEmpty`）**一律优先使用 `createSyncAccessHandle()`**（Chrome/Firefox/Safari 的 DedicatedWorker 全部原生支持），仅在无 `createSyncAccessHandle` 的非 Worker 环境（如 Window 上下文 Vitest 单测）回退 `createWritable()`。
3. **职责分离与 Crash-Only 恢复**：
   - 底层 `OpfsDriver` 保持极简（单全局 FIFO 队列 + 缓存根句柄遇 `InvalidStateError`/`UnknownError` 自动刷新 + 瞬态锁重试 + 同步句柄统一原语 + 极简 `activeStepStartedAt` 单步耗时探针），**彻底移除 `OpfsFsPort` 内部 `opTimeoutMs`/`AbortSignal`/`touch()` 状态机**；
   - 上层 `OpfsFsPort` 瘦身为纯薄壳 prefix 视图（路径校验、prefix 拼接、递归 `copyTree`/`rename`、`watch` 事件、单槽 `readFileSlice`、静态只读 `getActiveOpDurationMs()`）；
   - 真正的 Worker 冻结或 OPFS 异步 IPC 挂死统一交由外层 `RuntimeWorker` 恢复：`worker/index.ts` 在 `PING_SIGNAL` 检查 `OpfsFsPort.getActiveOpDurationMs() >= 15_000` 时拒绝回 `PONG`，使「JS 线程冻死」与「异步 OPFS Promise 永不 settle」两种故障收敛到同一条 `4s stallTimer` → `5s probe-timeout` → 强杀重建 + `onReopen` 恢复路径。

---

## 3. 详细设计

### 3.1 `@spherse/core`：`opfs-driver.ts` + 薄壳 `opfs-fs-port.ts`

新增文件：
- `packages/core/src/store/opfs-driver.ts`（包内私有模块，不加入 `packages/core/src/index.ts` 导出面）

改造文件：
- `packages/core/src/store/opfs-fs-port.ts`（保持 `@spherse/core` 根导出面 `OpfsFsPort` 完全不变，不改 `exports.test.ts`）
- `packages/core/src/plugins/data/data-store.ts`（已改：`persistLocked` 检查 `fsPort.capabilities.atomicRename`）

#### `opfs-driver.ts` 职责（~175 行）
1. **全局单队列、根句柄缓存与单步耗时探针**：
   - 模块级 `let opChain: Promise<void> = Promise.resolve();`、`let cachedRoot: FileSystemDirectoryHandle | null = null;`、`let activeStepStartedAt: number | null = null;`；
   - `trackOpfsStep<T>(fn: () => Promise<T>): Promise<T>` 包裹每次底层 OPFS Web API 调用（开始置 `activeStepStartedAt = Date.now()`，`finally` 置 `null`）；`getActiveOpfsStepDurationMs(): number` 供 `OpfsFsPort.getActiveOpDurationMs()` 查询（长 `copyTree`/ZIP 导出按文件步进持续刷新，绝不误杀；单次底层 OPFS Promise 挂死超过 15s 即被 `PING` 拒答触发外层强杀重建）；
   - `enqueueOpfs<T>(fn: (root: FileSystemDirectoryHandle) => Promise<T>): Promise<T>`：
     - 严格 FIFO 串行排队，单次抛错不毒化后续队列；
     - 惰性获取并缓存 `navigator.storage.getDirectory()`；
     - 捕获 `InvalidStateError` / `UnknownError` 时置 `cachedRoot = null`，下次操作自动刷新。
2. **统一瞬态锁重试**：
   - `DEFAULT_LOCK_RETRY_DELAYS_MS = [20, 40, 80, 160, 320]`（供跨上下文偶发 SW 只读碰撞容错）：
     - 读/遍历/stat 重试 `NoModificationAllowedError` / `NotReadableError`；
     - 写句柄获取与 `removeEntry` 重试 `NoModificationAllowedError`（仅在获取句柄阶段重试，绝不在已写字节后重试）。
3. **统一底层原语（优先 `createSyncAccessHandle`，缺省回退 `createWritable`）**：
   - `resolveOpfsDir(root, segments, create)` / `resolveOpfsFile(root, segments, create)`
   - `readOpfsFile(handle)` / `readOpfsText(handle)` / `readOpfsBytes(handle)` / `readOpfsDir(dir)`
   - `writeOpfsBytes(handle, bytes)`：合并文本与二进制写入为单一实现；`toOwnedUint8Array` 保持满缓冲零拷贝契约；`createSyncAccessHandle` 写后 `flush()` + `finally { close() }`；回退 `createWritable` 写错 `abort()`。
   - `writeOpfsBytesIfEmpty(handle, bytes)`：
     - 优先 `createSyncAccessHandle`：锁错返回 `false`；`access.getSize() > 0` 返回 `false`；否则写入并 `flush()`，中途失败回滚 `truncate(0)` 并向调用方抛错以便清理孤儿文件；
     - 回退 `createWritable`：锁错返回 `false`；写错 `abort()` 并抛错以便清理孤儿文件。
   - `appendOpfsBytes(handle, relPath, bytes, expectedSize?)`：
     - 优先 `createSyncAccessHandle`：`expectedSize !== undefined` 时锁错映射 `ConflictError`，校验 `origSize === expectedSize`，原地 `write(..., { at: origSize })` + `flush()`，中途失败 `truncate(origSize)`；
     - 回退 `createWritable({ keepExistingData: true })`：先读 `size` 校验 `expectedSize`，锁错映射 `ConflictError`，写错 `abort()`。
   - `removeOpfsEntry(dir, name, recursive)`：锁错重试，`NotFoundError` 返回 `false`。

#### `opfs-fs-port.ts` 职责（~250 行）
- `OpfsFsPort.open(rootDirName: string, options?: OpfsFsPortOptions)`（仅保留轻量模块内 `OpfsFsPortOptions = { readonly lockRetryDelaysMs?: readonly number[] }` 供测试注入短退避，不重导出至 `index.ts`）：
  - 将 `rootDirName` 按 `/` 切分为 `prefixSegments`（允许空串 `""` 表示 OPFS 根本身，供 `opfs-json.ts` 与 `registry.ts` 直接复用）；
  - 当 `prefixSegments.length > 0` 时在 `enqueueOpfs` 内确保根目录存在。
- 所有 `FsPort` 方法（`readFile`、`readBinaryFile`、`writeFile`、`writeBinaryFile`、`writeFileIfMissing`、`appendFile`、`mkdirp`、`readdir`、`stat`、`unlink`、`rm`、`rename`、`copyFile`、`copyTree`）与 `destroy()` 均通过 `enqueueOpfs` 执行：
  - `destroy()` 当 `prefixSegments.length === 0` 时仅清 watchers（绝不删整个 OPFS 根），非空时删除对应叶子目录；
  - `stat` 与 `readFileSlice` 均将 `NotFoundError` / `TypeMismatchError` 映射为 `null`；
  - `writeBinaryFile` / `writeFileIfMissing` 在新建文件写入抛错（不含 `writeFileIfMissing` 正常返回 `false`）时清理孤儿文件（已有文件不删）；
  - `watch` 事件语义与既有契约测试 100% 一致；
  - 静态只读 `OpfsFsPort.getActiveOpDurationMs(): number` 透出当前底层 OPFS 步骤持续时长。
- **新增协议无关单槽读取方法**（供 Worker 预览零 TOCTOU、零整文件拷贝读取 Range / 304）：
  ```ts
  async readFileSlice(
    relPath: string,
    select?: (meta: { size: number; mtime: number }) => "skip" | { start: number; end: number } | null,
  ): Promise<{ size: number; mtime: number; data: ArrayBuffer | null } | null>
  ```
  - 在**单个 FIFO 槽位**内打开文件句柄并将 `getFile() -> select({ size, mtime }) -> arrayBuffer()` 整体包裹于 `retryRead`，一次读取 `size` / `lastModified` 并按 `select` 决定返回 `null`（304 跳过读体）、`file.slice(start, end + 1).arrayBuffer()`（206 Range）或 `file.arrayBuffer()`（200 全量）；文件缺失或同名目录（`NotFoundError`/`TypeMismatchError`）返回 `null`。

---

### 3.2 `packages/browser`：全面收口到 Worker OPFS Gateway

#### 1. `packages/browser/src/worker/opfs-json.ts`（125 行 → ~40 行）
- 删除手写的 `createSyncAccessHandle`/`createWritable`/`writeAllBytes`/`resolveOpfsFile`/`opChain`；
- 惰性获取单例 `getWorkerOpfsRootPort()`（`OpfsFsPort.open("")`，reject 时清零 `rootPortPromise = null` 防止瞬态失败永久毒化）；
- `readOpfsJson(filename, fallback)`：调用 `(await getWorkerOpfsRootPort()).readFile(filename)`，捕获 `NotFoundError` / `TypeMismatchError` / 空文本 / `JSON.parse` 失败返回 `fallback`；
- `writeOpfsJson(filename, value)`（非 `async` 壳函数）：同步构造完整写任务 `task`，立即将吞错包装 `tracked = task.then(() => undefined, () => undefined)` 加入 `pendingWrites`（`finally` 删除），再返回原始 `task`；
- `flushOpfsJsonWrites()`：`while (pendingWrites.size > 0) { await Promise.allSettled([...pendingWrites]); }` 循环排空且永不抛错。

#### 2. `packages/browser/src/worker/registry.ts`
- `ProjectRecord` 显式保存 `readonly fsPort: OpfsFsPort`，避免 `BrowserRpcApp` 强转 `FsPort`；
- `opfsProjectDirExists(dirName)` 保留首行 `if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) return false;` 守卫（兼容 Node 单测），浏览器环境下改经 `(await getWorkerOpfsRootPort()).stat(`${storageScope()}projects/${dirName}`) !== null` 判断（同时避开同名普通文件）。

#### 3. `packages/browser/src/sandbox/opfs-preview.ts`（抽纯共享逻辑、保 `sw.js` 零值引入 `OpfsFsPort`）
- 抽出 `servePreviewResource(projectId, virtualRoot, rawRelPath, reader, options)` 共享函数，统一封装路径解码、防编码斜杠走私、SDK 脚本直出、`toProjectRelativePath` + `serverAccessPolicy` 校验、扩展名白名单、ETag/304、HTML SDK 注入、SVG CSP、Byte Range 206（`select` 每次重试回调开头重置局部 `chosenRange` 防尺寸变化错配）；
- `reader` 仅使用纯结构类型（绝不值 import `OpfsFsPort`，保 `tsconfig.sw.json` 与 `sw.js` 打包隔离）：
  ```ts
  export type PreviewFileReader = (
    canonicalRelPath: string,
    select: (meta: { size: number; mtime: number }) => "skip" | { start: number; end: number } | null,
  ) => Promise<{ size: number; mtime: number; data: ArrayBuffer | null } | null>;
  ```
- 保留 `readOpfsPreviewResource` 专供 `sw/index.ts`（及对应单测）使用，且仅在 400 / 403 / SDK 快路径之后延迟解析注册表；
- Worker 内 `BrowserRpcApp.readPreviewResource` 直接委托 `servePreviewResource(...)` 并复用内存中的 `record.fsPort.readFileSlice(...)`，**零 `spherse-registry.json` 读取、全走全局 `OpfsDriver` FIFO 队列**！

#### 4. `packages/browser/src/project-export.ts`（110 行 → ~50 行）
- 删除主线程 `assertOpfsDirectoryExists`、`resolveProjectStoreKeyPrefix`、`OpfsFsPort.open` 与 `wrapFsPortWithLockRetry`；
- 保留纯工具 `buildProjectExportFilename(rootFolderName, mode)`，新增 `exportProjectZipBytes(fsPort: FsPort, projectName: string, mode?: ProjectExportMode): Promise<{ filename: string; bytes: Uint8Array }>`，由 Worker 内 `BrowserRpcApp.exportProjectZip(projectId, mode)` 直接对内存中 `record.handle.project.fsPort` 调用（经同一全局 `OpfsDriver` FIFO 队列打包，零主线程 OPFS 接触）。

#### 5. `RuntimeWorker` + `BrowserRpcApp` 二进制请求通道与停滞自愈
改动文件：
- `packages/browser/src/worker/index.ts`
- `packages/browser/src/worker/rpc-app.ts`
- `packages/browser/src/client/runtime-transport.ts`
- `packages/browser/src/sandbox/host-sandbox.ts`
- `packages/browser/src/host-bridge-browser.tsx`

协议与生命周期设计：
- 新增两条内部控制信号：
  - `BIN_REQ_SIGNAL = "spherse-worker-bin-req"`（main → worker）：
    - `{ type: BIN_REQ_SIGNAL, id: number, op: "preview", projectId: string, relPath: string, options?: ReadOpfsPreviewOptions }`
    - `{ type: BIN_REQ_SIGNAL, id: number, op: "export-zip", projectId: string, mode?: ProjectExportMode }`
  - `BIN_RES_SIGNAL = "spherse-worker-bin-res"`（worker → main，携带 Transferable `[body]` 零拷贝）：
    - `{ type: BIN_RES_SIGNAL, id: number, ok: true, preview: OpfsPreviewResponse }`
    - `{ type: BIN_RES_SIGNAL, id: number, ok: true, zip: { filename: string; body: ArrayBuffer } }`
    - `{ type: BIN_RES_SIGNAL, id: number, ok: false, error: string }`
- **`BrowserRpcApp`**：
  - `RpcMessagePort.postMessage(data: unknown, transfer?: Transferable[]): void`；
  - `readPreviewResource(projectId, rawRelPath, options)`：委托 `servePreviewResource(projectId, virtualRoot, rawRelPath, reader, options)`（`virtualRoot = record ? record.handle.project.rootPath : \`/${storageScope()}projects/unknown-${projectId}\``，`reader` 在 `!record` 时返回 `null`），100% 保持原 400 → 403 → SDK 200 → policy 403 → ext 403 → 404 裁决顺序；
  - `exportProjectZip(projectId, options)`：查 `this.registry.get(projectId)`（缺失抛 `NotFoundError`），调用 `exportProjectZipBytes(record.fsPort, record.entry.name, mode)` 并经 `toStandaloneArrayBuffer` 产出独立可转移 `ArrayBuffer`；
  - `attachPort` 拦截 `BIN_REQ_SIGNAL`：若 `this.disposed` 或未知 `op` 且带数字 `id`，立即回发 `{ type: BIN_RES_SIGNAL, id, ok: false, error }`；正常回包仅在 `body.byteLength > 0` 时调用两参 `port.postMessage(msg, [body])`，否则单参 `port.postMessage(msg)`（均以 `try/catch` 兜底）。
- **`worker/index.ts`**：
  - `PING_SIGNAL` 收到时若 `OpfsFsPort.getActiveOpDurationMs() >= 15_000`，记 warn 并拒绝回 `PONG_SIGNAL`，让外层 `RuntimeWorker` 经 `probe-timeout` 自动强杀重建。
- **`RuntimeWorker`**（保留 `BOOT_TIMEOUT_MS = 20_000`、`CLOSED_SIGNAL` / `SHUTDOWN_ACK_SIGNAL` 走 `failBoot`、`onStolen` 立即退出不写 OPFS、前台 `4s` 停滞探活）：
  - 新增 `pendingBinaryRequests = new Map<number, { resolve: (res: WorkerBinResponse) => void; reject: (err: Error) => void }>()` 与 `nextBinaryReqId`；
  - 严格拆分 `clearPendingRpcRequests()`（仅清 `pendingRequests` 并调 `scheduleStallTimer()`，用于 `send({ type: "close" })`）与 `rejectPendingBinaryRequests(err)`（用于 `resetEndpoint` / `gracefulStop` / `suspend` / `shutdown` / `dispose`）；
  - `requestBinary(payload)`:
    1. `await this.acquire().ready`；
    2. 二次校验 `!this.shutDown && !this.suspended && this.endpoint && this.endpointReady`，登记 `pendingBinaryRequests`，用 `try/catch` 调用 `postMessage`（同步抛错立即删除登记、调 `scheduleStallTimer()` 并 reject）；
    3. 收到 `BIN_RES_SIGNAL` 时摘除记录、若正在探活则 `clearProbe()`、刷新 `scheduleStallTimer()`、resolve/reject；
  - `BIN_RES_SIGNAL` 加入 RPC 帧监听忽略列表；`scheduleStallTimer()` 条件为 `pendingRequests.size > 0 || pendingBinaryRequests.size > 0`；
  - 导出默认单例便捷函数 `readPreviewFromDefaultRuntimeWorker(...)` 与 `exportProjectZipFromDefaultRuntimeWorker(...)`；
  - **`host-sandbox.ts`**：`readPreview` 为 `createBrowserPreviewSandbox` 必填参数，彻底移除 `host-sandbox.ts` 对 `opfs-preview.ts` 的直接引入（为首屏减重 ~20 KiB）；`bindHostPort` 异常回包状态码统一为 `503`；
  - **`host-bridge-browser.tsx`**：向 `createBrowserPreviewSandbox` 注入 `readPreviewFromDefaultRuntimeWorker`，`exportProjectZip` 直接调用 `exportProjectZipFromDefaultRuntimeWorker(projectId, mode)`，主线程 0 处直接碰 OPFS。

---

## 4. 边界条件与不变量

| 场景 | 预期行为 |
|---|---|
| 聊天流式 `appendFile` + 打开侧边面板 + 展开文件夹 + 切换 HTML 预览并发 | 全部走 Worker 内单一全局 `OpfsDriver` FIFO 队列，100% 单线程单队列，零并发 `createSyncAccessHandle` 撞车 |
| Chrome / Firefox / iOS Safari DedicatedWorker 写文件 | 全部统一走 `createSyncAccessHandle()`（仅无该 API 的 Window 测试回退 `createWritable`），消除浏览器路径分叉 |
| 多项目并存 + `spherse-registry.json` + `spherse-model-settings.json` + `opfsProjectDirExists` | 全部经 `OpfsFsPort` → 全局唯一 `OpfsDriver` FIFO 队列串行 |
| 导出 ZIP（full / template）期间聊天或编辑持续写入 | 在 Worker 内复用项目现有 `OpfsFsPort` 经全局 FIFO 队列读取，零主线程 OPFS 访问，零 `wrapFsPortWithLockRetry` |
| SW 同源子资源请求（`theme.css` / `<img>`）恰逢 Worker 写入 | `sw/index.ts` 与 `opfs-driver.ts` 双方保留轻量瞬态锁退避重试，无报错 |
| 页面被他页接管后（`SingleInstanceGate` 关停 Worker）旧沙箱 iframe 发起预览 | `RuntimeWorker` 已 `shutDown`，`requestBinary` 立即 reject，返回 503，绝不从已退位页签直碰 OPFS |
| 预览中或导出中 Worker 被 WebKit 静默杀掉或同步 IPC 冻死 | `pendingBinaryRequests.size > 0` 触发 4s `stallTimer` → `probe()` → 5s 无响应强杀重建，旧请求立刻 reject（503/错误提示）且新 Worker 就绪后自动恢复 |
| `OpfsFsPort` 遇到 `InvalidStateError` / `UnknownError` | `OpfsDriver` 置空 `cachedRoot`，下次操作自动重调 `navigator.storage.getDirectory()` 刷新 |
| 预览请求不存在的 `projectId` 或请求 `SDK_FILENAME` | `SDK_FILENAME` 直接返回脚本（不依赖项目）；缺失项目返回 404；路径越界/禁止扩展名返回 403，语义与原 `opfs-preview` 100% 对等 |

---

## 5. 测试与验证计划

1. **`packages/core` 测试**：
   - `opfs-fs-port.worker.browser.test.ts` + `opfs-sync-worker.ts`：
     - 验证 DedicatedWorker 内 `writeFile` / `writeBinaryFile` / `appendFile` / `writeFileIfMissing` 全走 `createSyncAccessHandle()`（`writableCalls === 0`）；
     - 验证**跨 `OpfsFsPort` 实例**（Project A + Project B + root port）并发读写在全局 `OpfsDriver` FIFO 队列下 `maxActive === 1`；
     - 验证 `readFileSlice` 单槽读全量、Range 切片、`"skip"`（304 零读体）与缺失返回 `null`；
     - 验证瞬态 `NoModificationAllowedError`/`NotReadableError` 重试与持久锁冲突契约（`ConflictError` / `false`）；
     - 验证 `InvalidStateError` 自动刷新 `navigator.storage.getDirectory()` 根句柄。
   - `fs-port.contract.browser.test.ts`、`session-store-port.contract.browser.test.ts`、`memory-store-port.contract.browser.test.ts`、`data-store-write.test.ts` 全绿。
2. **`packages/browser` 测试**：
   - `opfs-json.browser.test.ts` + `opfs-json-worker.ts`：验证 DedicatedWorker 内走统一 `OpfsFsPort`/`OpfsDriver` 串行读写与跨 `OpfsFsPort` 串行；
   - `project-import-export.browser.test.ts`：验证 `BrowserRpcApp.exportProjectZip` 完整导出/模板导出/重新导入与错误路径；
   - `runtime-transport.browser.test.ts`：覆盖 `requestBinary`（preview / export-zip Transferable 回传、触发 `stallTimer` 探活、Worker 重置时立即 reject `pendingBinaryRequests`）及既有 `CLOSED_SIGNAL` / 停滞探活回归；
   - `opfs-preview.node.test.ts` + `worker-rpc.browser.test.ts`：验证 Worker 侧 `BrowserRpcApp.readPreviewResource` 与 SW 侧 `readOpfsPreviewResource` 策略完全一致（路径规范化、SDK 注入、304、206 Range、SVG CSP、403/404）。
3. **全量验证链**：
   - `npm run verify`
   - `npm run check:bundle`（核验主线程减重与 Worker 包体在预算内）
   - `npm run test:e2e --workspace=packages/browser`（含沙箱 iframe 预览、SW 资源面、ZIP 导出导入、单实例接管全部 10 条 E2E）。

---

## 6. Design Review 处理记录（Gateway 架构评审）

独立 Design Doc Reviewer subagent 对本版设计审查产出 3 Critical / 5 Important / 4 Medium / 2 Minor，全部采纳：

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| C1 | critical | 移除 `OpfsFsPort` 超时后，若 OPFS 异步 Promise 永不 settle 而 JS 事件循环存活，`PING` 仍回 `PONG` 导致队列死锁无法重建 | 已修：`opfs-driver.ts` 维护极简 `activeStepStartedAt`（~10 行）并经 `OpfsFsPort.getActiveOpDurationMs()` 暴露；`worker/index.ts` `PING` 检测到单步 ≥15s 拒答 `PONG`，统一走外层 `probe-timeout` 重建 |
| C2 | critical | `registry.ts` `opfsProjectDirExists` 去掉 `navigator.storage?.getDirectory` 守卫会破坏 Node 单测并污染缓存 | 已修：保留 `navigator.storage?.getDirectory` 守卫；`getWorkerOpfsRootPort()` reject 时清零 `rootPortPromise` |
| C3 | critical | `RuntimeWorker.send({ type: "close" })` 调用 `clearPendingRequests()` 若清 `stallTimer` 或清二进制请求会导致误杀或丢失探活 | 已修：拆分为 `clearPendingRpcRequests()`（清后重调 `scheduleStallTimer()`）与 `rejectPendingBinaryRequests()`（仅生命周期关闭调用） |
| I1 | important | `ProjectService.fsPort` 类型为 `FsPort` 无 `readFileSlice`，且 `opfs-preview.ts` 不得值引入 `OpfsFsPort` 以免拖入 `sw.js` | 已修：`ProjectRecord` 显式持有 `readonly fsPort: OpfsFsPort`，`opfs-preview.ts` 仅用纯结构回调 |
| I2 | important | `opfs-json.ts` `flushOpfsJsonWrites()` 存在冷启动漏等与抛错中断 `dispose()` 风险 | 已修：`writeOpfsJson` 同步登记吞错 wrapper，`flushOpfsJsonWrites()` `while` 循环 `Promise.allSettled` 排空永不抛错 |
| I3 | important | `BrowserRpcApp.readPreviewResource` 先判缺失返回 404 会破坏原 400/403 优先级 | 已修：直接委托 `servePreviewResource`（缺失项目传 `unknown-${projectId}` 虚拟根与空 reader） |
| I4 | important | Transferable 切片/SharedArrayBuffer、`postMessage(msg, undefined)` 报错及 `postMessage` 异常泄漏 | 已修：`toStandaloneArrayBuffer` + 按 `byteLength > 0` 分支 1/2 参调用 + `try/catch` 清理 |
| I5 | important | `host-sandbox.ts` 默认回退 `readOpfsPreviewResource` 会留着主线程直连与 ~20 KiB 首屏体积，catch 状态码 500 与 503 失配 | 已修：`readPreview` 改为必填，删去 `host-sandbox.ts` 对 `opfs-preview.ts` 的引入，catch 统一返回 `503` |
| M1 | medium | `stat`/`readFileSlice` 缺 `TypeMismatchError` 映射，重试需包住 `getFile+select+arrayBuffer` | 已修：补齐 `TypeMismatchError` → `null`，`retryRead` 包裹整段读取且 `select` 每次重置 `chosenRange` |
| M2 | medium | 保留 `OpfsFsPortOptions.lockRetryDelaysMs` 与 `writeFileIfMissing` 0 字节孤儿清理 | 已修：保留轻量 `OpfsFsPortOptions`，抛错时一律清孤儿 |
| M3 | medium | `attachPort` `disposed` 静默丢弃 `BIN_REQ_SIGNAL`、`runtime-transport.ts` 缺过滤 `BIN_RES_SIGNAL` | 已修：`disposed`/未知 `op` 均回错，忽略列表补 `BIN_RES_SIGNAL` 并刷新活跃态 |
| M4 | medium | 全局 FIFO 下双 `OpfsFsPort` 不再覆盖 `access.getSize() > 0` 分支 | 已修：在 `opfs-sync-worker.ts` 补专项用例 |
| m1 | minor | `opfsProjectDirExists` 判 `stat !== null` 可顺带避开同名普通文件 | 已修 |
| m2 | minor | 同步 `packages/core/README.md` 与验证 `npm run check:bundle` | 已修 |

---

## 7. Code Review 处理记录（Gateway 实现评审）

独立 Gateway Code Reviewer subagent 对 `604d1966..ed3424df` 审查产出 0 Critical / 3 Important / 3 Medium / 3 Minor / 3 Unverified，逐条处理如下：

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| I1 | important | SW `readOpfsPreviewResource` 在 400 / 403 / SDK 快路径前提前读 OPFS 注册表 | 已修：`servePreviewResource` 支持延迟 `resolveVirtualRoot`，仅在 400 / 403 / SDK 之后按需读注册表 |
| I2 | important | `writeOpfsBytesIfEmpty` 的 `createWritable` 回退分支未先判空 | 已修：打开 `createWritable` 前先经 `readOpfsFile` 检查 `size > 0` 返回 `false` |
| I3 | important | 缺 `MessageChannel` 跨 `attachPort` 的 `BIN_REQ_SIGNAL` 契约测试与 `requestBinary` 异常分支测试 | 已修：在 `worker-rpc.browser.test.ts` 与 `runtime-transport.browser.test.ts` 补齐 200 / 304 / export-zip / 未知 `op` / `disposed` / 同步抛错 / `ok: false` / `suspend` / `shutdown` 断言 |
| M1 | medium | `OpfsFsPort.writeFile` 新建文件失败未清理 0 字节孤儿文件 | 已修：`writeFile` 与 `writeBinaryFile` 合并共用 `writeBytesWithCleanup` |
| M2 | medium | `createWritable` 异常路径 `writable.abort()` 未包 `trackOpfsStep` | 已修：全部 3 处改为 `trackOpfsStep(() => writable.abort()).catch(() => {})` |
| M3 | medium | `OpfsFsPort.destroy()` 在父目录已不存在时抛 `NotFoundError` | 已修：捕获父目录 `NotFoundError` 幂等返回 |
| m1 | minor | `copyTree` 报错文案误写 `rename` | 已修：改为 `FsPort copyTree source missing` |
| m2 | minor | `host-sandbox.ts` 对已转移 `res.body` 额外整缓冲 `slice(0)` 拷贝 | 已修：直接转移独占 `ArrayBuffer` |
| m3 | minor | 设计文档 §3.2.3 `readProjectPreviewResource` 命名与实际直接委托 `servePreviewResource` 略有漂移 | 已修：同步 §3.2.3 描述 |
| U1–U3 | unverified | 静态评审未跑命令；iOS Safari 真机表现待回归（已入 `backlog.md`）；`createSyncAccessHandle` 覆写已有文件时 `truncate(0)` 中途 `QuotaExceededError` 属 Safari 同步句柄固有权衡 | 验证全量通过（`verify` + `check:bundle` + Browser E2E 10/10）；真机项与权衡已留档 |
