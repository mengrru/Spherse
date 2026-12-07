# 云同步 DB、Zip 导入导出与统一 JSONL 存储架构调研

- 日期：2026-12-07
- 状态：完成（已对齐方向，后续转入 JSONL 存储底座设计 `docs/dev/infra/2026-12-07-jsonl-session-memory-storage/design.md`）
- 分支：`investigation/cloud-sync-db-and-zip-5f1a`（基线 `9a0074ef`）
- 关联文档：
  - `docs/official/data-conventions.md`
  - `docs/dev/investigation/2026-11-22-storage-inventory/README.md`
  - `docs/dev/investigation/2026-11-22-browser-matrix/README.md`
  - `docs/dev/infra/2026-11-22-storage-port-abstraction/design.md`
  - `docs/dev/investigation/2026-12-06-supabase-auth/README.md`

---

## 0. 已对齐的核心结论

| 维度 | 结论 |
|---|---|
| 权威存储方向 | **放弃双端分裂的 SQLite + IndexedDB，将 `sessions` 与 `memory` 的唯一真相源统一迁移到项目内基于 `FsPort` 的 JSONL 文件**（`sessions/{sessionId}/meta.json` + 滚动不可变 `seq` JSONL chunk；`memory/entries.jsonl` op-log） |
| 存量桌面数据兼容 | Desktop 打开旧项目时对已发布的 `sessions.db`（含 legacy `messages`/`compactions`）与 `memory.db` 执行一次性自动迁移为 JSONL；原 `.db` 文件保留为只读备份防降级丢数据 |
| Browser Zip 导入/导出衔接 | 暂停/丢弃当前跳过 DB 的 browser zip 实现，待 JSONL 存储底座落地后再做 Zip 导入/导出，届时项目目录直接打包/解压即天然携带完整会话与记忆，Desktop ↔ Browser 原生 100% 互通 |
| 云同步架构收敛 | 从「文件同步 + DB 逻辑同步」两套体系收敛为**单一项目文件同步协议**（`services/cloud` Go + Postgres 文件清单/版本 + 对象存储 CAS 存内容） |
| 云端按需唤醒 Runtime 适配 | 适用且成本极优：可按需仅加载目标会话（**注：当前活跃会话仍需全量加载该会话的所有 chunk 以完成 `fold` 投影**，但可跳过项目内其他历史会话与无关大附件）；老 chunk 不可变可命中 CAS 缓存 |
| 未来云端 Trigger 调度 | 真相源保留在 `.spherse/agents/{slug}/triggers/index.yml`；云端仅单拎出**集中调度索引 + 时钟轮询器**（Go + Postgres `scheduled_triggers` 表），到点后按需唤醒对应项目 Runtime 复用现有执行面 |

---

## 1. 现状盘点（基于仓库真实代码）

### 1.1 双端结构化存储不止 `sessions.db`，共两套

| 数据域 | Desktop（Node / `better-sqlite3`） | Browser（SharedWorker / IndexedDB） | 源码证据 |
|---|---|---|---|
| **会话与事件流** | per-agent `.spherse/agents/{slug}/sessions.db`（WAL，附 `-wal`/`-shm`） | per-agent 独立 IDB：`spherse-sessions:{scope}projects/{dirName}/.spherse/agents/{slug}` | `packages/core/src/store/session-port.ts`、`packages/core/src/node/sqlite-session-store.ts`、`packages/core/src/store/idb-session-store.ts` |
| **长期记忆条目** | per-agent `.spherse/agents/{slug}/memory/memory.db`（WAL + FTS5 trigram + 3 triggers，损坏隔离重建） | per-agent 独立 IDB：`spherse-memory:{scope}projects/{dirName}/.spherse/agents/{slug}`（内存 JS 子串检索） | `packages/core/src/store/memory-port.ts`、`packages/core/src/node/sqlite-memory-store.ts`、`packages/core/src/store/idb-memory-store.ts` |

> 注：`memory/core.md`（≤4000 字符）已走 `FsPort` 存在项目文件树内，不属于 DB；`better-sqlite3` 是全仓库**唯一的 native C++ 依赖**（见 `scripts/rebuild-native.mjs`、`packages/core/package.json`）。

