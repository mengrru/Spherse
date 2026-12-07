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
- 项目内一切 `use()` 经 project fiber 的 ctx，组件才随 project 一起销毁；会话 fiber 由 `sessions` 用构造时捕获的 ctx 创建
- 服务是稳定身份：运行期禁止 re-provide（re-provide 会重载整棵依赖树）；`models` 的 key 与自定义 provider 走原地更新
- 服务间依赖一律经 `inject` 声明且 required；可选依赖按 [capabilities.md](capabilities.md)「可选依赖」处理

## 服务清单

| 服务 | 作用域 | 提供者 | 职责 |
|---|---|---|---|
| `logger` | app | `createAgentHost` | cordis 内置 logger；exporter 桥接宿主 `Logger` |
| `models` | app | `ModelsService` | `ModelCatalog`：模型目录、chat stream、图片模型；`configure()` 原地更新 key / 自定义 provider / 图片配置 |
| `fs`、`sessionStore`、`memoryStore` | project | `PlatformStorageComponent` | 三个平台端口：`FsPort`（Node：`NodeFsPort`；browser：`OpfsFsPort`）与两个 store 工厂（默认均为基于 `FsPort` 的 `JsonlSessionStore` / `JsonlMemoryStore`，见 [ADR-0022](../../dev/decisions/0022-jsonl-session-memory-storage.md)） |
| `project` | project | `ProjectService` | 项目配置、skills、AGENTS.md / CHANGELOG、写门面、`fs/changed` 文件变更事件懒监听；持有 storage 选项与 `FileWriteMutex` |
| `access` | project | `AccessService` | `register(rule)` 返回 disposer；`forAgent(profile)` 与 `serverPolicy()` 两个策略视图 |
| `agents` | project | `AgentsService` | `AgentStore` 聚合、agent CRUD；发 `agent/*` 与 `session/updated` |
| `sessions` | project | `SessionsService` | 会话池、单飞 restore、会话目录查询、runConfig、`delete`（删会话）；发 `session/event` / `session/closed` |
| `session` | session | `SessionComponent` | `SessionRunner`：pi `Agent` 的唯一持有者 |
| `memory` | project | `MemoryService`（`memory` 插件 provide） | 每个 agent 一份惰性创建的记忆 store：`get` / `update` / `listEntries` / `updateEntry` / `deleteEntry` 与给工具用的 `store(agentId)`。两种情形下所有入口抛 `NotFoundError`、不新建 store：agent 的删除已开始（`beforeDelete` 关掉它的 store 之后），或服务已卸载 |
| `mcp`、`triggers`、`data` | project | 对应能力插件 | 连接管理 / 调度 / `DataStore`；消费方经 `inject` 声明可选依赖（见 [capabilities.md](capabilities.md)「可选依赖」） |

- inject 声明：`project` → `fs`、`models`；`access` → `project`；`agents` → `project`、`sessionStore`；`sessions` → `agents`、`models`；`memory` → `agents`、`project`、`memoryStore`；`session` → `sessions`、`agents`、`project`、`access`、`models`
- 激活顺序由 inject 决定，与插件数组顺序无关；数组顺序只决定启动先后

## 装配时序

- `createAgentHost({ logger? })`（`host/create-agent-host.ts`，async）：`new Context()` → 注册 logger exporter → 在 `agent-host` 子组件内 `use(ModelsService)` 并校验 ACTIVE → 返回 `{ ctx, models, dispose }`
- `openProject(app.ctx, options)`（`host/open-project.ts`）：对 `PROJECT_SERVICES` 逐个 `isolate` → `use(ProjectComponent)` → `await fiber`，失败则 dispose 级联关闭并 reject
  - `ProjectComponent.apply` 是 async：逐个 `await ctx.use(子组件)` 并校验 `state === ACTIVE`，否则抛错并指明组件名与它在等待的服务
    - 校验在 `utils/assert-active.ts`（`assertActive`）：只报未就绪的依赖，已经 ACTIVE 的 fiber 直接通过
  - 顺序：平台存储 → `project`（异步 open / create）→ `access` → `agents` → `sessions` → 新项目时 `initPresets` → 按数组顺序逐个能力插件
  - 选项：`projectRoot`、`projectName?`、`runConfig?`、`storage`（`ProjectStorageOptions`）、`plugins?`（数组或 `builtin => list` 函数）
    - 函数形态拿到的内置清单：`openProject` 传 `BUILTIN_PROJECT_PLUGINS`（browser 清单，无 `run_command`）；`createProject` 传含 `run_command` 的 Node 清单，并把外部插件追加在函数返回值之后
    - 数组形态是完全接管：`createProject` 不再装载外部插件
  - 返回 `OpenProjectHandle`：`ctx`、`fiber`、四个核心服务句柄、`deleteAgent`、`pluginLoadReport?`；项目级宿主组件（如 RPC 方法组）直接挂在 `handle.ctx` 上，随项目 fiber 级联销毁
