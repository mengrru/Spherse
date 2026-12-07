# Plan: 统一分 Chunk JSONL 会话与记忆存储

- 关联设计：`docs/dev/infra/2026-12-07-jsonl-session-memory-storage/design.md`
- 分支：`investigation/cloud-sync-db-and-zip-5f1a`

## Phase 1：纯存储层 + `OpfsFsPort` 加固 + 路径保护

- [x] 1.1 在 `packages/core/src/errors.ts` 新增 `StoreClosedError`（经 `.` 与 `/errors` 导出）
- [x] 1.2 升级 `packages/core/src/store/session-port.ts` 与 `memory-port.ts` 为全异步接口（移除 legacy 方法与 `ready?`；`DB_FILE` → `ENTRIES_FILE = "entries.jsonl"`）
- [x] 1.3 加固 `packages/core/src/store/opfs-fs-port.ts` 所有 `createWritable()` 异常 `abort()` 防锁死
- [x] 1.4 扩展 `packages/core/src/services/access/path-category.ts` 的 `PATH_PATTERNS` 支持数组模式，将 `agentSessions` 扩展覆盖 `sessions/**`、`sessions.migrating/**`、`sessions.db*`，更新 `access-policy` 单测
- [x] 1.5 实现 `packages/core/src/store/jsonl-session-store.ts`（`meta.json` 原子写、1 MiB UTF-8 滚动不可变 `seq` chunk、二分定位 `readEventsAfter`、per-session 串行队列、锁内二次确认尾部半行截断修复、中间损坏强失败、`searchMessages`、`close()` 排空与 `StoreClosedError`）
- [x] 1.6 实现 `packages/core/src/store/jsonl-memory-store.ts`（`entries.jsonl` op-log、单调时间戳、插入序 `order`、tombstone `{ deletedAt, opId }`、compaction 阈值与失败降级、空格拼接 tags 检索、`close()` 排空 `entriesWriteChain` + `coreWriteChain`）
- [x] 1.7 编写/迁移 `JsonlSessionStore` 与 `JsonlMemoryStore` 契约与不变量单测（Node + OPFS 双跑）

## Phase 2：Core 服务、`SessionEventLog` 与 `SessionControlBus` 异步化

- [x] 2.1 改造 `packages/core/src/services/sessions/event-log.ts`：分离事务型 `appendAndFlush`/`appendBatchAndFlush` 与流式同步 `append`/`appendBatch`，支持 `flush()`、`onPersistError` 与写错误短路
- [x] 2.2 改造 `packages/core/src/services/session/control-bus.ts`、`turn-events.ts`、`turn-runner.ts`、`session-runner.ts`、`events.ts`、`compaction/transform.ts`：审批/问答走 `appendAndFlush` 保持落盘失败拦截；`prompt()`/`continue()` 在 `try/finally` 中 `flush()`；`onPersistError` 触发 `abort()` 并在结算后由 `SessionsService` 驱逐分叉 runner
- [x] 2.3 改造 `packages/core/src/store/agent-store.ts`、`services/agents/agents-service.ts`、`plugins/memory/memory-service.ts`、`plugins/memory/tools/memory-{save,recall,delete}.ts`、`plugins/trigger/executor.ts`：全线异步 `close()` 排空，`AgentsService.delete` 先 `await store.close()` 再 `rm`，经 `ctx.sessionStore` 注入 `AgentStore`
- [x] 2.4 改造 `packages/core/src/services/sessions/sessions-service.ts`（全异步 API、删 legacy 分支、改 `StoreClosedError`、修 `derivedHistoryEntries` 缓存竞态、新增 `getActiveSessionEvents`）与 `services/sessions/search.ts`（删 `escapeLikePattern`）
- [x] 2.5 更新 `packages/core/src/store/storage-port.ts`、`host/platform-storage.ts`、`host/open-project.ts`：入口统一补齐默认 JSONL 工厂

## Phase 3：RPC / Server / Browser 适配与 IDB / SQLite 运行态清理

- [x] 3.1 适配 `packages/rpc/src/methods/{sessions,debug,chat}-group.ts`、`chat/chat-replay.ts`、`chat/chat-channel.ts`（活跃会话同步重放零缝隙 + `null` 窗口立即 `close("runtime-closed")` 抛 `ChannelClosedError` + `resolveControlRequest` 异步化）
- [x] 3.2 清理 `packages/browser/src/worker/`：删 `lazy-stores.ts`、`store-barrier.ts`，更新 `registry.ts`（保留 `load()` 预打开循环）与 `rpc-app.ts`（删 `storesReady` 屏障）
- [x] 3.3 删除 core 中 `idb-session-store.ts`、`idb-memory-store.ts`、`idb-util.ts`、`sqlite-session-store.ts`、`sqlite-memory-store.ts`、`legacy-migrate.ts`，更新 `node/platform-storage.ts`、`index.ts`、`node/index.ts` 与 `exports.test.ts`
- [x] 3.4 迁移并修复 `core`、`rpc`、`server`、`browser`、`desktop` 全部受影响单测与跨层契约测试

## Phase 4：Desktop 存量 `.db` 迁移器 + 清退 `better-sqlite3`

- [x] 4.1 实现 `packages/core/src/node/sqlite-migrator.ts`（按需动态 `import("node:sqlite")`、`sqlite_master` 探测历史表/列、`profile.md` 缺 `id` 回写对齐、legacy `messages`/`compactions` 转换、WAL checkpoint 与 `SQLITE_READONLY` 降级、原子 `rename` 切换、`sessions.db` fail-fast、`memory.db` 损坏隔离）并接入 `createProject()`
- [x] 4.2 编写 `sqlite-migrator.test.ts` 全量场景单测
- [x] 4.3 移除 `better-sqlite3`、`@types/better-sqlite3`、`scripts/rebuild-native.mjs`、CI rebuild 步骤、更新 `package.json`（根 & desktop，保留 `predist: electron-vite build`）、`electron.vite.config.ts`（追加 `/^node:/` external）、`quit-handlers.ts` 注释、`package-lock.json`
- [x] 4.4 更新 `packages/desktop/e2e/helpers/chat-history.ts`（默认写 JSONL 夹具，另保留 SQLite 迁移测试夹具）并新增旧 `.db` 自动迁移 E2E 用例

## Phase 5：全量验证、Code Review 与文档同步

- [x] 5.1 运行 `npm run verify`（lint + build + typecheck + 全包单测含 browser Vitest + i18n）
- [x] 5.2 运行受影响的 Desktop E2E、`packaged-smoke`（验证打包 Electron 内 `node:sqlite` 迁移）与 Browser Playwright E2E
- [x] 5.3 Commit 并加载 `code-review` skill 派 subagent 审查实现，处理反馈追加 commit
- [x] 5.4 加载 `doc-sync` skill 同步 `docs/official/`、`packages/core/README.md`、新增 ADR、清理 `docs/dev/backlog.md` 3 条 IDB 项，勾选完成 `plan.md`