### 1.2 表 / Store 结构、ID 策略、可变性与删除语义

| 表 / Store | 主键与 ID 策略 | 写入模式 | 原地修改字段 | 删除语义 | 体积与大字段特征 |
|---|---|---|---|---|---|
| `sessions` | `id`：UUID v4（`crypto.randomUUID()`） | 低频 CRUD | `title`（**重命名不更新 `updated_at`**）、`status`（**归档不更新 `updated_at`**）、`updated_at`（仅追加事件/迁移时更新）、`migrated_at`；SQLite 另预留 `parent_session_id` / `fork_seq` | 软删除：`archiveSession` 置 `status='archived'`，历史事件永不删 | 极小（每条 ~200B） |
| `events` | 复合主键 `(session_id, seq)`；`seq` 从 `0` 严格连续 | **严格 append-only**（10 种事件；compaction / retry / withdraw 均为追加重启点事件） | 无（不可变） | 随 Agent 删除整库移除 | 多模态 base64 在落库前已被 `sanitizer.ts` 剥离，但 `tool/result`、`assistant/message`（thinking / inline `render_card` HTML）单条仍可达数十~数百 KB |
| `messages` / `compactions` | `AUTOINCREMENT` 整数 ID | 已发布桌面旧格式只读遗留表（Browser 建空 store 永不写） | 无 | 首次 restore 时单事务迁移为 `events` 并写 `migrated_at` | 仅作为迁移输入，不进入新格式或云同步协议 |
| `entries`（memory） | `id`：UUID v4 | 可变 CRUD 集合 | `content`（≤2000 字符）、`tags`（JSON 数组 ≤8×24 字符）、`updated_at` | **物理硬删除**（`DELETE FROM entries` / `store.delete(id)`），无 tombstone | 低（每条 ≤2KB，单 Agent 通常几十~几百条） |

### 1.3 应用级 / 本地元数据与敏感边界（不入项目同步）

- **项目 ID 与跨介质引用**：
  - `.spherse/project.yaml` 的 `id` 为 `nanoid(8)`，本地冲突时会被 `BrowserProjectRegistry` / Desktop 原地重生成（`packages/browser/src/worker/registry.ts:349-354`）；云同步项目主键需与本地 `nanoid(8)` 解耦（云端分配稳定 `cloud_project_id` + 绑定 `owner_user_id`）。
  - `events`（DB）引用 `.spherse/attachments/*`、`.spherse/generated-images/*` 与用户文件（FS）；`triggers/index.yml`（FS）引用 `boundSessionId` / `targetSessionId`（DB）。
- **排除在项目同步/默认明文导出之外的数据**：
  - `spherse-model-settings.json` / `model-settings.json` 与 `agents/{slug}/mcp.json`（含明文 API Key / headers / env）；
  - `spherse-registry.json`（Browser OPFS）、`electron-store settings.json`（Desktop）、`localStorage`（`spherse:prefs`、`spherse:last-active-project`、`spherse:tabs`、`spherse:draft:*`，通过 `storage-scope.ts` 区分 `/dev/browser` 与 `/browser`）。

### 1.4 现状结构性欠债

1. **Browser IDB 全量载入内存 + fire-and-forget 写盘**：`IdbSessionStore.open()` / `IdbMemoryStore.open()` 启动时 `getAll()` 全量加载进内存 `Map` 以满足同步 Port 接口；`appendEvents` 逐条 fire-and-forget 写盘，非单事务且不观测 `onabort`/`onerror`（已记入 `docs/dev/backlog.md`）。
2. **Browser IDB 孤儿库泄漏**：库名绑定 OPFS `dirName` 而非逻辑 ID；`AgentsService.delete()` 与 `BrowserProjectRegistry.remove()` 生产代码从未调用 `deleteDatabase`。
3. **`sessions.updated_at` 语义限制**：重命名与归档刻意不更新 `updated_at`，不可直接用作元数据同步的 LWW 时间戳。
4. **Zip 现状**：`parseMarketplaceProjectZip` 在 Browser 侧按正则跳过 `sessions.db*` 与 `memory/memory.db*`（`packages/browser/src/worker/registry.ts:29-30`）；`parseSingleRootZip` 将全部解压字节驻留内存数组。