- 根入口（browser-safe）导出 `createAgentHost` / `openProject` / `assertActive` 与类型 `AgentHost` / `ModelsHandle` / `SessionsService` / `TriggerService` / `MemoryService`；装配层 `host/` 没有对应子路径，相关导出都在根入口；导出面清单见 `packages/core/README.md`「包形态」
- 逐个 await 并校验 ACTIVE 的原因：`await` 一个 inject 未满足的 PENDING fiber 会立即返回，不校验则子组件失败静默
- 两种形态共用同一套组件，差异只在平台插件：
  - desktop / server：`createProject(app, { projectRoot, ... })`（`/node` 子路径）= 一次性 `node:sqlite` 存量迁移 + Node 默认 storage（`NodeFsPort` + JSONL store 工厂）+ 内置插件 + `run_command` + 外部插件 → `openProject`
  - browser：`openProject(app.ctx, { storage: { fs: OpfsFsPort } })`（未传工厂时默认补齐 JSONL store 工厂），用缺省的 `BUILTIN_PROJECT_PLUGINS`，不含 `run_command` 与外部插件
- 会话装配（创建 / 恢复 / reload）：`SessionRunner` 派发 7 个贡献事件并合并（规则见 [capabilities.md](capabilities.md)），随后构造 pi `Agent`

## 关闭时序

- 项目关闭 = `await handle.fiber.dispose()`：依赖方先卸载，父组件自身的 effect 不等子 fiber 排空
  - 会话 fiber：`SessionRunner.dispose()` = abort 在跑的 turn → 等待 settle（上限 10s，超时强制释放并记 error）→ 派发 `session/closed` → 摘 control sink
    - 关闭导致的 abort 不派发 `agent/turn/after`；用户主动 abort 的 turn 照常派发
  - 插件服务随依赖链先行关闭：`triggers`（inject sessions）停调度并清空 in-progress 记录（在跑的触发器 run 随会话 fiber 排空）、`mcp` 关闭全部连接、`memory` 关闭全部记忆 store
  - `sessions` 清理会话池 → `agents` 异步排空并关闭 per-agent 的 session store → `project` 释放配置与 skill store
  - 关资源的逻辑必须放进被依赖服务的 disposer，不能放在父组件的「排空后清理」effect 里
- 删除 agent = `AgentsService.delete()`，顺序固定：
  1. 跑完经 `agents.beforeDelete(drain)` 登记的步骤（按登记顺序）：`sessions` 登记 `evictAgent`（排空该 agent 的会话 fiber），`memory` 登记关闭并丢弃该 agent 的记忆 store（失败只记 error，不阻断删除）
  2. 广播 `agent/deleted`——在删除之前，处理器才能读到配置做级联清理
  3. 关闭 session store 并删除 agent 目录
  4. 观察 `agent/delete-completed`
  - `delete()` 自身安全：排空由登记的 drain 完成，调用方无需在删除前自行排空
- server 关停在 registry / fastify 之后调用 `host.dispose()`（见 [server.md](server.md)）

## 会话运行时

- `SessionRunner`（`services/session/session-runner.ts`）是唯一读写 pi `Agent` 状态的地方；turn 编排在 `TurnRunner`，事件契约在 `services/session/events.ts`
  - 同一 session 并发 `sendMessage` / `retryLastTurn` 抛 `ValidationError`（in-flight guard）；关闭开始后拒绝新 turn
  - `sessions` 是会话池：`restoreSession` single-flight + 双级发布核验（store 级 admission 重检 + manager 级失效标记），跨 agentId 不合并不静默成功
  - `releaseSession` 是空闲释放入口（busy 拒绝返回 false）；`destroySession` 返回排空 Promise（后台完成），`evictAgent` 等待排空
  - `delete(agentId, sessionId)` 删会话：未知 agent no-op、不等排空（失败只记日志）、立即归档；会话属于别的 agent（活动或在途 restore 中）时抛 `NotFoundError`，不排空也不归档
