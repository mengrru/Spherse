# Core 层架构

> 覆盖：`@spherse/core` 的作用域树、服务清单、装配与关闭时序、会话运行时（事件日志 / fold / 控制事件）、数据层与日志。
> 能力插件与事件契约见 [capabilities.md](capabilities.md)，访问策略与审批见 [security.md](security.md)。
> 包级守则（作者规则、lint、测试）见 `packages/core/README.md`；数据文件格式见 [../data-conventions.md](../data-conventions.md)。
> 扩展机制以 cordis fiber + 事件为唯一入口的由来见 [ADR-0016](../../dev/decisions/0016-cordis-fiber-event-extension.md)。

## 作用域树

```
app ctx（createAgentHost：logger / models）          一个进程一个
  └─ project fiber（PROJECT_SERVICES 逐个 isolate）   每 project 一个
       ├─ 平台服务：fs / sessionStore / memoryStore
       ├─ 核心服务：project → access → agents → sessions
       ├─ 能力插件 ×N（mcp / triggers / data / memory 服务由插件 provide）
       └─ session fiber（isolate('session') 后 use）   每会话一个，ctx.session = SessionRunner
```

- 扩展面只有 cordis 的 ctx、服务与事件：插件是 Component（`name` / `inject` / `apply`），生命周期由 fiber 承载
- 项目内一切 `use()` 经 project fiber 的 ctx，组件随 project 级联销毁；会话 fiber 由 `sessions` 用构造时捕获的 ctx 创建
- 服务是稳定身份：运行期禁止 re-provide（会重载整棵依赖树）；`models` 的 key 与自定义 provider 走原地更新
- 服务间依赖一律经 `inject` 声明且 required；可选依赖按 [capabilities.md](capabilities.md)「可选依赖」处理

## 服务清单

| 服务 | 作用域 | 提供者 | 职责 |
|---|---|---|---|
| `logger` | app | `createAgentHost` | cordis 内置 logger；exporter 桥接宿主 `Logger` |
| `models` | app | `ModelsService` | `ModelCatalog`：模型目录、chat stream、图片模型；`configure()` 原地更新配置 |
| `fs`、`sessionStore`、`memoryStore` | project | `PlatformStorageComponent` / `createStoragePlugin` | 三个平台端口：`FsPort`（`@spherse/storage` 契约，`@spherse/storage/node` `NodeFsPort` / `@spherse/storage/opfs` `OpfsFsPort`）与默认 JSONL store 工厂（[ADR-0022](../../dev/decisions/0022-jsonl-session-memory-storage.md)、[ADR-0024](../../dev/decisions/0024-storage-package-opfs-gateway.md)） |
| `project` | project | `ProjectService` | 项目配置、skills、AGENTS.md、写门面、`fs/changed` 懒监听、发 `project/updated`；持有 storage 选项与 `FileWriteMutex` |
| `access` | project | `AccessService` | `register(rule)` 返回 disposer；提供 `forAgent(profile)` 与 `serverPolicy()` 两视图 |
| `agents` | project | `AgentsService` | `AgentStore` 聚合、agent CRUD；发 `agent/*` 与 `session/updated` |
| `sessions` | project | `SessionsService` | 会话池、单飞 restore、会话目录查询、runConfig、`delete`；发 `session/event` / `session/closed` |
| `session` | session | `SessionComponent` | `SessionRunner`：pi `Agent` 的唯一持有者 |
| `memory` | project | `MemoryService`（`memory` 插件） | per-agent 惰性记忆 store（`get`/`update`/`listEntries`/`updateEntry`/`deleteEntry`/`store`）；agent 删除开始或服务卸载后所有入口抛 `NotFoundError` |
| `mcp`、`triggers`、`data` | project | 对应能力插件 | 连接管理 / 调度 / `DataStore`；消费方经 `inject` 声明可选依赖 |