---

## 2. 云同步与 Zip 中 DB 处理方案对比

### 2.1 三类架构路线对比

| 维度 | 方案 A：基于 Port 的逻辑层增量同步（双端仍用 SQLite / IDB） | 方案 B：权威数据文件化（**分 chunk JSONL 入 `.spherse/`**，全端统一走 `FsPort`） | 方案 C：Browser 换 SQLite WASM / 整库同步 / 现成 Sync 引擎（ElectricSQL / PowerSync / cr-sqlite） |
|---|---|---|---|
| **存储引擎数量** | 2 套（Desktop SQLite + Browser IDB）+ 同步 outbox/tombstone | **1 套**（全端统一基于 `FsPort` 的纯 TS 实现） | 2 套（Native SQLite + WASM SQLite）或重度绑死外部 SDK |
| **云同步形态** | 2 套协议（文件 CAS 同步 + DB 逻辑增量同步）+ 跨介质顺序协调 | **1 套协议**（纯项目文件树同步：Postgres 文件清单 + 对象存储 CAS） | 整库 `.db` 同步必整库冲突不可用；Sync 引擎仅管 DB 不管 OPFS 文件，系统割裂 |
| **Zip 导入/导出** | 需额外维护中立 Portable Bundle（Z1）+ 可选 `sql.js` 只读兜底桌面裸 `.db`（Z2，且受 WAL 限制） | **复杂度归零**：直接打包/解压项目目录即 100% 跨端互通，Git/手工拷贝天然友好 | 与 Zip 割裂 |
| **Browser 物理约束** | SharedWorker 内 IDB 随机写好，但需改造全量 `getAll()` 与单事务耐久性 | 不分 chunk 时 OPFS `createWritable({ keepExistingData: true })` 有整文件 CoW 写放大；**按 ~1MB 分 chunk 后写放大被硬封顶**，且老 chunk 不可变 | SharedWorker 无 `createSyncAccessHandle`，SQLite WASM SAHPool 需嵌套 DedicatedWorker + 体积增加 500KB~1MB；cr-sqlite 需 Electron native 扩展 |
| **冲突合并语义** | 需在 DB 协议层手写 CAS + Fork + Memory Tombstone | 一会话一目录，不同会话零冲突；同会话活跃 chunk 冲突直接 Fork 为新会话（老 chunk CAS 秒去重）；`memory/entries.jsonl` op-log 按 `opId` 并集去重即可无损合并 | 整库冲突无法合并；CRDT 交错合并会破坏强有序对话上下文 |
| **存量桌面迁移** | 零迁移 | 需一次性自动将已发布的 `sessions.db` / `memory.db` 迁移为 JSONL | 中~高 |
| **Native 依赖** | 永久保留 `better-sqlite3` 与 Electron native rebuild | 迁移过渡后有望彻底清除全仓库唯一 native 依赖 | 保留或增加 native 扩展 |

### 2.2 收敛决策：为什么选「方案 B + 分 chunk JSONL」

初始评估曾担心方案 B 存在「OPFS CoW 写放大」「云同步长文件重传」「冷启动扫文件慢」三项短板；但在引入 **「每会话独立目录 + `meta.json` 分离 + 1MB 滚动不可变 `seq` JSONL chunk + `memory/entries.jsonl` op-log」** 后，这三项短板全部被极简结构化解：

```text
.spherse/agents/{agent-slug}/
├── sessions/
│   └── {sessionId}/
│       ├── meta.json             # ~200B：列表元数据（冷启动列侧栏仅读此小文件，与正文修改解耦）
│       ├── 00000000.jsonl        # 起始 seq 定宽命名，达到软阈值（默认 1MB）封口不可变
│       └── 00000342.jsonl        # 当前活跃 chunk（仅此文件被追加写入与同步）
└── memory/
    └── entries.jsonl             # append-only op-log（upsert/delete，天然带 tombstone 与可合并性）
```