- **SessionEventLog 是消息唯一真相**（`services/sessions/event-log.ts`）：基于异步 `SessionStorePort` 追加到 per-session 分 Chunk JSONL，fold 结果单向同步给 pi 的内存数组，内存可随时丢弃重建（为什么见 [ADR-0001](../../dev/decisions/0001-event-log-fold.md) 与 [ADR-0022](../../dev/decisions/0022-jsonl-session-memory-storage.md)）
  - 双写路径与不变量：`seq` 在单个 session log 内从 0 连续（由共享 `seqCursor` 统一分配，双路径交错也保序），`open` 校验损坏即抛；事务型 `appendAndFlush` / `appendBatchAndFlush`（用户消息、turn/start、control gate、retry/withdraw/compaction 等）写盘成功后才更新内存与通知，失败无副作用；流式 `append` / `appendBatch`（assistant/toolResult/turn/end）同步推进内存供 projector 富化并异步串行写盘，落盘失败短路后续写入、回调 `onPersistError` 触发 abort 并在 turn 结算后驱逐分叉 runner；`TurnRunner` 结束前 `flush()`
  - restore 先 `repairLog` 为未闭合 turn 持久化补写合成 error toolResult 与 `turn/end(aborted)`（二次恢复幂等），再 fold
  - `onCommit` 钩子在落盘后（事务型）或同步提交时（流式）通知订阅者前派发 `session/event`（观察类事件）
  - `SessionsService.getActiveSessionEvents(sessionId)` 对已激活会话提供同步只读事件快照（返回 `null` 表示未激活/已驱逐），支撑 RPC `ChatChannel` 零缝隙游标重放
- **控制事件（重启点）**：`turn/retried`、`turn/withdrawn`、`compaction/applied`，restore 时按语义重建；WS 协议不受存储格式影响
  - withdraw：`turn/withdrawn {seq}` 锚定被撤回的 user message，fold 从日志推导废弃区间；末轮已被 digest 覆盖时拒绝撤回
  - compaction 由 compaction 插件在 `agent/turn/after` 触发，摘要经 `TurnEnd.summarize`（基础 streamFn，不走 streamDecorator）
    摘要预算为压缩时 context tokens 的 5%（clamp 1500–16000），再与模型输出上限取 min；失败且 tokens ≤ 90% window 跳过本轮，> 90% 回退机械拼接
- **control 事件落库**：审批 / 问答 gate 的 `control/requested` / `control/resolved` 经 `persistingControlSink` 全部走事务型 `appendAndFlush`（persist → emit，wire 附 seq）；`SessionControlBus` 区分 `opening` 与 `pending` 两阶段，在 `control/requested` 落盘完成前不启动超时定时器、并将提前到达的 `resolve`/`rejectAll` 串行收敛在落盘之后
  - 落库失败不释放决策（等待方收 rejection 终态），落库成功后的通知失败只降级不回滚；abort 的 `rejectAll` 对每个已落盘请求补发 `resolved {aborted}`
- pi 事件流三分（`bridge/`）：delta 直连 sink（log → sanitizer → persist → sink，不进 cordis）；落库事实进 `session/event`；工具否决点经 pi 钩子桥到 `agent/tool/before` / `agent/tool/after`

## 生命周期

- **配置热重载**：agent 更新后 `agents` 发 `agent/updated`，`sessions` 给该 agent 的活跃会话标记 reload pending
  - 下一轮 `sendMessage` / `retryLastTurn` 前执行 `applyReload`：重新装配贡献、重建 systemPrompt / tools / streamFn，最后派发 `agent/reload`
  - reload 失败保留旧配置不中断对话；进行中的 turn 不受影响
  - `mcp.json` 保存同时发 `agent/updated`（触发 reload）与 `agent/config-changed(mcp)`（使连接缓存失效）

## 数据层

