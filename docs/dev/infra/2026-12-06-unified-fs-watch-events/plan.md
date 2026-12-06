# Implementation Plan: 统一文件变更事件

- 设计文档：`docs/dev/infra/2026-12-06-unified-fs-watch-events/design.md`
- 日期：2026-12-06

## Tasks

- [x] **Task 1：安装依赖与确认基线**
  - 在当前 worktree 执行 `npm install` 并确认 `packages/core` 基线可运行。

- [x] **Task 2：`packages/core` — `OpfsFsPort.watch` 与 `NodeFsPort.watch` 修复**
  - `packages/core/src/store/opfs-fs-port.ts`：
    - `capabilities.watch = true`；`assertRelInside` 统一 `\` → `/` 并拒绝 `/^[a-zA-Z]:/`；空文件路径守卫。
    - 实现 `watch(relPath, onChange)`、`emitWatch`（回调异常隔离）、`destroy()` 清空 watchers。
    - 抽取 `ensureDir(segments)` 与内部写原语（`writeTextInternal`/`writeBinaryInternal`/`rmInternal`/`copyTreeInternal`），按设计 §3.1.3 派发新建祖先目录 `add` 与目标事件，目录操作顶层收敛，`unlink`/`rm` 缺父目录幂等，`rename`/`copyTree` 防自移/自拷贝到子孙。
  - `packages/core/src/node/node-fs-port.ts`：
    - 修复子目录 `watch(rel, cb)` 的 `scan(absRoot, rootPrefix)` 前缀错位（C1）。
    - 分离 `fs.stat`（仅 `isMissingFileError` 判 `unlink`）与 `onChange` 独立 `try/catch`（C4）。
    - 绑定 `watcher.on("error", stop)` 与幂等 `stop()`、`closed` 守卫覆盖 `scan()` 与 `stat` 回调、逃逸路径与 `path.isAbsolute` 守卫、目录 `unlink` 清理 `seen` 子条目。
  - 测试：
    - 扩充 `packages/core/src/__tests__/store/fs-port-contracts.ts`（双端可移植 watch 契约）。
    - 扩充 `packages/core/src/__tests__/store/fs-port.contract.browser.test.ts`（OPFS 精确确定性事件序列与边界）。
    - 扩充 `packages/core/src/__tests__/node/fs-port.contract.test.ts`（`NodeFsPort.watch` error / closed / 目录重建）。

- [x] **Task 3：`packages/core` — `ProjectService` Cordis 事件 `fs/changed`**
  - 新增 `packages/core/src/services/project/events.ts`（`declare module "cordis"` 声明 `"fs/changed"`）。
  - 更新 `packages/core/src/services/project/project-service.ts`：
    - 顶部 `import "./events.js"`，经 `../../cordis.js` 导入 `symbols`。
    - 在 `[Service.init]()` 挂载 `internal/listener` + `symbols.isolate` 懒启停监听，实现 `startFsWatch` / `stopFsWatch` / `dispatchFsChange` / `close` 清理。
  - 测试：
    - `packages/core/src/__tests__/cordis/rc14-semantics.test.ts` 新增 `internal/listener` + `symbols.isolate` 探针。
    - `packages/core/src/__tests__/host/project-service.test.ts` 与 `project-service.browser.test.ts` 补 `ctx.on("fs/changed", ...)` 全覆盖用例。

- [x] **Task 4：`packages/rpc` — 共享 `busFsWatchChannel`**
  - 新增 `packages/rpc/src/bus/fs-watch-channel.ts`（`inject: ["project"]`，订阅 `ctx.on("fs/changed")`，统一归一化 `\` → `/`，过滤 `WATCHED_CATEGORIES` + `.git`/`node_modules`/`*.spdata.tmp`，词汇映射，异常映 `RpcAppError(100)`）。
  - 更新 `packages/rpc/src/bus/index.ts` 导出 `busFsWatchChannel`。
  - 测试：
    - 更新 `packages/rpc/src/__tests__/exports.test.ts` 快照。
    - 更新 `packages/rpc/src/__tests__/bus-channels.test.ts`（`ALL_CHANNELS` + 专项 `busFsWatchChannel` 契约测试）。

- [x] **Task 5：`packages/server` 与 `packages/browser` 组合根接入与清理**
  - `packages/server`：
    - 更新 `src/rpc/groups.ts` 换用 `busFsWatchChannel`，移除 `FsWatchChannelConfig` 与 `fsWatch`。
    - 删除 `src/bus/fs-watcher.ts`（及空目录 `src/bus/`）、`src/rpc/fs-watch-channel.ts`、`src/__tests__/fs-watcher.test.ts`。
    - 更新 `src/__tests__/rpc-channels.test.ts` 与 `src/__tests__/rpc-method-map.test.ts`。
  - `packages/browser`：
    - 更新 `src/worker/rpc-app.ts`：`PROJECT_CHANNELS` 加入 `busFsWatchChannel`。
    - 更新 `src/__tests__/worker-rpc.browser.test.ts`：更新通道清单与不支持通道断言，新增真实 OPFS `fs-watch` 端到端与多 Port（多 Tab）广播/清理测试。

- [x] **Task 6：全量验证（`npm run verify` + 受影响 E2E）**
  - 运行 `npm run verify`（lint + build + typecheck + 全部 unit/browser 测试 + i18n check）。
  - 按影响面选跑相关 Desktop E2E（如 `file-tree.spec.ts`、`ui-sdk-bridge.spec.ts`）。

- [x] **Task 7：Commit + Code Review + 反馈处理**
  - 提交代码，加载 `code-review` skill 派 subagent 审查，分级处理反馈并追加 commit。

- [x] **Task 8：Doc Sync（按 `doc-sync` skill 逐项同步文档）**
  - 更新 `docs/official/architecture/{core,capabilities,server,desktop,frontend}.md`、`docs/official/project-structure.md`、`packages/{core,rpc,server}/README.md`。
  - 复跑 `npm run verify` 确认最终全绿并同步状态给 `t4`。