- 依赖关系：`project` → `fs`、`models`；`access` → `project`；`agents` → `project`、`sessionStore`
- 依赖关系：`sessions` → `agents`、`models`；`memory` → `agents`、`project`、`memoryStore`；`session` → `sessions`、`agents`、`project`、`access`、`models`
- 激活顺序由 `inject` 决定，与插件数组顺序无关；数组顺序只决定启动先后

## 装配时序

- `createAgentHost({ logger? })`（`host/create-agent-host.ts`）：建根 `Context`、挂 logger exporter、在子组件内 `use(ModelsService)` 并校验 ACTIVE
- `openProject(app.ctx, options)`（`host/open-project.ts`）：对 `PROJECT_SERVICES` 逐个 `isolate` → `use(ProjectComponent)` → `await fiber`，失败则级联 dispose 并 reject
  - `ProjectComponent.apply` 逐个 `await ctx.use(子组件)` 并经 `assertActive`（`utils/assert-active.ts`）校验 `ACTIVE`，防止 PENDING fiber 静默通过
  - 装配顺序：平台存储 → `project` → `access` → `agents` → `sessions` → 新项目 `initPresets` → 能力插件
  - `plugins` 选项：函数形态 `builtin => list` 可基于内置清单过滤/追加（`createProject` 在返回值后追加外部插件）；数组形态为完全接管
  - 返回 `OpenProjectHandle`（`ctx`、`fiber`、四个核心服务句柄、`deleteAgent`、`pluginLoadReport?`）；项目级宿主组件直接挂在 `handle.ctx`
- 根入口（browser-safe）统一导出 `createAgentHost` / `openProject` / `assertActive` 及核心服务类型；完整导出面见 `packages/core/README.md`
- 平台形态差异：
  - desktop / server：`createProject`（`/node`）= 存量 `node:sqlite` 迁移 + `NodeFsPort` + JSONL store 工厂 + 内置插件 + `run_command` + 外部插件 → `openProject`
  - browser：`openProject(app.ctx, { storage: createStoragePlugin({ fsPort }) })`（默认补齐 JSONL store 工厂），经 `plugins` 过滤掉 `mcp`，不含 `run_command` 与外部插件
- 会话装配（创建 / 恢复 / reload）：`SessionRunner` 派发 7 个贡献事件并合并（见 [capabilities.md](capabilities.md)），随后构造 pi `Agent`

## 关闭时序

- 项目关闭 = `await handle.fiber.dispose()`：依赖方先卸载，关资源逻辑须放被依赖服务的 disposer 中
  - 会话 fiber（`SessionRunner.dispose`）：abort 在跑 turn → 等 settle（上限 10s，超时记 error）→ `eventLog.flush()` → `session/closed` → 摘 control sink → `releaseSessionResources`
  - 关闭触发的 abort 不派发 `agent/turn/after`；用户主动 abort 的 turn 照常派发
  - 插件服务先行卸载：`triggers` 停调度并清 in-progress、`mcp` 关连接、`memory` 关记忆 store
  - 随后依次：`sessions` 清会话池 → `agents` 排空并关 session store → `project` 释放配置与 skill store
- 删除 agent = `AgentsService.delete()`，顺序固定（调用方无需预先排空）：
  1. 依登记顺序跑 `agents.beforeDelete(drain)`：`sessions` 执行 `evictAgent`，`memory` 关并丢弃该 agent 记忆 store（失败仅记 error）
  2. 广播 `agent/deleted`（删除数据前，供处理器读取配置做级联清理）
  3. 关闭 session store 并删除 agent 目录
  4. 观察 `agent/delete-completed`（此时 agent 已不存在）
- server 关停在 registry / fastify 之后调用 `host.dispose()`（见 [server.md](server.md)）

## 会话运行时