- store 分两层：`store/` 是端口接口、全端共享的 JSONL store（`JsonlSessionStore` / `JsonlMemoryStore`）与 browser `OpfsFsPort`，`node/` 是 Node 专属实现（`NodeFsPort` 与存量 `.db` 迁移器 `sqlite-migrator.ts`）；共享层不 import `node:*`（决策见 [ADR-0022](../../dev/decisions/0022-jsonl-session-memory-storage.md)）
  - `OpfsFsPort` 支持 `watch`（`capabilities.watch = true`，通过拦截写原语派发 `FsWatchEvent`，目录复合操作顶层收敛），写流出错时调用 `writable.abort()` 释放 OPFS 文件锁，与 `NodeFsPort.watch` 共用端口契约（为什么见 [ADR-0019](../../dev/decisions/0019-unified-fs-watch-events.md)）
  - `SessionStorePort` 与 `MemoryStorePort` 均为纯异步接口，显式 `close()` 排空在途写队列后对后续调用抛 `StoreClosedError`
- `AgentsService` 持有 `Map<agentId, AgentStore>`，每个 `AgentStore` 聚合 profile / sessions / triggers / skills / mcp 子 store；记忆 store 不在其中，由 `MemoryService` 按 agent 惰性创建并持有；`ProjectService` 持 `ProjectConfigStore` 与 `SkillStore`
- **store 只管存储**：不持有运行时状态（如活跃会话实例）；聚合根不逐个 wrap 子 store 方法，只暴露 getter
- **变更事件**：agent CRUD 发 `agent/created` / `agent/updated` / `agent/deleted`（删除前广播）/ `agent/delete-completed`（删除后观察）；session 写库（创建 / 重命名 / 归档）经 `AgentStore` 的回调冒泡为 `session/updated`；文件变更由 `ProjectService` 提供 `fs/changed`（经 cordis `internal/listener` 按项目隔离域引用计数懒启停 `fsPort.watch("", …)`，0→1 启动、1→0 或项目关闭停止；底层不支持或启动失败时在 `ctx.on` 处同步抛错）
  - 消费方经 `ctx.on` 订阅：`@spherse/rpc/bus` 的通道组件把它们转成 RPC bus 的 `agent` / `session` / `fs-watch` 通道
  - `agent/delete-completed` 派发时 agent 已不存在；`fs/changed` 仅支持项目作用域订阅，不支持 root `app.ctx` 或 `{ global: true }`

### 写门面（`project`）

写入门面 = 规范化（`toProjectRelativePath`）+ `serverAccessPolicy` 断言 + per-path `FileWriteMutex` + `fsPort` 写；锁 key 与传给 `fsPort` 的路径都是规范形（项目内相对 POSIX 路径）：

- `writeFile` / `writeBinaryFile` / `appendFile`：编辑保存、主题、附件上传、追加类写入
- `updateIndex`（`AGENTS.md`，经 `writeFile`）与 `appendChangelog`（追加 `CHANGELOG.md`，经 `appendFile`）：同样过策略与锁
- `createEntry`（mkdir | touch）、`deletePath`（缺文件 no-op）、`renamePath`（同目录；同实体仅大小写变更放行）
- `copyFileWithin`：图片导出；源端 `assertRead`、目标端 `assertWrite`

锁只保证不撕裂；语义冲突由前端 dirty 状态 + fs.watch 兜底。

### AgentProfile

- 从 `.spherse/agents/{agent-slug}/profile.md` 解析；`id`（UUID）、`createdAt`、`slug` 创建后不可变；`filePath` 是项目内相对 POSIX 路径
- `context` 字段声明项目内相对路径，构建 system prompt 时注入 Pre-loaded Context
- `AgentStore.saveProfile()` 写盘后同步刷新内存缓存；直接调底层 store 的 `save()` 只写盘不刷新
- profile 未声明 `tools` 时默认不分配任何工具

## 日志

- core 内一律用 `ctx.logger`（cordis logger，printf 风格）；store 的 pino 风格日志经 `loggerOf(ctx)` 接入（`trace` 丢弃、`fatal` 映射 error）
  - exporter 输出每行带 `[组件名]` 前缀——name 是发日志的 fiber 组件名（如 `[agents]`），不是项目标识
- 宿主 `Logger`（pino 风格）经 `createAgentHost({ logger })` 的 exporter 桥接接入；未传时为 silent logger，fiber 内错误不可见
- agent loop 事件（run / turn / 工具调用的 start 与 end）由 bridge 记录，`message_update` 不打日志
