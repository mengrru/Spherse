# ADR-0024: 独立存储包 `@spherse/storage` 与浏览器单一 OPFS 网关

- **状态**：accepted
- **日期**：2026-12-21
- **影响**：`packages/storage`、`packages/core`、`packages/browser`

## 背景

`OpfsFsPort` 原内置于 `@spherse/core/src/store/`，但全仓库仅 `packages/browser` 使用；同时浏览器端在 Worker（`OpfsFsPort`、`opfs-json.ts`、`registry.ts`）与主线程（`host-sandbox.ts`、`project-export.ts`）存在 5 处分散 OPFS 实现，`DataStore` 在非原子重命名后端上仍走 `tmp + rename` 整树复制。

## 决策

1. 新增零运行时依赖的底层包 `@spherse/storage`（位于 DAG 中 `@spherse/core` 之前）：根入口导出 `FsPort` 契约、`isMissingFileError` 与 `ConflictError`；`./opfs` 导出基于进程级单 FIFO 队列 `OpfsDriver` 的 `OpfsFsPort`（优先 `createSyncAccessHandle`、瞬态锁退避重试、失效 root 句柄透明单次自愈、队列释锁后派发 `watch`、`readFileSlice`）。
2. `@spherse/core` 依赖 `@spherse/storage` 并 re-export `FsPort` / `ConflictError`，移除内置 `OpfsFsPort`，经 `createStoragePlugin` 将存储后端作为 Cordis 插件挂载到 `openProject`；`DataStore` 按 `fsPort.capabilities.atomicRename` 决定是否直写。
3. `@spherse/browser` 将 Worker 侧 `opfs-json` / `registry` 与主线程沙盒 HTML 预览 / ZIP 导出全部收口到 Worker 单一 OPFS 网关（二进制 Transferable 通道，零改动 Worker 锁与生命周期）；主站 `sw/index.ts` 只读非文档子资源暂保持现状。

## 后果

- `@spherse/core` 回归纯粹的 Agent 运行时，不再耦合浏览器 OPFS 细节；`NodeFsPort` 保持在 `@spherse/core/node` 不变，留作后续独立步骤迁移至 `@spherse/storage/node`。
- 主线程不再直接访问 OPFS，浏览器预览与导出与聊天流式写入共用同一 FIFO 通道，无跨线程锁竞争。

## 原始记录

- `docs/dev/infra/2026-12-21-storage-package-opfs-gateway/design.md`