- `SessionRunner`（`services/session/session-runner.ts`）是唯一读写 pi `Agent` 状态的地方；turn 编排在 `TurnRunner`，事件契约在 `services/session/events.ts`
  - 同一 session 并发 `sendMessage` / `retryLastTurn` 抛 `ValidationError`（in-flight guard）；关闭开始后拒绝新 turn
  - `sessions` 会话池：`restoreSession` 单飞 + 双级发布核验（store 级 admission 重检 + manager 级失效标记），跨 agentId 不合并
  - `releaseSession` 空闲释放（busy 返回 false）；`destroySession` 返回后台排空 Promise；`evictAgent` 等待排空
  - `delete(agentId, sessionId)`：未知 agent no-op、不等排空、立即归档；归属其他 agent 时抛 `NotFoundError`

### 事件日志与控制事件

- **SessionEventLog 是消息唯一真相**（`services/sessions/event-log.ts`）：基于异步 `SessionStorePort` 追加到分片 JSONL，fold 单向同步给 pi 内存数组
  - 决策见 [ADR-0001](../../dev/decisions/0001-event-log-fold.md) 与 [ADR-0022](../../dev/decisions/0022-jsonl-session-memory-storage.md)
- **单调序列与双写路径**：`seq` 在单 session 内由共享 `seqCursor` 从 0 连续分配，`open` 校验损坏即抛
  - 事务型（`appendAndFlush` / `appendBatchAndFlush`，用于 user message / `turn/start` / control gate / retry / withdraw / compaction）：落盘后才更新内存与通知，失败无副作用
  - 流式（`append` / `appendBatch`，用于 assistant / toolResult / `turn/end`）：同步推内存供 projector 富化并异步串行落盘；失败短路后续写入、回调 `onPersistError` 触发 abort 并在结算后驱逐 runner；`TurnRunner` 结束前 `flush()`
- restore 先经 `repairLog` 为未闭合 turn 幂等补写 error toolResult 与 `turn/end(aborted)`，再 fold
- `onCommit` 在落盘后（事务型）或同步提交时（流式）于通知订阅者前派发 `session/event`；`getActiveSessionEvents(sessionId)` 供 `ChatChannel` 零缝隙重放
- **控制事件（重启点）**：`turn/retried`、`turn/withdrawn`、`compaction/applied`，restore 时按语义重建
  - withdraw：`turn/withdrawn {seq}` 锚定被撤回 user message，fold 推导废弃区间；末轮已被 digest 覆盖时拒绝
  - compaction：由 `compaction` 插件订阅 `agent/turn/after`（常规 75% 触发，跳过失败/中止末轮）与 `agent/context/compact`（`prepareRequest` 85% 预检与 `isContextOverflow` 响应式自愈，最多 2 次恢复并带缩容守卫）
    - 超过 90% 硬上限或强制模式解除 `20 prompt / 40 turn` 否决，按原子消息单元与可用预算切分；摘要预算为 context tokens 的 5%（clamp 1500–16000）与输出上限取 min，高压失败回退机械拼接
- **全局工具输出守卫**：`bridge` 在 `agent.afterToolCall` 拦截超 32KB 文本输出，按行做 30% Head + 70% Tail 截断（不动 `details`），非 `read_file` 输出经 `FsPort` 落盘 `.spherse/tmp/tool-outputs/` 供分页回查
- **control 事件持久化**：审批 / 问答 gate 的 `control/requested` / `control/resolved` 经 `persistingControlSink` 走 `appendAndFlush`（persist → emit，wire 附 seq）
  - `SessionControlBus` 分 `opening` 与 `pending` 两阶段：落盘完成前不启超时定时器，提前到达的 `resolve`/`rejectAll` 串行收敛在落盘后
  - 落盘失败不放行（等待方收 rejection 终态），通知失败仅降级；abort 时 `rejectAll` 对已落盘请求补发 `resolved {aborted}`
- pi 事件流三分（`bridge/`）：delta 直连 sink（sanitizer → log → persist → sink）；落盘事实进 `session/event`；工具否决桥到 `agent/tool/before` / `agent/tool/after`

