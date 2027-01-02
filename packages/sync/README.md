# `@spherse/sync`

Browser-safe 空间云同步引擎，供 `@spherse/browser`（DedicatedWorker + OPFS）与未来 `@spherse/desktop`（Node + `NodeFsPort`）复用。

## 包边界与守则

- **零 Node 依赖**：全包 browser-safe，仅依赖 WebCrypto `crypto.subtle`、标准 `fetch`、`@spherse/storage`、`@spherse/core` 与 `@spherse/contracts`（ESLint 强制禁止 `node:*`、`@spherse/{core,storage}/node` 与直接 import `cordis`）。
- **状态隔离**：本地基线通过 `SyncStateStore` 端口持久化于宿主私有目录，严禁落盘至空间目录 `.spherse/` 内。
- **路径与安全不变量**：`classifySyncPath` 对 `.spherse/**` 执行默认拒绝白名单并与 `services/cloud/internal/sync/path.go` 保持同构；所有拉取落盘前校验 `SHA-256` 并在 `PathMutex` 锁内二次复核本地哈希防 TOCTOU 覆盖。
- **测试入口**：`./testing` 导出 `MemoryFsPort`、`MemorySyncStateStore` 与 `FakeCloudSyncServer`，用于跨包确定性与压力测试，不进入生产打包。
