# Design: 统一分 Chunk JSONL 会话与记忆存储（移除运行态 SQLite / IndexedDB）

- 日期：2026-12-07
- 状态：reviewed（6C / 6I / 5M / 4m 已全部处理，见文末 Review 处理记录）
- 分支：`investigation/cloud-sync-db-and-zip-5f1a`（基线 `9a0074ef`）
- 关联：
  - 调研结论：`docs/dev/investigation/2026-12-07-cloud-sync-db-and-zip/README.md`
  - 历史存储抽象：`docs/dev/infra/2026-11-22-storage-port-abstraction/design.md`（将被本设计对应 ADR 演进/部分取代）
  - 数据约定：`docs/official/data-conventions.md`
  - 浏览器兼容矩阵：`docs/dev/investigation/2026-11-22-browser-matrix/README.md`

---

## 1. 背景、目标与非目标

### 1.1 现状问题

1. **双端存储引擎分裂**：Desktop 用 `better-sqlite3`（`.spherse/agents/{slug}/sessions.db`、`memory/memory.db`），Browser 用 IndexedDB（`spherse-sessions:*`、`spherse-memory:*`）。两者各自维护一套完整实现、外加 Browser 专属的 `LazySessionStore` / `LazyMemoryStore` / `StoreLoadTracker` / `storesReady` / `idb-util`。
2. **云同步与 Zip 导入/导出被 DB 割裂**：
   - SQLite 二进制页与 WAL 无法直接做跨端合并或导入 Browser（`BrowserProjectRegistry.installFromZip` 目前只能正则跳过 `sessions.db*` 与 `memory.db*`）；
   - Browser IDB 脱离 OPFS 项目树之外，导致 Zip 导出看不到会话/记忆，且云同步被迫设计「文件同步 + DB 逻辑增量同步」两套独立协议与跨介质一致性协调。
3. **Browser IDB 既有缺陷**：启动全量 `getAll()` 进内存（随对话增长易撞 `STORE_WARMUP_BUDGET_MS=5s`）、写盘 fire-and-forget 不观测错误（`backlog.md`）、Agent/项目删除从未调用 `deleteDatabase` 导致孤儿库泄漏、`versionchange` / `blocked` 不可恢复（`backlog.md`）。
4. **全仓库唯一 Native 依赖负担**：`better-sqlite3` 是整个 monorepo 唯一的 C++ native 模块，迫使开发、E2E、CI 与打包全程维护 `scripts/rebuild-native.mjs`（Electron ABI 与 Node ABI 反复切换重建）。实测 Electron `41.10.7` 与 Node `22.19+` 均已原生内置 `node:sqlite`（`DatabaseSync`），一次性旧库迁移不再需要 `better-sqlite3`。

### 1.2 目标

1. **存储真相源大一统**：将 `sessions` 与 `memory` 条目统一迁移到项目内基于 `FsPort` 的纯文本 JSONL 文件，Desktop（`NodeFsPort`）与 Browser（`OpfsFsPort`）运行**完全同一份核心存储实现**（`JsonlSessionStore`、`JsonlMemoryStore`）。
2. **分 Chunk 滚动不可变设计**：Session 事件日志拆分为 `meta.json` + 按起始 `seq` 定宽命名的 1 MiB 软上限滚动 JSONL chunk，封顶 Browser OPFS CoW 写放大、封顶未来云同步单次传输体积、解耦侧栏列表与正文读取、保留全部既有 `SessionEventLog` 硬不变量。
3. **Memory Op-Log 设计**：长期记忆落盘为 `memory/entries.jsonl`（append-only `upsert`/`delete` op-log），天然自带删除 tombstone 与可合并性，配可控自动 compaction。
4. **Desktop 已发布数据无损自动迁移**：Node 侧打开旧项目时自动将已发布的 `sessions.db`（含更早 `messages`/`compactions` legacy 表及缺失表/列的历史 schema）与 `memory/memory.db` 原子迁移为 JSONL；原 `.db` 逻辑数据保留为单文件降级备份。
5. **彻底清理运行态 SQLite / IDB 与 Native Rebuild**：删除 `IdbSessionStore` / `IdbMemoryStore` / `idb-util` / `Lazy*Store` / `StoreLoadTracker`、`SqliteSessionStore` / `SqliteMemoryStore`、运行态 `legacy-migrate` 分支；改由按需动态 `import("node:sqlite")` 承担 Node 侧一次性迁移，并移除 `better-sqlite3` 与 `scripts/rebuild-native.mjs`。
6. **外部契约零破坏**：`@spherse/contracts` RPC / WS wire 协议、前端 `packages/app` UI 行为与交互语义零变化。

### 1.3 非目标

- **不做 Browser 既有 IndexedDB 数据迁移**：核查最新 release `v0.6.2` 的 `package.json`，`packages/browser` 尚未正式发布；按仓库红线「持久化格式兼容只针对已发布数据」，Browser 直接切换至 JSONL、不留 IDB 兼容分支。
- **本设计不实现云同步协议或 Zip 导入/导出功能**：仅为其奠定统一的文件化存储底座与必要元字段（`titleUpdatedAt`、`statusUpdatedAt`、`parentSessionId`、`forkSeq`、memory tombstone）。
- **不做按 `compaction` 锚点局部跳过早期 chunk 的 `SessionEventLog` 改造**：当前会话打开仍按既有语义全量加载该会话的所有 chunk 以保证 `seq` 连续校验、`fold` 投影与 `currentEvents` 完整；跳过更早 chunk 留作未来超长会话的可选优化。
- **不引入独立的持久化本地索引数据库**：`meta.json` 与正文分离已将冷启动列表扫描压至极低（~200B/会话），优先保持零额外索引层的极简结构；未来单 Agent 超过千级会话时再评估纯缓存层。

---

## 2. 决策汇总

| 编号 | 决策 | 依据 |
|---|---|---|
| D-JSONL-1 | **Session 采用「每会话子目录 + `meta.json` + 1 MiB 软上限 `seq` JSONL chunk」** | 封顶 OPFS CoW 写放大与云同步单次重传（gzip 后 ~150–200KB）；`meta.json` 分离让侧栏列表不触碰正文、改标题/归档与发消息互不冲突；按起始 `seq` 定宽命名支持不读文件即二分定位 `seq` 所在 chunk |
| D-JSONL-2 | **单条事件与单次 `appendEvents` 批次绝不拆跨 chunk；老 chunk 封口后永不修改** | 保持单批写入只落单一文件；老 chunk 不可变使其在云同步 CAS 与按需拉取中可永久缓存 |
| D-JSONL-3 | **崩溃半行恢复仅限「最后一个 chunk 的最后一行」，且须在 per-session 写锁内二次确认后重写截断；中间行/历史 chunk 损坏仍严格抛错** | 兼容 `fastShutdownForUpdate`（`app.exit(0)`）与意外断电导致的尾部半行撕裂，写锁内清理防止并发覆写或后续 `appendFile` 黏连污染新事件；同时守住历史完整性 |
| D-JSONL-4 | **Memory 采用单文件 `memory/entries.jsonl` append-only op-log（`upsert` / `delete`）+ 阈值触发 compaction（保留 90 天 tombstone）** | 天然自带删除墓碑与基于 `opId` 去重的无损文件合并能力；通过单调时间戳与插入序 `order` 100% 保持同毫秒更新与 `list()` 排序语义 |
| D-JSONL-5 | **`SessionStorePort` 与 `MemoryStorePort` 升级为全异步接口（含 `close(): Promise<void>`）；彻底移除 Port 上的 legacy 读与迁移方法** | 底层统一为异步 `FsPort`；`close()` 异步排空彻底消除删除 Agent/关闭项目时的在途写入竞争；旧 `messages`/`compactions` 在迁移期一次性归一为 `events` |
| D-JSONL-6 | **`SessionEventLog` 严格区分「事务型落盘后广播（`appendAndFlush` / `appendBatchAndFlush`）」与「流式同步入队（`append`，仅限 `pi-agent-core` 同步回调与 `rejectAll`）」** | 彻底消除「先广播再回滚」的状态撕裂，守住 `onCommit` 与 `SessionControlBus` 审批落盘失败拦截语义；流式落盘失败时触发 `abort` 并在 turn 结算后驱逐该 live `SessionRunner` |
| D-JSONL-7 | **`ChatChannel` 活跃重放保持同 tick 同步切片 `runner.currentEvents`，遇到 `null`（并发被移除）立即关闭通道并抛 `ChannelClosedError`** | 守住「重放快照与 `subscribers.add` 在同一 tick 完成、零丢事件窗口」的并发不变量，同时封堵会话被并发删/驱逐时的空指针窗口 |
| D-JSONL-8 | **Desktop 存量 `.db` 采用「探测历史表/列 + 临时目录/文件全量写完 → 原子 `rename` 切换」的一次性迁移** | 100% 崩溃原子与幂等、兼容全历史版本旧库、零额外标记文件；WAL 打开关闭自动 checkpoint 为单文件 `.db` 保留完整降级备份（只读目录降级 `readOnly: true`）；`sessions.db` 损坏 fail-fast，`memory.db` 损坏隔离重建 |
| D-JSONL-9 | **迁移器按需动态 `import("node:sqlite")`（仅检测到未迁移 `.db` 时加载），同步移除 `better-sqlite3` 与 `scripts/rebuild-native.mjs`** | 已实测 Electron `41.10.7` 与 Node `22.19+` 均原生支持 `node:sqlite`；按需导入避免正常项目启动输出 `ExperimentalWarning`；清退全仓库唯一 native 依赖（以 packaged smoke 门禁兜底） |
| D-JSONL-10 | **`openProject` 入口统一补齐默认 JSONL 工厂，`AgentsService` 经 `ctx.sessionStore` 注入 `AgentStore`；删除全部 Browser IDB 与 store 屏障代码** | 消除两套存储实现与 `StoreLoadTracker`/`storesReady` 复杂度，同时保持可选注入点与严格 DI 边界 |