## 生命周期与数据层

- **配置热重载**：agent 更新发 `agent/updated` 标记活跃会话 reload pending；下一 turn 前 `applyReload` 重装贡献并派发 `agent/reload`（失败保留旧配置，不中断在跑 turn）
  - `mcp.json` 保存同时发 `agent/updated` 与 `agent/config-changed(mcp)`（使连接缓存失效）
  - 磁盘同步热刷新：`ProjectService.applySyncedConfig`/`reloadConfig`（保本地 `id` 并发 `project/updated`）、`AgentsService.reconcileFromDisk`（增量对账，远端删不删 `sessions/`）、`MemoryService.reloadAgent`（关旧 store 并清 `retiring`）
- **store 分层**：`FsPort` 契约与 `OpfsFsPort`/`NodeFsPort` 归属 `@spherse/storage`（[ADR-0024](../../dev/decisions/0024-storage-package-opfs-gateway.md)）；core `store/` 放领域端口与 JSONL，`node/` 放迁移器与运行期能力
  - `@spherse/storage/opfs` 经单队列 `OpfsDriver` 串行并在队列释锁后发 `FsWatchEvent`（[ADR-0019](../../dev/decisions/0019-unified-fs-watch-events.md)）
  - `SessionStorePort` 与 `MemoryStorePort` 均为纯异步接口，`close()` 排空写队列后对后续调用抛 `StoreClosedError`
- **聚合根约束**：`AgentsService` 持 `Map<agentId, AgentStore>`（聚合 profile / sessions / triggers / skills / mcp），记忆 store 由 `MemoryService` 惰性持有；store 不持运行时状态，聚合根仅暴露 getter
- **变更事件**（经 `@spherse/rpc/bus` 转发至 RPC bus 对应通道）：
  - `agents` 发 `agent/created` / `agent/updated` / `agent/deleted`（删前广播）/ `agent/delete-completed`（删后观察）与 `session/updated`
  - `project` 提供 `fs/changed`：按项目隔离域引用计数懒启停 `fsPort.watch`（0→1 启动、1→0 或关闭停止；不支持或失败在 `ctx.on` 同步抛错；不支持 root `app.ctx` 或 `global: true`）

### 写门面（`project`）

统一执行规范化（`toProjectRelativePath`）+ `serverAccessPolicy` 断言 + per-path `FileWriteMutex` + `fsPort` 写（锁 key 与传参均为规范形）：

- `writeFile` / `writeBinaryFile` / `appendFile` / `updateIndex`（`AGENTS.md`）：编辑保存、主题、二进制与追加写入
- `saveAttachment` / `deleteAttachment`：附件魔数校验、8-hex 命名落盘与防删目录删除
- `assertUploadDir` / `uploadFile`：通用文件上传（拒绝 `.spherse` 子树、同目录互斥与大小写不敏感去重命名）
- `createEntry`（mkdir | touch）、`deletePath`（缺文件 no-op）、`renamePath`（同目录；同实体仅大小写变更放行）、`copyFileWithin`（源 `assertRead`、目标 `assertWrite`）

锁只防撕裂；语义冲突由前端 dirty 状态 + fs.watch 兜底。

### AgentProfile 与日志

- `AgentProfile` 解析自 `.spherse/agents/{agent-slug}/profile.md`：`id`、`createdAt`、`slug` 不可变；`filePath` 与 `context` 均为项目内相对 POSIX 路径；未声明 `tools` 默认不分配工具
- `AgentStore.saveProfile()` 写盘并刷新内存缓存；直接调底层 `save()` 只写盘不刷新
- core 内统一用 `ctx.logger`（带 `[组件名]` 前缀）；store 日志经 `loggerOf(ctx)` 接入；宿主 `Logger` 经 `createAgentHost({ logger })` 注入（未传则 silent）；`message_update` 不打日志
