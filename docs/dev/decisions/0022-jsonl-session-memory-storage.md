# ADR-0022：统一分 Chunk JSONL 会话与记忆存储（清退运行时 SQLite 与 IndexedDB）

- 状态：accepted
- 日期：2026-12-07
- 影响：`packages/core`（`JsonlSessionStore`、`JsonlMemoryStore`、异步 `SessionStorePort`/`MemoryStorePort`、`SessionEventLog` 双路径、`node/sqlite-migrator.ts`）、`packages/rpc`、`packages/browser`、`packages/desktop`、`.github/workflows/`

## 背景

此前 Desktop 端将 sessions 与 memory 分别存入 SQLite（`better-sqlite3`：`sessions.db` / `memory.db`），Browser 本地版存入 IndexedDB（`IdbSessionStore` / `IdbMemoryStore`），配套 `lazy-stores`、`store-barrier`、`idb-util` 与 native rebuild 流水线。两套异构引擎在规划云同步、zip 项目导出/导入互通及未来按需唤醒的云端无状态 Runtime 时暴露出根本摩擦：SQLite 二进制文件无法文件级合并或被 Browser 无痛读取，IDB 位于项目文件树外且存在多标签 `blocked`/`versionchange` 复杂性，桌面发版受 `better-sqlite3` 原生编译绑定 Electron ABI 拖累。

## 决策

- **权威数据全部文件化入 `.spherse/`**：Desktop 与 Browser 运行时统一改为纯 `FsPort` 驱动的分 Chunk JSONL：
  - 会话：`.spherse/agents/{slug}/sessions/{sessionId}/meta.json` + 1 MiB UTF-8 滚动不可变 `seq` 分片（`00000000.jsonl`…），末尾半行撕裂在读时自动截断修复，中间行损坏强失败；
  - 长期记忆：`.spherse/agents/{slug}/memory/entries.jsonl`（append-only op-log，带 `opId` 去重、单调时间戳、tombstone 90 天保留与双阈值异步 compaction），与 `core.md` 共存。
- **Port 全异步 + `SessionEventLog` 双路径**：`SessionStorePort` 与 `MemoryStorePort` 升级为纯异步接口；`SessionEventLog` 区分事务型 `appendAndFlush`/`appendBatchAndFlush`（用户消息、turn/start、control gate、retry/withdraw/compaction 等，失败不改内存）与流式同步 `append`/`appendBatch`（assistant/toolResult/turn/end，落盘异步串行，失败经 `onPersistError` 触发 abort 并在结算后驱逐分叉 runner），并以共享 `seqCursor` 保证双路径交错时 `seq` 严格连续。
- **清退运行时 SQLite / IDB 与 `better-sqlite3`**：删除 `SqliteSessionStore`/`SqliteMemoryStore`/`IdbSessionStore`/`IdbMemoryStore`/`idb-util`/`lazy-stores`/`store-barrier` 与 `scripts/rebuild-native.mjs`；Desktop 打开存量项目前通过 Node 22 内置 `node:sqlite`（`node/sqlite-migrator.ts` 按需动态 `import`）一次性原子迁移旧 `sessions.db` / `memory.db` 为 JSONL（旧 `.db` 文件保留只读不删，失败 `sessions.db` 强报错、`memory.db` 隔离兜底）。

## 后果

- 正：Desktop / Browser / 未来云端 Runtime 共享同一套权威文件格式与 `Jsonl*Store` 实现，项目目录自包含、天然可 zip 导入导出与面向文件级增量云同步；Electron 零 native 依赖、打包与 CI 不再做原生重编；Browser 移除整套 IDB 锁/屏障状态机。
- 负：全量消息搜索与长期记忆搜索改为应用层扫描/内存过滤（对个人单项目规模充分，若未来单项目超万会话可在本地叠可重建查询索引）；存量 Desktop `.db` 迁移依赖 Node 22+ `node:sqlite`。

## 原始记录

- `docs/dev/investigation/2026-12-07-cloud-sync-db-and-zip/README.md`、`docs/dev/infra/2026-12-07-jsonl-session-memory-storage/design.md`、`docs/dev/infra/2026-12-07-jsonl-session-memory-storage/plan.md`