关键收益：
1. **写放大与同步带宽双封顶**：普通 50 轮会话（~0.3–1MB）仍只有 1 个文件；长会话按 **1MB 软上限**（单条事件及单次 `appendBatch` 绝不拆跨 chunk）滚动切分，OPFS 单次 CoW 写入封顶 1MB（几 ms 级），云同步老 chunk 封口永不重传，活跃 chunk gzip 后通常仅 ~150–200KB，普通文件同步协议即可获得准增量效果。
2. **冷启动列表快且解耦**：列 200 个会话仅需读 200 个 ~200B 的 `meta.json`（总计 ~40KB），不触碰任何 `.jsonl` 正文；改标题/归档改 `meta.json`，与发消息追加 chunk 互不冲突。
3. **定位快速**：按起始 `seq` 定宽命名，字典序严格等于事件序，仅凭文件名即可二分定位 `readEventsAfter(sinceSeq)` 所在 chunk。
4. **Zip 与云同步彻底大一统**：暂停当前无 DB 的 browser zip 线，等 JSONL 底座完成后，Zip 导入/导出直接打包/解压项目文件树（仅排除敏感 `mcp.json` 与纯本地缓存），无需额外 bundle 格式或 `sql.js`。

---

## 3. 长期演进校验：按需唤醒云端 Runtime 与集中 Trigger

### 3.1 Scale-to-Zero（按需唤醒）云端 Agent Runtime

- **完全适用，且比 SQLite 方案成本更低**：
  - 沉默用户 = 0 个常驻 Runtime 进程 + 廉价对象存储（R2/S3/Supabase Storage）+ 极轻的 Postgres 文件清单表；
  - 唤醒临时 Worker 跑某一个会话时，按需只拉取该项目配置、目标 Agent 配置与**当前这 1 个会话**的文件，**无需下载项目里其他历史会话、其他 Agent 数据和未被引用的大附件**；
  - **准确边界（已纠正）**：对于**当前活跃会话本身**，在现有 `SessionEventLog.open` + `fold`（`deriveMessageEntries`）语义下，**必须全量加载该会话的全部 chunk** 才能完成 `seq` 连续性校验与 `compaction/applied` / `turn/retried` / `turn/withdrawn` 投影（老 chunk 不可变，可并发拉取并命中宿主机 CAS 缓存；未来若需针对超长会话跳过更早 chunk，须显式把 compaction 锚点记入 `meta.json` 并放宽局部打开语义，属可选优化）。
  - 并发保护：通过 `services/cloud` + Postgres 的项目/会话短租约（Lease）保证同一时刻云端单写者，写回走 CAS 文件版本提交。

### 3.2 云端集中 Trigger 调度

- **采用「调度面集中、执行面复用」的清晰拆分**：
  - **真相源不变**：触发器定义留在 `.spherse/agents/{slug}/triggers/index.yml`；
  - **集中调度面（Go `services/cloud` + Postgres）**：文件同步收到 `*/triggers/index.yml` 变更时，将 `enabled: true` 的触发器投影到 Postgres `cloud.scheduled_triggers` 表（含 `cron`、`timezone`、`next_fire_at`、`locked_until`），由 Go 常驻轻协程用 `FOR UPDATE SKIP LOCKED` 统一轮询，不唤醒休眠项目；
  - **执行面复用 core**：到点后按需唤醒对应项目 Runtime（禁用其进程内 `TimerService` 防重入），直接调现成 `triggers.runNow` / `onUserEvent`，执行后 flush 文件回对象存储并休眠；
  - **前置细节**：未来启用云端托管时，本地客户端对云托管项目关闭本地 `TimerService` 防双端重复触发；并在 `TriggerEntry` 预留可选 `timeZone` 字段避免 UTC 偏移。

---

## 4. 下一步

进入基础设施设计阶段：编写 `docs/dev/infra/2026-12-07-jsonl-session-memory-storage/design.md`，覆盖 JSONL 物理布局、异步 Port 契约演进、`SessionEventLog` / `MemoryService` 适配、访问控制更新、存量 Desktop `sessions.db` / `memory.db` 一次性迁移机制、Browser 侧 IDB 移除与清理边界、以及测试与验证策略。