---

## 3. 物理存储布局、格式与不变量

### 3.1 Session 存储（`.spherse/agents/{agent-slug}/sessions/`）

```text
.spherse/agents/{agent-slug}/
└── sessions/
    └── {sessionId}/
        ├── meta.json             # 列表与状态元数据（~200B）
        ├── 00000000.jsonl        # 起始 seq = 0 的 chunk（写满封口不可变）
        └── 00000342.jsonl        # 起始 seq = 342 的当前活跃 chunk
```

#### 3.1.1 路径与标识符约束

- `sessionId` 合法性校验：必须匹配 `/^[a-zA-Z0-9_-]{1,128}$/`，拒绝 `.`、`..`、`/`、`\` 与空串（新建继续使用 `uuid()`）。
- 惰性创建：仅在首次 `createSession` 时创建 `.spherse/agents/{slug}/sessions/{sessionId}/` 目录与 `meta.json`；尚无事件的空会话不创建 `.jsonl` 文件。

#### 3.1.2 `meta.json` 格式与写入语义

```json
{
  "formatVersion": 1,
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "agentId": "a1b2c3d4-0000-4000-8000-000000000000",
  "title": "重构存储层",
  "titleUpdatedAt": 1765110000000,
  "status": "active",
  "statusUpdatedAt": 1765110000000,
  "source": "manual",
  "createdAt": 1765100000000,
  "updatedAt": 1765112000000,
  "parentSessionId": null,
  "forkSeq": null
}
```

- **字段与归属约束**：
  - `formatVersion`：正整数，当前 `1`；若读到 `> 1` 抛升级提示错误。
  - `title`：`string | null`；`updateSessionTitle` 只更新 `title` 与 `titleUpdatedAt`，**不更新 `updatedAt`**（保持侧栏按 `updatedAt DESC, id DESC` 排序不被重命名打乱）。
  - `status`：`"active" | "archived"`；`archiveSession` 只更新 `status = "archived"` 与 `statusUpdatedAt`，**不更新 `updatedAt`**。
  - `updatedAt`：仅在创建会话与 `appendEvents` 时更新为 `Date.now()`。
  - `parentSessionId` / `forkSeq`：`string | null` / `number | null`，为会话分支与云同步自动 Fork 预留。
  - **权威 `agentId` 原则**：因每个 `JsonlSessionStore` 实例已物理隔离在 `.spherse/agents/{slug}/sessions/` 下，列出/读取会话时不按 `meta.agentId` 过滤丢弃，构造 `SessionInfo` 时以构造器传入的 `this.agentId` 为权威值（写盘时同样写入 `this.agentId`），避免历史迁移或手工拷贝导致的归属错配丢会话。
  - **故意不存 `lastSeq` / `eventCount`**：避免 chunk 追加成功而 `meta.json` 写失败时产生强不变量冲突；打开某 session 时若末条事件时间大于 `meta.updatedAt`，惰性修正 `updatedAt`。
- **原子落盘策略**：
  - `fsPort.capabilities.atomicRename === true`（Node）：先写同目录 `meta.json.spmeta.tmp`，再 `fsPort.rename(".../meta.json.spmeta.tmp", ".../meta.json")`；
  - `atomicRename === false`（OPFS）：单写者串行锁内直接 `fsPort.writeFile(".../meta.json", ...)`。
- **异常目录容错**：扫描 `sessions/` 目录列会话时，跳过非目录项与缺 `meta.json` 或 `meta.json` 损坏的目录并记 `warn`（不因单个坏目录拖垮整个 Agent 的会话列表）。

#### 3.1.3 Chunk 命名、行格式与切分规则

- **文件命名**：`{startSeq.toString().padStart(8, "0")}.jsonl`（如 `00000000.jsonl`、`00000342.jsonl`）。
  - 匹配正则：`/^(\d+)\.jsonl$/`；排序按解析后的整数 `Number(match[1])` 升序（超过 8 位数字仍严格保序）。
- **单行格式**（UTF-8，紧凑单行 JSON，末尾固定 `\n`）：
  ```json
  {"schemaVersion":1,"seq":0,"type":"user/message","time":1765100000000,"data":{"message":{...}}}
  ```
  - 读取时校验 `schemaVersion <= EVENT_SCHEMA_VERSION`（当前 `1`），更高版本抛明确升级提示错误。
- **切分规则（Rollover）**：
  - 默认软阈值：`SESSION_CHUNK_MAX_BYTES = 1024 * 1024`（1 MiB，**严格使用 browser-safe 的 `new TextEncoder().encode(payload).byteLength` 计算 UTF-8 字节数**，禁止使用 UTF-16 `string.length` 或 Node `Buffer.byteLength`；支持构造选项 `maxChunkBytes` 覆盖供测试使用）。
  - 每次 `appendEvents(sessionId, events, schemaVersion)` 在 per-session 串行队列内执行：
    1. 校验 `this.closed` 与 `events[0].seq === expectedFirstSeq` 且批内连续（违反即抛错、不写盘）；
    2. 序列化本批所有事件为 `payload = lines.join("\n") + "\n"`，计算 `payloadBytes = textEncoder.encode(payload).byteLength`；
    3. 决定目标 chunk：
       - 若尚无 chunk：目标为 `00000000.jsonl`（`writeFile`）；
       - 若当前最后一个 chunk 已知字节数 `>= maxChunkBytes`：目标为 `{pad(events[0].seq)}.jsonl`（`writeFile`，新开 chunk，老 chunk 永不再写）；
       - 否则：追加到当前最后一个 chunk（`appendFile`）；
    4. **chunk 写入成功后立即更新该 session 的 chunk 索引缓存**（`bytes += payloadBytes` / 追加新 chunk 条目、更新 `lastSeq`），即便后续 `meta.json` 更新失败，缓存也与磁盘 chunk 保持一致（不再算错 `expectedFirstSeq`）；
    5. 更新 `meta.json` 的 `updatedAt = Date.now()`（若失败，向上抛错并记日志，不回滚已落盘事件）。
  - **单批不拆跨 chunk**：即使某次单条 `tool/result` 本身超过 1 MiB，也完整写入单个 chunk，下一次写入再触发 rollover。
- **顺序、定位与空/缺失会话契约**：
  - 对不存在会话或刚创建尚无 chunk 的空会话，捕获 `isMissingFileError`（`ENOENT` / `NotFoundError`）：
    - `readEvents` → `[]`、`readEventsAfter` → `[]`、`readEventCount` → `0`、`maxSeq` → `null`；
    - `updateSessionTitle` / `archiveSession` 对不存在会话静默 no-op 且**不触发 `onSessionChange`**；仅对存在会话且落盘成功后触发 `onSessionChange`。
  - `readEvents(sessionId)`：按起始 `seq` 升序遍历全部 chunk 拼接；
  - `readEventsAfter(sessionId, sinceSeq, limit)`：根据文件名中的起始 `seq` 二分定位最后一个满足 `chunkStartSeq <= sinceSeq` 的 chunk（若全部 `chunkStartSeq > sinceSeq` 则从第 0 个 chunk 起），顺序读取直至凑满 `limit` 条，**无需读取更早无关 chunk**；
  - `maxSeq(sessionId)`：仅读取最后一个 chunk 得末事件 `seq`；
  - `readEventCount(sessionId)`：`seq` 从 0 连续，`maxSeq === null ? 0 : maxSeq + 1`。

#### 3.1.4 崩溃尾部半行恢复与损坏检测

读取某会话的 chunk 列表 `[c_0, ..., c_{k-1}]` 时：
- 对于任意 `c_i`（`i < k - 1`，已封口历史 chunk）或 `c_{k-1}` 的**非最后一行**：
  - 任何 `JSON.parse` 失败、缺少必需字段、或跨行/跨 chunk 的 `seq` 不连续，均视为数据损坏并**直接抛错**。
- 对于**最后一个 chunk `c_{k-1}` 的最后一行**：
  - 若文件不以 `\n` 结尾，或该行 `JSON.parse` 失败 / 缺必需字段（典型崩溃撕裂特征）：
    - **必须在 per-session 串行队列（写锁）内重新读取 `c_{k-1}` 做二次确认**（避免与并发写入竞争覆写）；
    - 确认尾部仍存在残行后，丢弃该未提交半行，记录 `warn({ sessionId, chunk, discardedBytes })`，并将有效前缀内容重写回 `c_{k-1}`（Node 经 `c_{k-1}.sptrim.tmp` + `rename` 原子替换，OPFS 经 `writeFile` 覆写），同时更新 chunk 索引缓存字节数，确保后续 `appendFile` 落盘在干净 `\n` 边界上。
- 截断半行后的事件流交由既有 `SessionRunner.open` → `repairLog()` 自动闭合未结束 turn（补 error `tool/result` + aborted `turn/end`）。

---

### 3.2 Memory 存储（`.spherse/agents/{agent-slug}/memory/`）

```text
.spherse/agents/{agent-slug}/
└── memory/
    ├── core.md                   # 不变：核心记忆（≤4000 字符，FsPort + 串行写链）
    └── entries.jsonl             # 新增：长期记忆 append-only op-log
