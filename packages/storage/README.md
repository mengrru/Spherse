# `@spherse/storage`

零运行时依赖的跨平台存储契约与后端驱动包，位于 monorepo DAG 最底层（不依赖 `@spherse/core` 或 `cordis`）。

## 入口与职责

| 子路径 | 导出内容 | 消费方 |
|---|---|---|
| `.` | `FsPort` 接口及配套类型（`FsEntry` / `FsStat` / `FsWatchEvent` / `FsPortCapabilities` / `FsAppendOptions`）、`isMissingFileError`、`ConflictError` | `@spherse/core` 及任意存储适配层 |
| `./opfs` | 浏览器 OPFS 驱动与 `OpfsFsPort`（含 `readFileSlice` 与 `destroy`）及切片类型（`OpfsFsPortOptions` / `OpfsFileSliceResult` / `OpfsSliceSelector`） | `@spherse/browser`（经 Worker 网关与 `createStoragePlugin` 接入 `@spherse/core`） |

## 守则

- **零依赖 & browser-safe**：生产源码不得引入 `node:*`、`cordis` 或 `@spherse/*`（由根 `eslint.config.js` 静态 + 动态规则强制守卫）。
- **OPFS 单队列串行（`OpfsDriver`）**：进程内所有 OPFS 读写、切片与目录遍历统一经单一 FIFO `enqueueOpfs` 串行；队列内辅助函数严禁递归重入公共入队方法；`watch` 回调必须在队列释锁之后派发。
- **SyncAccessHandle 优先与确定性关闭**：DedicatedWorker 下优先使用 `createSyncAccessHandle()`，同步 `flush()` 并在 `finally` 内关闭句柄（且关闭先于任何错误清理 `removeEntry`）；缺失时降级 `createWritable()` 并在错误路径 `abort()`。
- **瞬态锁重试与句柄自愈**：读路径对 `NoModificationAllowedError` / `NotReadableError`、写删路径对 `NoModificationAllowedError` 做有界退避重试；遇 `InvalidStateError` / `UnknownError` 清空缓存 root 句柄并在当前操作内做单次透明重试。

## 命令

```bash
npm run build --workspace=packages/storage
npm run typecheck --workspace=packages/storage
npm test -- --filter=@spherse/storage
```