```

#### 3.2.1 `entries.jsonl` Op-Log 格式与一致性规则

每行一个紧凑 JSON，末尾 `\n`：

```json
{"v":1,"op":"upsert","opId":"uuid","id":"entry-uuid","time":1765100000000,"content":"用户偏好 TypeScript 严格模式","tags":["偏好","ts"],"kind":"fact","source":null,"createdAt":1765100000000,"updatedAt":1765100000000}
{"v":1,"op":"delete","opId":"uuid","id":"entry-uuid","time":1765100500000}
```

- `v`：格式版本，当前 `1`；读到 `v > 1` 抛升级提示错误。
- `op`：`"upsert" | "delete"`；`opId`：UUID v4。
- **单调时间戳与插入序（消除同毫秒冲突）**：
  - 本地 `update(id, patch)` 与 `deleteEntry(id)` 生成时间戳时强制 `now = Math.max(Date.now(), prevUpdatedAt + 1)`，避免同毫秒内 `save → update` / `update → delete` 时间戳相等；
  - 内存条目记录单调递增插入序号 `order`（按首次创建/重放顺序递增）。
- **重放（Fold）规则**：
  - 首次访问时经单飞 `ensureLoaded()` 懒读 `entries.jsonl`（不存在视为空；跳过空白行；尾部半行在写锁内截断修复；非法中间行记 `warn` 跳过；若整个文件不可读则隔离为 `entries.jsonl.corrupt-{ts}` 并建空态）；
  - 内存维护 `entries: Map<string, EntryState>`（含 `order`）与 `tombstones: Map<string, { deletedAt: number; opId: string }>`，加载期按 `seenOpIds` 去重：
    - `upsert`：若 `id` 无状态，或 `op.updatedAt >= currentTs`（单文件顺序重放中同时间戳后行胜出；未来跨端无序合并时再以 `opId` 字典序打破平局）→ 置为活跃条目并移除 tombstone；
    - `delete`：若 `op.time >= currentTs` → 移出活跃条目并写入 `tombstones.set(id, { deletedAt: op.time, opId: op.opId })`。
- **自动 Compaction**：
  - 在 `entriesWriteChain` 串行队列内，主 op-log append **成功之后**检查：若 `totalLines > Math.max(200, liveCount * 4)` 且 `fileBytes > 256 * 1024`（256 KiB），重写为「全部当前活跃条目的最新 `upsert` 行 + `now - deletedAt <= TOMBSTONE_RETENTION_MS`（90 天）的 `delete` 行」（Node 走 `entries.jsonl.spmem.tmp` + `rename`；OPFS 走 `writeFile`）；
  - **容错**：compaction 失败仅记 `warn`，绝不让已提交成功的 `save`/`update`/`deleteEntry` 向上抛错。
- **排序与检索契约**：
  - `list(limit)`：按 `createdAt DESC, order DESC` 排序（与既有 `SqliteMemoryStore` 行为及 `sqlite-memory-store.test.ts` 100% 一致）；
  - `search(query, limit)`：多词空格分词 AND 匹配、ASCII 大小写不敏感、非 ASCII 精确子串匹配，检索文本取 `` `${record.content}\n${(record.tags ?? []).join(" ")}` ``（避免 `JSON.stringify(tags)` 误匹配引号/方括号），按 `updatedAt DESC, order DESC` 排序。

---

### 3.3 访问控制与 `fs-watch` 边界

1. **路径分类更新（`packages/core/src/services/access/path-category.ts`）**：
   - 将 `PATH_PATTERNS` 升级为 `Record<string, string | readonly string[]>`（兼容现有 `globToRegex`：`/**` → `(/.*)?`、`*` → `[^/]*`）；
   - `agentSessions` 扩展为：
     - `.spherse/agents/*/sessions/**`（覆盖 `sessions` 目录本身、`{sessionId}/meta.json`、`*.jsonl`、`*.spmeta.tmp`、`*.sptrim.tmp`）
     - `.spherse/agents/*/sessions.migrating/**`
     - `.spherse/agents/*/sessions.db*`（保留对旧版残留 `.db` 文件的不可读写保护）
   - `agentMemory` 现有模式 `.spherse/agents/*/memory/**` 已天然覆盖 `memory/core.md`、`memory/entries.jsonl`、`memory/entries.jsonl.migrating`、`memory/entries.jsonl.spmem.tmp` 与残留 `memory/memory.db*`。
   - 注：关于大小写不敏感文件系统下 `.spherse/agents/*/SESSIONS/...` 的词法绕过风险（`backlog.md:79` 既有跨类别议题），本设计在风险台账显式记录，后续随全类别统一收紧或在本轮对 `agentSessions`/`agentMemory` 同步加入 `CASE_INSENSITIVE_CATEGORIES`（需确认单测影响）。
2. **`fs-watch` 通道（`packages/rpc/src/bus/fs-watch-channel.ts`）**：
   - `WATCHED_CATEGORIES` 仅含 `userFiles / rootIndex / changelog / projectConfig / projectTheme / agentTheme / skills`；`agentSessions` 与 `agentMemory` 均不在其中，JSONL 与临时文件写入不会向前端广播噪声事件。
   - `packages/rpc/src/__tests__/bus-channels.test.ts` 补充 `sessions/{id}/00000000.jsonl` 与 `meta.json.spmeta.tmp` 被过滤的回归测试。
3. **Marketplace 项目安装过滤（`packages/browser/src/worker/registry.ts`）**：
   - `BROWSER_IGNORED_PROJECT_ENTRY_RE` 继续跳过市场旧包可能夹带的 `sessions.db*` 与 `memory/memory.db*`。

---

## 4. 异步 Port 契约与核心接缝设计

### 4.1 精简后的异步 `SessionStorePort` 与 `MemoryStorePort`

#### 4.1.1 `SessionStorePort`（`packages/core/src/store/session-port.ts`）

- 全部 I/O 方法与 `close()` 均改为 `Promise<...>`；
- **删除全部 8 个 legacy 方法**（`migrateEvents` / `isMigrated` / `sessionNeedsMigration` / `getSessionMessages` / `getSessionMessagesWithIds` / `getMessagesAfter` / `getLatestCompaction` / `getRecentMessages`）以及 `CURRENT_MESSAGE_CONTENT_VERSION` / `parseAgentMessageContent`（迁入 `packages/core/src/node/sqlite-migrator.ts` 内部）；
- 在 `packages/core/src/errors.ts` 新增 `StoreClosedError`（经 `.` 与 `/errors` 导出），替代 `sessions-service.ts:45` 对 better-sqlite3 错误文案 `/database connection is not open/i` 的正则匹配。

```ts
export interface SessionStorePort {
  close(): Promise<void>;
  createSession(title?: string, source?: string): Promise<string>;
  getSession(id: string): Promise<SessionInfo | null>;
  listSessions(): Promise<SessionInfo[]>;
  listSessionsPage(limit: number, offset: number): Promise<{ items: SessionInfo[]; hasMore: boolean }>;
  updateSessionTitle(sessionId: string, title: string): Promise<void>;
  archiveSession(sessionId: string): Promise<void>;
  appendEvents(
    sessionId: string,
    events: ReadonlyArray<SessionEvent>,
    schemaVersion: number,
  ): Promise<void>;
  readEvents(sessionId: string): Promise<SessionEvent[]>;
  readEventsAfter(sessionId: string, sinceSeq: number, limit: number): Promise<SessionEvent[]>;
  readEventCount(sessionId: string): Promise<number>;
  maxSeq(sessionId: string): Promise<number | null>;
  searchMessages(query: string, prefetchLimit: number): Promise<MessageSearchHit[]>;
}
```

#### 4.1.2 `MemoryStorePort`（`packages/core/src/store/memory-port.ts`）

- 移除 `ready?: Promise<void>`；`DB_FILE = "memory.db"` 替换为 `ENTRIES_FILE = "entries.jsonl"`；全部方法与 `close()` 改为 `Promise<...>`：

```ts
export interface MemoryStorePort {
  close(): Promise<void>;
  getCore(): Promise<string>;
  saveCore(content: string): Promise<void>;
  appendCore(content: string): Promise<string>;
  count(): Promise<number>;
  list(limit?: number): Promise<MemoryEntry[]>;
  save(content: string, tags?: string[]): Promise<MemoryEntry>;
  update(id: string, patch: MemoryEntryPatch): Promise<MemoryEntry>;
  deleteEntry(id: string): Promise<void>;
  search(query: string, limit?: number): Promise<MemoryEntry[]>;
}
```

### 4.2 `SessionEventLog`：严格区分「事务型写盘」与「流式同步入队」

核心约束：
- `packages/core/src/services/session/turn-events.ts:13` 的 `pi-agent-core` `agent.subscribe((event) => ...)` 是**同步回调**；
- `ChatWireProjector` 与 `event-log.test.ts:138-155` 要求**落盘失败不得对外派发 `onCommit` / `listeners`**；
- `packages/core/src/services/session/control-bus.ts:51-80` 要求**审批/问答控制事件落盘失败时必须拦截，不得在审计未落盘的情况下放行副作用工具**。

据此，将 `SessionEventLog`（`packages/core/src/services/sessions/event-log.ts`）设计为**两条清晰隔离的写入路径**，共享同一条 per-log FIFO `writeChain: Promise<void>`：

1. **静态打开**：`static async open(store, sessionId, options): Promise<SessionEventLog>` — `await store.readEvents(sessionId)` 并校验 `seq === index` 连续性。`SessionEventLogOptions` 新增可选 `onPersistError?: (err: Error) => void`。
2. **路径 A — 事务型异步写入（`appendAndFlush` / `appendBatchAndFlush`：先落盘、成功再改内存与广播）**：
   - 在 `writeChain` 队尾串行排队（保证前面所有在途写入已落盘、无 seq 竞争）；
   - 若 `this.writeError !== null`，直接 reject；
   - 按当前 `this.entries` 尾部构造待写事件（**不提前推入 `this.entries`，不提前广播**）→ `await store.appendEvents(sessionId, events, EVENT_SCHEMA_VERSION)`；
   - **仅在落盘成功后**：推入 `this.entries`，依次派发 `onCommit` 与 `listeners`，返回 `events`；
   - **若落盘失败**：不修改 `this.entries`、不广播、**不锁死 `this.writeError`**，直接向上 reject（完全保持既有 `does not notify onCommit when the store rejects the batch` 硬契约，且不污染后续操作！）。
   - **使用方**：
     - `SessionRunner.open`：`await eventLog.appendBatchAndFlush(repairs)`；
     - `TurnRunner.sendMessage`：`await eventLog.appendBatchAndFlush([user/message, turn/start])`（失败不启动 `agent.prompt()`）；
     - `TurnRunner.retryLastTurn`：`await eventLog.appendBatchAndFlush([turn/retried, turn/start])`；
     - `TurnRunner.withdrawLastTurn`：`await eventLog.appendAndFlush("turn/withdrawn", { seq })`；
     - `compaction/transform.ts`：`await turn.log.appendAndFlush("compaction/applied", ...)`（`TurnEventAppender` 提供 `appendAndFlush`）；
     - `SessionControlBus` 审批/问答门控（见下 §4.2.1）。
3. **路径 B — 流式同步入队（`append` / `appendBatch`：仅限 `pi-agent-core` 同步回调与 `rejectAll`）**：
   - 仅在 `persistAgentEvent`（`turn-events.ts:88-104`）与 `controlBus.rejectAll` 中使用；
   - 若 `this.writeError !== null`，同步抛错；
   - 同步分配 `seq`、推入 `this.entries`、派发 `onCommit` / `listeners`，并将 `store.appendEvents(...)` 串接到 `this.writeChain`；
   - 若 `writeChain` 中某批写入失败：记录 `this.writeError = err`、**短路跳过后续挂起批次的磁盘写入**（防磁盘产生 `seq` 断层）、立即触发 `options.onPersistError?.(err)`。
   - **分叉恢复闭环**：`SessionRunner` 在 `onPersistError` 中立即调用 `this.turns.abort()` 终止当前生成；`TurnRunner.sendMessage` / `retryLastTurn` 无论 `agent.prompt()`/`continue()` 正常返回还是抛错，都在 `try/finally` 中执行 `await eventLog.flush()`（若主流程已抛错则优先保留原错并记 flush 错误；若主流程正常则抛出 `writeError`）；**当 `eventLog.hasWriteError` 为真时，`SessionsService` 在 turn 结算后主动销毁/驱逐该 live `SessionRunner`**，确保内存态与磁盘分叉的僵尸 runner 不会继续服务后续 `replayHandshake`，下次打开自动从磁盘真实态恢复！

#### 4.2.1 `SessionControlBus` 审计落盘拦截契约保持（`control-bus.ts` & `turn-events.ts`）

- **`control/requested`**：`controlBus.request()` 本身返回 `Promise<T>`，改为先 `await eventSink(control_request)`（内部走 `eventLog.appendAndFlush("control/requested", ...)`）成功后再登记 `pending`、启动超时器并通知 UI；落盘失败直接 reject，不弹审批卡。
- **`control/resolved`**：将 `SessionControlBus.resolve`、`SessionRunner.resolveControlRequest`、`SessionsService.resolveControlRequest`、`ChatChannel.resolveControlRequest` 改为 `async`（RPC `chat.resolveControlRequest` 入口本身就是 `async`）：先 `await eventSink(control_resolved)`（走 `eventLog.appendAndFlush("control/resolved", ...)`），**落盘成功后再 `entry.resolve(decision)`**；落盘失败则 `entry.reject(err)`，严守「审批记录未落盘绝不放行副作用工具」的既有安全语义。
- **`rejectAll`（abort 路径）**：保持同步 `abort()` 语义，走 best-effort 路径 B 入队，并由 `SessionRunner.runDispose()` 的 `await this.eventLog.flush().catch(...)` 尽最大努力刷盘。

### 4.3 `JsonlSessionStore` 并发、缓存、搜索与关闭语义

- **每会话串行队列（Per-Session Queue）**：
  - `JsonlSessionStore` 内部维护 `private readonly sessionQueues = new Map<string, Promise<unknown>>()`（不依赖 `ProjectService.fileWriteMutex`）；
  - 对同一 `sessionId` 的全部写操作（`createSession`、`updateSessionTitle`、`archiveSession`、`appendEvents`、尾部半行修复）以及单会话读操作（`readEvents`、`readEventsAfter`、`maxSeq`、`readEventCount`）均经该 `sessionId` 的队列串行化，彻底消除并发写盘竞争、未完成大写入半读与 chunk cache 竞态；不同 `sessionId` 之间完全并发。
- **元数据缓存与关闭检查**：
  - `ensureMetaLoaded()` 单飞加载 `.spherse/agents/{slug}/sessions/*/meta.json` 到 `Map<sessionId, SessionMetaRecord>`；
  - 所有公开读写方法在入口及每次 `await`（尤其是 `ensureMetaLoaded()`）之后均执行 `assertOpen()` 检查 `this.closed`，若已关闭立即抛 `StoreClosedError`。
- **消息搜索（`searchMessages`）**：
  - 仅扫描 `status === "active"` 的会话，按限流并发度（4–8）读取各会话 chunk，复用既有 `matchMessageData` 与 `collectAbandonedSeqs`；
  - 保持全局按 `time DESC, seq DESC` 排序后取前 `prefetchLimit` 条的精确契约——**仅当能严格证明剩余未扫会话的 `updatedAt` 均小于当前 Top-K 最小命中 `time`（且未触发时间回退）时才允许早停**，绝不因单会话凑满 `prefetchLimit` 条旧命中而漏掉其他会话的新消息。
- **异步关闭排空（`close(): Promise<void>`）**：
  - 置 `this.closed = true`（拒绝一切新读写，抛 `StoreClosedError`）；
  - `await Promise.allSettled([...this.sessionQueues.values()])` 等待所有在途磁盘写入完成。

### 4.4 `AgentStore`、`AgentsService`、`MemoryService`、`SessionsService` 与 `ChatChannel` 适配

1. **异步关闭链全线打通（防删除 Agent 竞态）**：
   - `AgentStore.close(): Promise<void>` 等待 `_sessionStore?.close()`；
   - `AgentsService.closeAll(): Promise<void>`（注册在 `ctx.effect` 清理回调，已核实 cordis 会 `await` 清理 Promise）用 `Promise.allSettled` 等待全部 `AgentStore.close()`；
   - `AgentsService.delete(agentId)` 改为 `await store.close()` 完成后再 `await this.fsPort.rm(store.getRelAgentDir(), { recursive: true })`；
   - `MemoryService.discard(agentId): Promise<void>`（`agents.beforeDelete` 已支持 async）与 `MemoryService.closeAll(): Promise<void>` 均 `await store.close()`；`JsonlMemoryStore.close()` 同时等待 `entriesWriteChain` 与 `coreWriteChain` 排空并置 `closed = true`。
2. **`SessionsService`（`packages/core/src/services/sessions/sessions-service.ts`）**：
   - 改为 `async`：`getSession`、`listSessions`、`listSessionsPage`、`listProjectSessions`、`renameSession`、`delete`（先 `destroySession` + `await store.sessions.archiveSession`）、`getSessionHistory`、`getRecentSessionHistory`、`getSessionStatus`、`searchProjectMessages`、`readSessionEventsAfter`、`getSessionLastSeq`、`resolveControlRequest`；
   - 删除 `ensureMigrated` / `sessionNeedsMigration` 分支与 `isStoreClosedError` 正则（改 `err instanceof StoreClosedError`）；
   - **`derivedHistoryEntries` 缓存竞态修复**：读取 `events` 后以 `{ version: events.length, entries }` 写入 `historyCache`（不再把先查的 `readEventCount` 与后读的 `readEvents` 错配缓存）；
   - 新增只读同步方法 `getActiveSessionEvents(sessionId: string): readonly SessionEvent[] | null`（命中 `this.sessions` 活跃池时直接返回 `entry.runner.currentEvents`，否则 `null`）。
3. **`ChatChannel` & `chat-replay.ts`（`packages/rpc/src/chat/`）**：
   - `SessionEventSource` 更新为消费 `getActiveSessionEvents(sessionId)`；
   - `ChatChannel.start()` 在 `await restoreSession` 后的 `subscribeLog()` 中，以及 `attach()` 的 `handshake()` 执行前：若 `getActiveSessionEvents(sessionId)`（或 `subscribeSessionEvents`）返回 `null`（会话在并发窗口被 `delete`/`evictAgent` 移出），**立即 `this.close("runtime-closed")` 并抛出 `ChannelClosedError`**；
   - 当会话活跃时，`handshake()` 同步切片 `currentEvents` 并在**同一 tick 内完成 `this.subscribers.add(subscriber)`**，100% 保留零丢事件窗口不变量。
4. **RPC 方法组、`TriggerExecutor` 与 Memory 工具**：
   - `packages/rpc/src/methods/sessions-group.ts`、`debug-group.ts`、`chat-group.ts`（`chat.resolveControlRequest`）：对应 handler 改为 `async` 并 `await`；
   - `packages/core/src/plugins/trigger/executor.ts`：`sessionExists` 改为 `async` 并在 `fire()` 中 `await`；
   - `packages/core/src/plugins/memory/tools/`：`memory-save.ts`、`memory-recall.ts`、`memory-delete.ts` 3 个条目工具加 `await`（两个 core 工具本来已 `await`）。

### 4.5 平台存储装配瘦身与 `OpfsFsPort` 加固

- **`packages/core/src/store/storage-port.ts`**：
  ```ts
  export interface ProjectStorageOptions {
    fsPort: FsPort;
    sessionStoreFactory?: SessionStoreFactory; // 缺省内置 JsonlSessionStore
    memoryStoreFactory?: MemoryStoreFactory;   // 缺省内置 JsonlMemoryStore
    installSkillZip?: SkillZipInstaller;
  }
  ```
- **统一默认装配与 DI 闭环**：
  - 在 `openProject`（`packages/core/src/host/open-project.ts`）入口经 `resolveStorageOptions(options.storage)` 补齐默认 `JsonlSessionStore` / `JsonlMemoryStore` 工厂，再传给 `PlatformStorageComponent` 与 `ProjectService`；
  - `AgentsService` 从 `ctx.sessionStore` 取工厂并显式传给 `AgentStore`（不再经由 `this.storage.sessionStoreFactory` 绕过 DI）。
- **Browser 清理（`packages/browser/src/worker/`）**：
  - `registry.ts` 仅传 `storage: { fsPort }`；删除 `lazy-stores.ts`、`store-barrier.ts`、`StoreLoadTracker`、`storesReady`、`warmupBudgetMs`、`storeLoadTimeoutMs`、`prewarmSessionStore`；**保留 `registry.load()` 遍历 `this.entries` 调用 `ensureOpen(entry)` 的启动项目预打开逻辑**（仅去掉 `waitBudgetMs` 参数）；
  - `rpc-app.ts` 移除 `beforeCall` 中的 `storesReady` 屏障；`packages/rpc/src/host/dispatcher.ts` 保留通用可选 `beforeCall` 钩子以维持接口与测试稳定。
- **`OpfsFsPort` 写异常加固（`packages/core/src/store/opfs-fs-port.ts`）**：
  - `writeTextInternal`、`writeBinaryInternal`、`appendFile` 中所有 `createWritable()` 统一包裹 `try { ...; await writable.close(); } catch (err) { await writable.abort().catch(() => {}); throw err; }`，防止 `QuotaExceededError` 等写异常遗留未关闭 writable 锁死文件。

---

## 5. Desktop 存量 SQLite 数据一次性自动迁移

### 5.1 迁移模块、按需导入与触发位置

- 新增纯 Node 模块：`packages/core/src/node/sqlite-migrator.ts`（仅由 `/node` 的 `createProject` 调用，永不进 browser bundle；内部文件操作统一使用 `node:fs/promises` + `@spherse/core/node` 的 `resolveOsPath`）。
- **按需动态导入 `node:sqlite`**：先扫描 `.spherse/agents/*/` 检查是否存在**待迁移**的 `sessions.db`（且无 `sessions/`）或 `memory/memory.db`（且无 `memory/entries.jsonl`）；仅当确有待迁移文件时才执行 `const { DatabaseSync } = await import("node:sqlite")`，避免所有新建项目和已迁移项目每次启动都在 stderr 打印 `ExperimentalWarning: SQLite is an experimental feature`。
- 触发时机：`packages/core/src/node/create-project.ts` 的 `createProject()` 中，调用 `openProject()` **之前**执行 `await migrateProjectSqliteStores(options.projectRoot, logger)`。

### 5.2 按 Agent 原子迁移算法

遍历 `.spherse/agents/` 下每个子目录 `{agentSlug}`：

#### A. Sessions 迁移（`sessions.db` → `sessions/`）

1. 检查 `{agentDir}/sessions.db` 是否存在；不存在则跳过。
2. 检查 `{agentDir}/sessions/` 目录是否已存在；**已存在则视为已迁移，直接跳过**。
3. 若存在上次崩溃遗留的临时目录 `{agentDir}/sessions.migrating/`，先递归删除清理。
4. 打开 `sessions.db`：优先 `new DatabaseSync(dbPath)`（常规模式打开、不执行任何写 SQL；在 WAL 模式下读取最新 WAL 视图，并在 `db.close()` 时安全将 `-wal` checkpoint 合并回单文件 `sessions.db`、清理 `-wal`/`-shm`）；若遇到只读目录（`SQLITE_READONLY`），降级重试 `new DatabaseSync(dbPath, { readOnly: true })`。
5. **探测表集合**：查询 `SELECT name FROM sqlite_master WHERE type='table'` 得 `tables` 集合；仅当 `tables.has("sessions")` 时继续，且仅在 `events` / `messages` / `compactions` 各自存在时查询对应表。
6. **对齐 `agentId`（防止 `profile.md` 缺 `id` 导致后续自动补种错配）**：
   - 读取 `{agentDir}/profile.md` frontmatter 的 `id`；
   - 若缺失，优先取 `sessions` 表已有非空 `agent_id`（否则生成新 UUID）并立即回写进 `profile.md` frontmatter，确保后续 `AgentsService.loadAgents()` 加载到完全一致的 `agentId`。
7. 遍历 `SELECT * FROM sessions` 全部行（含 `archived`）：
   - 校验 `row.id` 匹配 `/^[a-zA-Z0-9_-]{1,128}$/`；
   - 对历史可选列做显式默认值归一：`status = row.status ?? "active"`、`source = row.source ?? "manual"`、`parentSessionId = row.parent_session_id ?? null`、`forkSeq = row.fork_seq ?? null`、`migratedAt = row.migrated_at ?? null`；
   - 读取 `events`（按 `seq ASC`，`schemaVersion = row.schema_version ?? 1`）；
   - **Legacy 转换条件**（严格对齐原 `sessionNeedsMigration`）：仅当 `events.length === 0 && migratedAt == null && tables.has("messages")` 且该 session 在 `messages` 表存在行时，执行内聚在迁移器中的 `planLegacyMigrationFromRows`（`message_content_schema_version ?? 1` + 可选 `compactions` 表最新记录）一次性转为标准 `SessionEvent[]`；
   - 校验转换/读取后的事件 `seq` 从 0 严格连续；
   - 将 `meta.json`（`titleUpdatedAt = updated_at`、`statusUpdatedAt = updated_at`）与按 1 MiB 切分的 chunk 文件写入 `{agentDir}/sessions.migrating/{sessionId}/`。
   - 若 `sessions` 表为空，创建空目录 `{agentDir}/sessions.migrating/`。
8. **错误处理策略（fail-fast）**：任一会话迁移/解析失败时，清理 `{agentDir}/sessions.migrating/`、关闭 DB 并直接抛错阻断打开，**绝不静默跳过丢失用户历史**。
9. 全部写完并 `db.close()` 后，执行**原子目录切换**：`await fs.rename(migratingDir, sessionsDir)`。
10. **旧备份保留**：单文件 `sessions.db` 保留在原路径作为降级备份（若原库为 WAL 模式，经上述 checkpoint 后备份为自包含完整单文件）。

#### B. Memory 迁移（`memory/memory.db` → `memory/entries.jsonl`）

1. 检查 `{agentDir}/memory/memory.db` 是否存在；不存在则跳过。
2. 检查 `{agentDir}/memory/entries.jsonl` 是否已存在；**已存在则跳过**。
3. 清理残留的 `{agentDir}/memory/entries.jsonl.migrating`。
4. 打开 `memory.db` 并查 `sqlite_master` 确认 `entries` 表存在，按 `created_at ASC, rowid ASC` 读取全部行：
   - 若 `memory.db` 损坏无法打开/查询：延续既有 `SqliteMemoryStore` 容错策略，隔离重命名为 `memory.db.corrupt-{ts}`（同步清理 `-wal`/`-shm`），写入空 `entries.jsonl.migrating` 并记 `warn`；
   - 缺 `entries` 表的空库视为 0 条记录。
5. 将每条记录序列化为 `{"v":1,"op":"upsert","opId":uuid(),"id":...,"time":updated_at,"content":...,"tags":...,"kind":kind ?? "fact","source":source ?? null,"createdAt":created_at,"updatedAt":updated_at}` 写入 `entries.jsonl.migrating`（0 条写空文件），关闭 DB。
6. **原子文件切换**：`await fs.rename(migratingFile, entriesFile)`。
7. 原 `memory/memory.db` 保留作降级备份。

### 5.3 原生依赖清退清单

经实测 Electron `41.10.7`（`ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron`）与 Node `22.19+` 均原生支持 `node:sqlite`：
- 从 `packages/core/package.json` 移除 `better-sqlite3` 与 `@types/better-sqlite3`，更新 `package-lock.json`；
- 删除 `scripts/rebuild-native.mjs`（以及评估移除更早历史脚本 `scripts/migrate-session-db.sh`）；
- 从根 `package.json` 移除 `predev`；从 `packages/desktop/package.json` 移除 `pretest:e2e`，将 `predist` 改为 `"electron-vite build"`（**保留 `electron-vite build`**）；
- `packages/desktop/electron.vite.config.ts` 的 `main.build.rollupOptions.external` 显式补充 `/^node:/`（双重保险，即便 `node:sqlite` 不在 `module.builtinModules` 列表中也不被误打包）；
- 从 `.github/workflows/build-and-release.yml` 移除 `Rebuild native deps for Electron (better-sqlite3)` 步骤；
- 更新 `packages/desktop/electron/quit-handlers.ts:36` 注释（由 WAL 崩溃安全改为 JSONL 原子写 + 尾部半行截断恢复崩溃安全）；
- **强制门禁**：Phase 4 必跑打包版 `npm run test:smoke -w @spherse/desktop` 实测打包 Electron 打开旧 `sessions.db` 项目触发 `node:sqlite` 迁移。

---

## 6. 受影响文件、导出面与文档同步清单

### 6.1 新增、删除与重点改造文件

| 操作 | 路径 | 说明 |
|---|---|---|
| **新增** | `packages/core/src/store/jsonl-session-store.ts` | 基于 `FsPort` 的分 chunk JSONL `SessionStorePort` 实现 |
| **新增** | `packages/core/src/store/jsonl-memory-store.ts` | 基于 `FsPort` 的 op-log `MemoryStorePort` 实现 |
| **新增** | `packages/core/src/node/sqlite-migrator.ts` | Node 专属 `node:sqlite` 存量 `.db` → JSONL 一次性原子迁移器 |
| **改造** | `packages/core/src/node/platform-storage.ts` | 仅提供 `fsPort` 与 `installSkillZip`（移除 `SqliteSessionStore`/`SqliteMemoryStore` 工厂） |
| **改造** | `packages/core/src/store/opfs-fs-port.ts` | 加固所有 `createWritable()` 异常路径 `abort()` |
| **改造** | `packages/core/src/services/access/path-category.ts` | `PATH_PATTERNS` 支持数组模式，扩展 `agentSessions` |
| **改造** | `packages/core/src/services/sessions/search.ts` | 删除仅 SQLite 使用的死代码 `escapeLikePattern` |
| **改造** | `packages/core/src/store/memory-port.ts` | 异步化；`DB_FILE` → `ENTRIES_FILE = "entries.jsonl"` |
| **删除** | `packages/core/src/store/idb-session-store.ts`、`idb-memory-store.ts`、`idb-util.ts` | 运行态不再使用 IDB |
| **删除** | `packages/core/src/node/sqlite-session-store.ts`、`sqlite-memory-store.ts` | 运行态不再使用 SQLite |
| **删除** | `packages/core/src/services/sessions/legacy-migrate.ts` | 内聚进 `sqlite-migrator.ts` |
| **删除** | `packages/browser/src/worker/lazy-stores.ts`、`store-barrier.ts` | 不再需要 IDB 懒包装与预热屏障 |
| **删除** | `scripts/rebuild-native.mjs` | 全仓库不再有 native 依赖 |

### 6.2 `@spherse/core` 导出面与受影响测试清单

- 导出面变更（需同步 `packages/core/src/__tests__/exports.test.ts` 的 `.`、`/errors`、`/node` 三份快照）：
  - 根入口 `.`：移除 `IdbSessionStore`、`IdbMemoryStore`；新增 `StoreClosedError`；
  - `/errors` 子路径：新增 `StoreClosedError`；
  - `/node` 子路径：移除 `SqliteMemoryStore`。
- 需同步迁移/更新的测试与 E2E 夹具：
  - `packages/core/src/__tests__/helpers.ts`、`host/browser-storage.ts`、`host/sessions-helpers.ts`、`host/sessions-service.test.ts`、`node/node-storage.test.ts`、`node/create-project.test.ts`、`node/event-log.test.ts`、`plugins/memory/memory-service.test.ts`、`plugins/memory/memory-plugin.test.ts`、`services/sessions/search.test.ts`；
  - `packages/server/src/__tests__/rpc-agent-memory.test.ts`（将直接 `import { SqliteMemoryStore }` 改为经 `project.handle.ctx.memory.store(agentId)` 造数）；
  - `packages/rpc/src/__tests__/chat/`（`chat-replay.test.ts`、`chat-channel.test.ts`、`chat-session-hub.test.ts`、`chat-hub-runtime-contract.test.ts`）与 `bus-channels.test.ts`；
  - `packages/browser/src/__tests__/`（`project-registry-lifecycle.node.test.ts`、`project-registry.browser.test.ts`、`worker-rpc-lifecycle.browser.test.ts`、`worker-rpc.browser.test.ts`）；
  - `packages/desktop/e2e/helpers/chat-history.ts`（改为直接写 JSONL 夹具，另保留一份 `node:sqlite` 旧库夹具 helper 专供迁移 E2E 与 packaged smoke 回归）。

### 6.3 文档与 Backlog 同步项（实施完成后按 `doc-sync` 逐项更新）

- `docs/official/data-conventions.md`、`docs/official/project-structure.md`、`docs/official/architecture/core.md`、`docs/official/architecture/desktop.md`、`packages/core/README.md`；
- `docs/dev/decisions/` 新增 ADR 记录本次权威存储决策及与 `2026-11-22-storage-port-abstraction` 的演进关系；
- `docs/dev/backlog.md` 删除因 IDB 退场而消解的 3 条 Bug（IDB 被取代/阻塞恢复、chat/bus store 屏障、IDB fire-and-forget 写失败不可观察）；保留并核对「持久化中途失败后 chat channel 停在运行中」。

---

## 7. 实施拆分与验证策略

按 5 个递进阶段落盘 `plan.md` 实现：

1. **Phase 1：纯存储层 + `OpfsFsPort` 加固 + 路径保护（不变量先写测试）**
   - 加固 `OpfsFsPort` 异常 `abort()`；实现 `JsonlSessionStore` 与 `JsonlMemoryStore`；
   - 更新 `path-category.ts` 扩展 `agentSessions` 并补 `access-policy` 测试；
   - 在 `NodeFsPort` + `OpfsFsPort`（Vitest browser project）双跑存储契约测试（覆盖 chunk rollover、UTF-8 字节阈值、二分 `readEventsAfter`、尾部半行截断修复、中间行损坏强失败、并发串行锁、同毫秒 memory `save→update→delete`、compaction 容错、`close()` 排空与 `StoreClosedError`）。
2. **Phase 2：Core 服务、`SessionEventLog` 与 `SessionControlBus` 异步化**
   - 升级 `SessionStorePort` / `MemoryStorePort` 为异步接口，移除 legacy 方法；
   - 改造 `SessionEventLog`（分离事务型 `appendAndFlush` 与流式同步 `append`，补回滚零广播与 `onPersistError` 驱逐闭环测试）；
   - 改造 `SessionControlBus`（审批/问答落盘失败拦截契约测试）、`AgentStore`/`AgentsService`/`MemoryService` 异步 `close()` 排空、`SessionsService`（含 `getActiveSessionEvents` 与 `derivedHistoryEntries` 竞态修复）、`TurnRunner`、`SessionRunner`、`TriggerExecutor`、3 个 memory 工具；
   - `openProject` 统一默认挂载 JSONL store。
3. **Phase 3：RPC / Server / Browser 适配与 IDB / SQLite 运行态清理**
   - 适配 `packages/rpc`（`sessions-group`、`debug-group`、`chat-group`、`chat-channel` / `chat-replay` 活跃同步重放 + `null` 窗口关闭保护）；
   - 清理 `packages/browser/src/worker/`（删 `lazy-stores.ts`、`store-barrier.ts`、`storesReady` 屏障，保留 `registry.load()` 预打开）与 core 中全部 `idb-*`、`sqlite-*-store.ts`、`legacy-migrate.ts`；
   - 更新 `exports.test.ts` 与跨层契约测试（rpc / server / desktop / browser）。
4. **Phase 4：Desktop 存量 `.db` 迁移器 + 移除 `better-sqlite3`**
   - 实现 `packages/core/src/node/sqlite-migrator.ts`（按需 `import("node:sqlite")`、历史缺表/缺列探测、`profile.md` 缺 `id` 对齐、legacy `messages`/`compactions` 转换、WAL checkpoint 处理与 `SQLITE_READONLY` 降级、原子 `rename` 切换）；
   - 编写迁移全量单测（空库、多会话、缺 `events`/`compactions`/新列的老库、未迁移 legacy 表、已迁移 `migrated_at` 空事件会话、归档会话、真实未 checkpoint `-wal` 文件、`profile.md` 缺 `id`、残留 `.migrating` 幂等恢复、损坏 `sessions.db` fail-fast、损坏 `memory.db` 隔离重建、二次打开零重复）；
   - 清退 `better-sqlite3`、`scripts/rebuild-native.mjs`、CI rebuild 步骤；更新 `electron.vite.config.ts` 与 `packages/desktop/e2e/helpers/chat-history.ts`。
5. **Phase 5：全量验证与文档同步**
   - `npm run verify`（lint + build + typecheck + 全包单测含 browser Vitest + i18n）；
   - `packages/desktop` 关联 E2E + `npm run test:smoke -w @spherse/desktop`（真实打包 Electron 验证 `node:sqlite` 迁移）；
   - `packages/browser` Playwright E2E 验证刷新后 OPFS JSONL 持久化；
   - 执行 `doc-sync` 同步全部文档、ADR 与 backlog。

---

## 8. 风险台账与缓解

| 风险 | 严重度 | 缓解措施 |
|---|---|---|
| **打包版 Electron 对 `node:sqlite` 的打包/运行行为差异** | 高 | `sqlite-migrator.ts` 位于 `@spherse/core/node`（已在 desktop `dependencies` 中由 `externalizeDepsPlugin` 外部化），并在 `electron.vite.config.ts` 显式追加 `/^node:/` external；按需动态 `import("node:sqlite")` 消除正常启动 `ExperimentalWarning`；Phase 4 必跑 `packaged-smoke` 实测验证 |
| **旧 Desktop 项目 `sessions.db` 含未 checkpoint 的 `-wal` 文件或目录只读** | 高 | 常规打开 `DatabaseSync` 自动读最新 WAL 并在 `close()` 时安全 checkpoint 成单文件备份；遇 `SQLITE_READONLY` 降级重试 `{ readOnly: true }`；单测构造真实未 checkpoint `-wal` 用例验证 |
| **历史旧版 `sessions.db` 缺表/缺列或 `profile.md` 缺 `id`** | 高 | 迁移前经 `sqlite_master` 探测表集合并对所有历史可选列兜底默认值；缺 `id` 时从旧库回写 `profile.md`，且 `JsonlSessionStore` 以 `this.agentId` 为权威归属 |
| **流式写入途中磁盘满/配额超限导致内存与磁盘分叉** | 高 | 事务型边界（含审批/问答门控）全部先落盘再广播；流式路径失败后短路后续写入、触发 `abort()`，turn 结算后驱逐该 live `SessionRunner` 防僵尸态 |
| **LLM 文件工具通过大小写变体或父目录 move 绕过 `agentSessions` 保护** | 中 | 扩展 `agentSessions` 覆盖 `sessions/**` 与 `sessions.migrating/**` 并补 `access-policy` 单测；大小写绕过与目录级 `moveSource` 为既有跨类别议题（`backlog.md:79`），实施时评估是否对 `agentSessions`/`agentMemory` 启用大小写不敏感匹配 |
| **OPFS 写失败导致排他锁泄漏或大文件 CoW 延迟** | 中 | Phase 1 加固 `OpfsFsPort` 全部 `createWritable()` 异常 `abort()`；1 MiB UTF-8 软上限封顶单次 CoW 拷贝体积 |

---

## Review 处理记录（2026-12-07）

- **C1**：拆分 `SessionEventLog` 为事务型（`appendAndFlush` / `appendBatchAndFlush`，先落盘成功再推内存与广播，失败零广播不锁 `writeError`）与流式同步入队（仅限 `persistAgentEvent`/`rejectAll`，失败触发 `abort` 并在 turn 结算后驱逐分叉 live runner）；`TurnRunner` 在 `try/finally` 确保 `prompt()` 抛错时也执行 `flush()`。✅
- **C2**：`SessionStorePort.close()` / `MemoryStorePort.close()` / `AgentStore.close()` / `AgentsService.closeAll()` / `MemoryService.discard()` / `MemoryService.closeAll()` 全部异步排空；`AgentsService.delete()` 先 `await store.close()` 再 `fsPort.rm`；`JsonlMemoryStore.close()` 同时等待 `entriesWriteChain` 与 `coreWriteChain`。✅
- **C3**：在 `openProject` 入口统一补齐默认 JSONL 工厂，`AgentsService` 经 `ctx.sessionStore` 注入 `AgentStore`；store 各自内置串行队列，不依赖 `ProjectService.fileWriteMutex`。✅
- **C4**：迁移器增加 `sqlite_master` 表存在探测、全部历史新增列空值兜底、legacy 触发条件对齐 `events.length === 0 && migratedAt == null && legacyMessages.length > 0`、旧库 `sessionId` 格式校验与 `memory.db` 缺表处理。✅
- **C5**：迁移器对缺 `id` 的 `profile.md` 优先复用旧库 `agent_id` 回写补种；`JsonlSessionStore` 物理目录隔离，以 `this.agentId` 为权威值不过滤丢弃会话。✅
- **C6**：明确 `ChatChannel` 在 `subscribeLog()` 与 `handshake()` 前遇到 `getActiveSessionEvents` 返回 `null` 时立即 `close("runtime-closed")` 并抛 `ChannelClosedError`，同步更新 `SessionEventSource` 与测试 mock。✅
- **I1**：保持 `SessionControlBus` 审计落盘失败拦截语义——`control/requested` 与 `control/resolved` 均改走 `appendAndFlush` 落盘成功后再弹卡/放行工具（`resolveControlRequest` 链路异步化）。✅
- **I2**：`JsonlMemoryStore` 引入单调时间戳 `Math.max(Date.now(), prev + 1)`、插入序 `order`（保持 `list()` `createdAt DESC, order DESC`）、完整 `{ deletedAt, opId }` tombstone、空行跳过、tags 空格拼接检索、compaction 失败降级 `warn`。✅
- **I3**：尾部半行修复要求在 per-session 队列锁内二次确认；全入口及 `await` 后复查 `this.closed`；chunk 落盘即更新缓存；单会话读写共享队列；`derivedHistoryEntries` 改缓存 `{ version: events.length, entries }`。✅
- **I4**：如实修订 WAL `DatabaseSync` checkpoint 合并为单文件备份的表述、增加 `SQLITE_READONLY` 降级与明确 `sessions.db` 迁移失败 fail-fast 策略。✅
- **I5**：`sqlite-migrator.ts` 改为仅检测到未迁移 `.db` 时按需动态 `import("node:sqlite")`，避免正常项目输出 `ExperimentalWarning`。✅
- **I6**：Phase 1 加固 `OpfsFsPort` 所有 `createWritable()` 异常 `abort()`；明确使用 `TextEncoder` 计算 UTF-8 字节数。✅
- **M1–M5 & Minor 1–4**：补齐全部遗漏生产/测试文件清单（`platform-storage.ts`、`rpc-agent-memory.test.ts`、`/errors` 导出快照、`ENTRIES_FILE`、`escapeLikePattern`、`predist` 保留 `electron-vite build` 等）；修正 `electron.vite.config.ts` external 机制与显式 `/^node:/`；修正 `searchMessages` 早停正确性条件；补全空/缺失会话契约与 `PATH_PATTERNS` 数组扩展；明确保留 `BrowserProjectRegistry.load()` 预打开与 `RpcDispatcher.beforeCall`；修正行号/路径/工具数量与迁移器 `node:fs/promises` + `resolveOsPath` 统一。✅
