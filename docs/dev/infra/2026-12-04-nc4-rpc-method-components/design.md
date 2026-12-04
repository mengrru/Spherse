# Design: NC4——RPC 方法组组件化与兼容门面删除

- 日期：2026-12-04
- 状态：implemented（2026-12-05）并经实施 review（反馈已处理，见文末「实施 review 处理记录」）；根 `npm run verify` 全绿。设计阶段经两轮 sub agent review。实施与本文不一致之处同样记在文末。
- 分支：`refactor/nc4-rpc-components-cbfa65`，自 `origin/dev`（86de40bd）
- 关联：
  - `docs/dev/infra/2026-12-03-new-core-cordis-runtime/design.md`（new-core 设计；D-NC18 / D-NC20 把本文的内容留给 rpc 线，本文完成其步骤 8）
  - `docs/dev/investigation/2026-12-04-cordis-late-mount-optional-groups/README.md`（本文「实测 #n」指该篇断言；「前篇 #n」指 2026-12-03 的 18 项断言）
  - ADR-0012（chat hub 生命周期）、ADR-0016（cordis 为唯一扩展机制）
- 路径约定：`core/...` 指 `packages/core/src/...`，`rpc/...` 指 `packages/rpc/src/...`，`server/...` 指 `packages/server/src/...`，`browser/...` 指 `packages/browser/src/worker/...`

## 1. 背景与目标

new-core 重写把 agent 运行时换成了 cordis，但 RPC 链路仍然经一个过渡期的兼容门面（`core/compat/`）取服务：RPC 的方法组是一张启动时拼好的全局表，每个 handler 自己经 `resolveProject(projectId)` 拿到门面再转发。门面、「为 RPC 保形」的 `/host` 子路径、两形态各一份的 bus 接线与模型配置 glue，都是那次重写留下的过渡物。

NC4 的目标：

1. **RPC 方法组是 cordis 组件**。项目级的方法组挂在项目 ctx 上，用 `inject` 声明所需的服务；依赖的服务不在时不注册，随插件的装卸自动启停。
2. **bus 接线与模型配置归一化只有一份实现**，server 与 browser 各自挂载，平台细节经配置注入。
3. **删除过渡物**：`core/compat/`、`/host` 子路径、`SessionManager` / `TriggerManager` 别名。core 不再有任何只为 RPC 保形的代码。
4. **memory 服务化**，补齐 new-core 设计未达成的目标 3「memory 不再渗漏进核心门面」。
5. **wire 协议不变**（只新增一个方法）。

非目标：

- 不合并 server 的 `ProjectRegistry` 与 browser 的 `BrowserProjectRegistry`（D-N4-9）。
- 不改变 MCP 配置的归属（`agents.getMcp` / `updateMcp` 仍经 `agents`）。
- 不设计外部插件贡献 RPC 方法的机制。
- 不改前端对「能力缺席」的展示（是否加最小的前端消费方，见 O-N4-1）。

## 2. 现状盘点（dev @ 86de40bd）

### 2.1 方法表与派发

- 方法表在启动时拼好：基座九组共 70 个方法（`rpc/methods/registry.ts`），server 加 skills / marketplace 两组 8 个，browser 加 skills / attachments / browser 三组 7 个（其中 3 个 skills 方法与 server 同名）。重名即抛，之后只读。
- 每个连接一个 `RpcDispatcher({ methods, ctx })`（`server/rpc/ws-rpc.ts:60-66`、`browser/rpc-app.ts:113-133`）。handler 签名统一为 `(params, ctx, conn)`，自己经 `ctx.resolveProject(projectId)` 取 `RpcProjectContext { runtime, projectManager, sessionRuntime, triggerManager }`（`rpc/context.ts:86-91`）。
- 基座 70 个方法里 58 个是项目级的，12 个是宿主级的（chat 5、connection 3、settings 4）。项目级的 58 个里 43 个经 `projectManager`（30）或 `runtime.*`（13）取数，15 个直接用服务本体（`sessionRuntime` 5、`triggerManager` 10）。门面成员绝大多数是一行转发，例外是 `deleteSession`、`onAgentChange`、`shutdown` 三处带编排。
- `registerRpcMethodGroups`（`rpc/host-bridge.ts`）把方法表 provide 到 `HostServiceKey.rpcMethods`：生产代码只有 server 一个调用点，browser 完全不用，没有第二个读者。

### 2.2 「可选方法组」现在并不可选

- 两种形态的内置插件清单都含 trigger 与 data（`core/host/open-project.ts:14-25`），所以 `triggers.*` 与 `data.*` 默认一定存在。
- 缺席时的表现有三种：`triggers.*` 是 -32603（门面 getter 抛普通 `Error`，`core/compat/project-runtime.ts:48-52`），`data.*` 是 102（`rpc/methods/content.ts:48-53`），memory 的 5 个方法则照常可用——记忆读写归 `agents` 服务（`core/services/agents/agents-service.ts:272-325`），memory 插件只贡献工具与 block，不提供任何服务。
- 前端不处理 -32601（`packages/app/src/lib/rpc/api-adapter.ts:31-43`），也没有任何途径查询哪些方法可用。

### 2.3 兼容门面的三类消费方

| 消费方 | 用到的门面成员 |
|---|---|
| RPC 方法组（含 server / browser 的宿主组） | `projectManager.*`、`runtime.deleteSession` / `updateAgent` / `deleteAgent` / `updateAgentMcp` / 记忆 5 个、`sessionRuntime`、`triggerManager`、`runtime.dataStore` |
| 两形态的 bus 接线（`server/bus/bus-channels.ts`、`browser/bus.ts`） | `projectManager.onAgentChange` / `onSessionChange`、`triggerManager.on` / `off`、`getFsPort` |
| server 的 `ProjectRegistry`、browser 的 `BrowserProjectRegistry`、server 的五个资源面路由 | `getRootPath`、`regenerateProjectId`、`shutdown`、`writeBinaryFile` / `deletePath` / `copyFileWithin`、runConfig 的三个 setter |

### 2.4 两形态重复的 glue

| 类别 | 内容 |
|---|---|
| 逐字相同 | bus 的 trigger / agent / session 三路映射与载荷变换；模型配置的 6 个纯函数、`sanitize`、key 三态合并、apply 顺序；registry 的 runConfig 扇出；`resolveProject`；`RpcBusSource` 适配；方法表合并与重名检查的循环（共 4 份）；`skills.create` / `skills.list` 的 handler 体 |
| 形状相同、来源不同 | `skills.listMarketplace`（manifest 来源：server 走 marketplace service，browser 走模块级 fetch 缓存） |
| 结构相同、平台细节不同 | 模型配置 store（同步文件 vs 异步 OPFS）；项目打开（`createProject` vs `openProject` + 惰性 store + 就绪屏障）；项目列表持久化（内存 vs OPFS，且被 service worker 直接解析） |
| 本来就不同 | `/ws/rpc`、`/api/rpc-debug`、auth、`fs-watch`、`debug` 通道（server）；SharedWorker 入口、Blob 附件、`browser.*`（browser） |

### 2.5 盘点中发现的缺陷

1. **trigger 订阅不释放 effect**。两端 detach 都只调 `triggers.off(handler)`，丢掉了 `on()` 返回的 disposer；`TriggerService.on` 把监听器登记在调用方 ctx 的 effect 上（`core/plugins/trigger/trigger-service.ts:44-49`），`off` 只从 emitter 删监听器，effect 留到项目 fiber 销毁才跑。
2. **browser 移除项目不通知 chat hub**。`BrowserProjectRegistry.remove` 只 forget + shutdown（`browser/registry.ts:300-325`），ADR-0012 的「摘除 → 通知 hub → shutdown」只在 server 成立（`server/src/index.ts:136`）。
3. **server 的未知 bus 通道落入 debug 订阅**。`attachBusChannel` 没有 default 分支（`server/bus/bus-channels.ts:55-148`），browser 是明确拒绝。

另有两处小问题顺手处理：`rpc/methods/triggers.ts:2` import 的 `nanoid` 没有在 `rpc/package.json` 声明；`rpc/testing.ts:1` 顶层 import vitest。

## 3. 决策

| 编号 | 决策 | 状态 |
|---|---|---|
| D-N4-1 | **两级注册**。项目级方法由挂在项目 ctx 上的组件提供，宿主级方法挂在 app ctx 上；dispatcher 按「项目级方法索引 + `projectId`」路由 | 已拍板（2026-12-04 讨论） |
| D-N4-2 | **方法组是对象组件**（`{ name, inject, apply }`）。`@spherse/rpc` 不直接依赖 cordis 运行时，也不做模块增强 | 沿用 ADR-0016 |
| D-N4-3 | **注册中心不是 cordis 服务**：它是挂载函数持有的普通对象（`methods` 与 `channels` 两张表），经组件配置传给各个组。`inject` 只用来声明对 core 服务的依赖；登记是登记方 fiber 的 effect，随其销毁撤销 | 实测 N4 / N9；review 修订 |
| D-N4-4 | **「可选」= `inject` 一个由能力插件提供的服务**。服务不在，组停在 PENDING、不注册；此时调用得 -32601 | 已拍板（2026-12-04 讨论）；实测 N3 / N4 |
| D-N4-5 | **新增 `connection.capabilities`**，一次返回宿主级与各项目的方法清单 | 已拍板（2026-12-04 讨论） |
| D-N4-6 | **memory 服务化**：`memory` 服务由 memory 插件 provide，拥有每个 agent 的记忆 store；`AgentsService` 不再有记忆方法，也不再 inject `memoryStore` | 已拍板（2026-12-04 讨论） |
| D-N4-7 | **模型配置只有一份实现**：store 同步创建、`applyUpdate` 异步且串行、持久化经配置注入；宿主用工厂函数造出端口对象，经配置交给 settings 组；Node 的文件适配器留在 `@spherse/server` | 已拍板（2026-12-04 讨论）；review 补「串行」 |
| D-N4-8 | **bus：共享的通道组件只做「core 事件 → 通道」的映射**，宿主专属通道是另外的组件，登记到同一张通道表；订阅用 `on()` 返回的 disposer 释放 | 已拍板（2026-12-04 讨论） |
| D-N4-9 | **不合并两个 registry**；它们改为持有 `OpenProjectHandle` 与该项目的方法表 | 已拍板（2026-12-04 讨论） |
| D-N4-10 | **wire 协议不变**（除新增 `connection.capabilities`）；错误码语义不变（-32602 / -32601 / 100），可选组缺席、不支持的通道、hub 相关错误除外 | — |
| D-N4-11 | **browser 移除项目时也关闭该项目上的 chat channel**，与 server 一致 | 已拍板（2026-12-04 讨论） |
| D-N4-12 | **`ChatSessionHub` 只经一个绑定了 `handle.sessions` 的窄接口被调用**：`attachProjectRpc` 下发 `{ startDetachedRun(agentId, sessionId, content) }`，组不接触 runtime 参数；连接 `sub` 与 `closeProject` 直接用 `handle.sessions`。`sessions.delete` 的编排下沉为 `SessionsService.delete()` | review 新增（C2），复审收窄 |
| D-N4-13 | **删除 `core/compat/`、`/host` 子路径、`SessionManager` / `TriggerManager` 别名与只为门面存在的类型**；`createAgentHost`、`assertActive` 与类型 `AgentHost` / `ModelsHandle` / `SessionsService` / `TriggerService` / `MemoryService` 进根入口；底层状态符号（`FIBER_STATE` 等）继续不导出；`core/host/` 目录保留 | 已拍板；review 补全清单 |
| D-N4-14 | **两边相同的 `skills.create` / `skills.list` 与形状相同的 `skills.listMarketplace` 下沉为基座组**，manifest 来源经配置注入 | 已拍板（2026-12-04 讨论） |
| D-N4-15 | **`data.*` 从 content 组拆成独立的可选组**（`inject: ["data"]`），基础组里不留「能力是否存在」的分支 | 沿用 new-core §4.8 |
| D-N4-16 | **不支持的 bus 通道统一报 -32000**（`ScopeNotSupported`）；未知项目仍报 100；`__global__` 这个 projectId 约定由 `@spherse/contracts` 导出常量（bus scope 的格式就定义在那里） | review 新增 |
| D-N4-17 | **记忆 store 的就绪由 `MemoryService` 自己等**：`MemoryStorePort` 增加可选的 `ready`，服务的读写入口是异步的；不再需要 browser 的记忆预热 | review 修订（取代 v1 的预热钩子） |

## 4. 架构

### 4.1 两级注册与 dispatcher 路由

```
app ctx（createAgentHost：models）
├─ models 服务
└─ 宿主级组（直接挂在 host.ctx 上）：connection、chat、settings-global、skills-marketplace、宿主专属

project fiber ctx（openProject → handle.ctx）
├─ core 的服务与能力插件
└─ 项目级组（直接挂在 handle.ctx 上）：sessions、agents、content、settings-project、debug、skills、宿主专属
   └─ 可选组：memory（inject memory）、triggers（inject triggers）、data（inject data）
```

- **RPC 层不 provide 任何服务**。v1 曾把注册中心、`chatHub`、`modelSettings` 做成服务并隔离作用域，review 的探针证明那条路有两处硬伤：app 作用域里 provide 的服务，项目作用域（兄弟子树）`inject` 不到；hub 以对象身份索引 channel，而每次 `ctx.sessions` 都返回新的 Proxy，与 `handle.sessions` 不是同一个对象。改成「普通对象 + 组件配置」之后这两个问题不存在，`@spherse/rpc` 也不需要任何模块增强。
- 组直接挂在 `handle.ctx`（`ProjectComponent` 这个 fiber 的 ctx）上，是能力插件的兄弟、项目 fiber 的子组件，随项目关闭级联销毁（实测 N9、`core/__tests__/host/open-project.test.ts:234-252`）。宿主级组直接挂在 `host.ctx` 上，随 `host.dispose()` 销毁。
- `inject` 只声明对 core 服务的依赖，类型来自 `@spherse/core` 已有的 `Context` 增强。

**dispatcher 的输入**从 `{ methods, ctx }` 变为 `{ appMethods, projectMethods, resolveProject, beforeCall?, logger }`，其中 `projectMethods` 是「项目级方法名 → 参数 schema」的索引，由宿主挂载的项目级组在启动时汇总一次。处理一帧 `call` 的顺序刻意保持与现状相同的错误码优先级：

1. `await beforeCall?.()`。browser 用它做 store 就绪屏障；抛错时保留 `RpcAppError` 的错误码，其余按 -32603 回包。放在查表之前，这样屏障等待期间即使组被卸载，也不会执行到旧的 handler。代价是 browser 上未知方法也要先等屏障，屏障拒绝时本来该回的 -32601 / -32602 会变成 -32603（app 的 store 在打开项目时才就绪，初始预热先于任何连接，实际不可达）。
2. 方法名在 `projectMethods` 里：校验参数（`params ?? {}`，-32602）→ `resolveProject(projectId)`（未命中抛 100）→ 项目的方法表里没有则 -32601（可选组缺席）。
3. 不在：查 `appMethods`，没有则 -32601 → 校验参数（`params ?? {}`，-32602）。
4. 执行 `handler(params ?? {}, conn)`。

缺省的 `params` 按 `{}` 校验，与现状一致：`connection.info`、`marketplace.projects` 这类方法不带参数也能调（`packages/app/src/lib/rpc/api-adapter.ts:500` 是唯一不带 params 的生产调用）。项目级方法缺 `params` 时 `projectId` 缺失，得到的仍是 -32602，而现状是校验错误逃出派发、不回包。

`projectMethods` 的作用是让「项目级方法缺 `projectId`」仍然报 -32602、「未知项目 + 参数非法」仍然先报 -32602，并且不让带 `projectId` 参数的宿主级方法（`connection.projectInfo`、`skills.listMarketplace`、`browser.removeProject`）被误路由。

handler 的签名从 `(params, ctx, conn)` 变为 `(params, conn)`：依赖在 `apply` 里经 `inject` 或配置取得并闭包。`RpcContext` / `RpcProjectContext` 端口类型删除。

宿主在启动时调用一次 `assertDisjointMethodNames(appMethods, projectMethods)`：两个层级同名时项目级优先、宿主级被静默遮蔽，必须在启动时暴露。

### 4.2 挂载函数

三个函数都在 `@spherse/rpc`，两种形态共用：

```ts
attachAppRpc<Extra>(hostCtx, { groups, channels?, config? }): Promise<RpcRegistry>
attachProjectRpc<Extra>(handle, { chatHub, groups, channels?, config? }): Promise<RpcRegistry>
closeProject(handle, chatHub, logger?): Promise<void>
```

- `attachAppRpc` 挂宿主级组：逐个 `hostCtx.use(group, { rpc: appRegistry, ...config })` 并 `await`，之后用 core 根入口的 `assertActive` 校验；不是 ACTIVE 就抛错（宿主级没有可选组）。
- `attachProjectRpc` 在 `openProject()` 返回之后调用，同一个 `handle` 只允许调用一次（重复调用抛错）。逐个 `handle.ctx.use(group, { rpc: registry, chat })` 并 `await`：**必需组**不是 ACTIVE 就抛错，调用方负责销毁项目 fiber；**可选组**的 PENDING 是正常状态（前篇 #16、实测 N5）。组的配置里固定带两样：注册表，以及 `chat`——一个绑定了 **`handle.sessions`** 的窄接口；宿主可以经 `config` 追加（`rpc` 与 `chat` 固定优先） `{ startDetachedRun(agentId, sessionId, content) }`。组不接触 runtime 参数，所以不可能把 `ctx.sessions`（每次访问都是新的 Proxy）误交给 hub（D-N4-12）。
- `closeProject`：先 `chatHub.closeRuntime(handle.sessions)`（异常只记日志，与现状一致），然后无论结果如何都 `await handle.fiber.dispose()`。项目 fiber 的销毁级联到全部项目级组（实测 N9）；store 由 `AgentsService` 与 `ProjectService` 各自的 disposer 关闭，门面 `shutdown` 里那步 `close()` 关的只是事件监听，不需要等价物。

组与通道的写法：

```ts
defineProjectGroup({ name, inject, optional?, methods: { "<method>": method(paramsSchema, (ctx, config) => handler) } })
defineChannel({ name, inject, optional?, channel, attach: (ctx, config, emit) => () => void })
defineChannels({ name, inject, optional?, channels: { "<channel>": (ctx, config, emit) => () => void } })
```

- `defineProjectGroup` 返回对象组件，同时带上 `methodSchemas`（方法名 → 参数 schema）供索引汇总；`apply` 里逐个把方法登记进 `config.rpc.methods`，登记是登记方 fiber 的 effect。一个组件可以同时提供多个通道（`agent` 与 `session` 就合在一个组件里）。可选组的 `inject` 必须全部是能力服务，一个都没有也抛错。
- **disposer 用 `apply` 里捕获的引用**，不在清理时重新解析服务（前篇约束 1）。
- `optional` 与 `inject` 的一致性在定义时与挂载时各校验一次：标成可选的组，所等的 inject 必须全部是能力服务（`memory` / `triggers` / `data`）；必需组停在 PENDING 直接抛错。挂载时对每个组件重跑一遍，手写的对象组件也逃不掉。这样「必需组误标可选」不会静默丢方法。
- 方法重名在 `register` 时抛错，组挂载失败（实测 N6）。
- `ChannelProvider = { attach(emit): () => void }`：`attach` 失败抛 `RpcAppError`（带错误码）；`detach` 必须幂等，并且在提供者销毁之后仍然可以被调用（连接的退订可能晚于项目的销毁）。

### 4.3 方法组清单

基座项目级组（`@spherse/rpc/methods`）：

| 组 | inject | 方法 | 说明 |
|---|---|---|---|
| `rpc-sessions` | `sessions` | `sessions.*` 11 个 | `sessions.delete` 调 `sessions.delete()`（见下）；`sessions.sendMessage` 调 `config.chat.startDetachedRun(agentId, sessionId, content)`，不接触 runtime 参数 |
| `rpc-agents` | `agents` | `agents.{list,get,getRaw,getTheme,create,update,delete,getMcp,updateMcp}` | `agents.delete` 即 `agents.delete()`（它自身先排空会话） |
| `rpc-content` | `project` | `content.*` 9 个 | 经 `project.fsPort` 与写门面；`fileTree` 维持现状 |
| `rpc-settings-project` | `project` | `settings.{getAiAccess,updateAiAccess,getWelcomePage,updateWelcomePage,getSidePanel,updateSidePanel,getTheme,updateTheme}` | 与模型配置无关的 8 个项目级设置 |
| `rpc-debug` | `sessions` | `debug.{turnContext,sessionEvents}` | |
| `rpc-skills` | `project` | `skills.{create,list}` | 从两形态下沉（D-N4-14） |
| `rpc-memory`（可选） | `memory` | `agents.{getMemoryConfig,updateMemoryConfig,listMemoryEntries,updateMemoryEntry,deleteMemoryEntry}` | 方法名不变；带走现有 `mapMemoryError` 的错误映射（`rpc/methods/agents.ts:6-13`） |
| `rpc-triggers`（可选） | `triggers` | `triggers.*` 9 个、`bus.emitTriggerEvent` | |
| `rpc-data`（可选） | `data` | `data.{read,mutate,rawSet,rawDelete}` | 原 102「data store not available」改为不注册 |

`sessions.delete`（D-N4-12）：现状是门面里的三步——取不到 agent 就静默 no-op；`destroySession` 不等待排空、失败只记日志；同步 `archiveSession`，RPC 立即回 `{ ok: true }`（`core/compat/project-runtime.ts:63-70`、`rpc/methods/sessions.ts:126-133`）。下沉为 `SessionsService.delete(agentId, sessionId)`，三步语义逐条保持：未知 agent 仍 no-op，不等待排空，立即归档。

基座宿主级组：

| 组 | inject | 配置 | 方法 |
|---|---|---|---|
| `rpc-connection` | — | `authRequired`、`appVersion`、`listProjects()`、`listProjectMethods()`（`app` 直接读 `config.rpc.methods`；`projectInfo` 用 `listProjects()` 的结果） | `connection.{info,projects,projectInfo,capabilities}` |
| `rpc-chat` | — | — | `chat.*` 5 个 |
| `rpc-settings-global` | `models` | `modelSettings`（端口对象） | `settings.{supportedProviders,imageProviders,getModels,updateModels}` |
| `rpc-skills-marketplace` | — | `listMarketplace()` | `skills.listMarketplace` |

宿主专属：

| 形态 | 层级 | 组 / 通道 | 内容 |
|---|---|---|---|
| server | 项目 | `rpc-skills-install`（inject `project`；配置 `skillsMarketplace`） | `skills.{install,installMarketplace}` |
| server | 宿主 | `rpc-marketplace` | `marketplace.{projects,installProject,prompts}` |
| server | 项目 | 通道 `fs-watch`（配置 `fsWatch`） | 复用现有 `acquireFsWatch`；每次订阅把「获取 watcher → 释放」登记为组件 ctx 的 effect，退订或项目关闭都会释放 |
| server | 宿主 | 通道 `debug` | 复用现有 debug sink |
| browser | 项目 | `rpc-attachments`（inject `project`） | `attachments.{upload,delete}` |
| browser | 宿主 | `rpc-browser-projects` | `browser.{createProject,removeProject}` |

契约图 `rpcMethodSchemas` 的宿主专属清单随之调整：server 专属从 8 个变为 5 个，`skills.create` / `skills.list` / `skills.listMarketplace` 进入基座；基座共 74 个（含新增的 `connection.capabilities`）。

### 4.4 可选组与能力查询

- 可选组是 `rpc-memory`、`rpc-triggers`、`rpc-data`。插件不在，组停在 PENDING；插件到场，组自动激活并注册；插件卸载，组先卸载、方法摘除、回到 PENDING（实测 N3 / N4）。这就是 new-core 设计 §8 给 NC4 定的出口判据。
- 缺席时调用这些方法得 -32601（原来是 -32603 或 102）。
- `connection.capabilities`：参数 `{}`，结果 `{ app: string[], projects: Array<{ projectId: string, methods: string[] }> }`。`app` 是宿主级方法名；`projects` 由宿主配置的 `listProjectMethods()` 现算，读的是活表而不是快照。前端在需要时查询。

### 4.5 bus

- 每个层级各有一张通道表 `channels: Map<channel, ChannelProvider>`，挂在 `attachAppRpc` / `attachProjectRpc` 返回的对象上。目前宿主级只有 server 的 `debug`。
- `RpcBusSource.attach(projectId, channel, emit)`：`projectId === GLOBAL_BUS_PROJECT_ID`（`"__global__"`，从 `@spherse/contracts` 导出，app 的 `bus-store.ts:43` 改用这个常量）查宿主级表，否则经 `resolveProject` 查项目的表。未知项目抛 `RpcAppError(100)`；通道不存在抛 `RpcAppError(-32000, "Unsupported bus channel: …")`（D-N4-16）。现有的 `{ ok: false }` 返回形式取消，失败一律抛错，由连接层经 `toAppError` 映射。
- 共享通道组件（`@spherse/rpc`）：

| 组件 | inject | 通道 | 实现 |
|---|---|---|---|
| `bus-agent-session-channels` | — | `agent`、`session` | attach 时在组件 ctx 上 `ctx.on` 订阅 `agent/created`、`agent/updated`、`agent/delete-completed` 与 `session/updated`，detach 时调用 `ctx.on` 返回的 disposer。载荷与现状一致 |
| `bus-trigger-channel`（可选） | `triggers` | `trigger` | attach 时对四种 trigger 事件调 `triggers.on`，detach 时调用它们返回的 disposer（修复 2.5 的缺陷 1） |

  实测 N8：挂在项目 ctx 上的监听器能收到本项目的事件、收不到别的项目的。两种 disposer 都幂等，且在 fiber 销毁之后调用是安全的（review 探针 3a / 3b）。
- 宿主专属通道：server 的 `fs-watch`（用 `project.fsPort.watch` 与现有的引用计数；`acquireFsWatch` 失败时抛 100）与 `debug`。browser 不提供这两个通道，订阅得到 -32000（原来是 100）。

### 4.6 模型配置

- 纯函数（归一化、key 合并、`applyModelSettings`）、store 与端口的实现从 server / browser 两处搬到 `rpc/model-settings/`，只剩一份。它们是普通函数，不是组件——没有生命周期，做成组件只会多一层作用域问题。
- store 的创建是同步的：`createModelSettingsStore({ initial, save? })`，宿主先把内容读好作为 `initial` 传入（server 同步读文件，browser 先 `await` OPFS）。`save` 省略时是纯内存 store（测试用）。
- `applyUpdate(request)` 是异步且串行的：store 内部用 promise 链把并发的 `applyUpdate` 排成队列，每一次都先 `await save(next)`，成功后才更新内存，失败则保留旧值并拒绝。链接续用 `.then(step, step)` 的写法（`core/node/sqlite-memory-store.ts:152-156` 有先例），一次写失败只拒绝那一次，不毒化后续的调用。`applyUpdate` 变异步是因为两份 store 有同一条不变量「先落盘、再更新内存，写失败保留旧值」，而落盘在一端同步、另一端异步，合成一份后只能以回调注入；串行化是因为 browser 现有的实现在 `prev` 与写回之间有 `await`，两次并发的 `settings.updateModels` 会互相覆盖，统一成异步后不能把这个竞态带进 server。
- 端口 `createModelSettingsPort({ store, models, onRunConfigChange, logger? })` 返回 `{ sanitize(), apply(request) }`，宿主把它经配置交给 `rpc-settings-global`。`apply` 的顺序不变：落盘 → `models.configure` → `onRunConfigChange` → 返回 `sanitize()`。
- runConfig 的扇出下沉为共享的 `createRunConfigFanout({ listProjects, logger? })`，语义取两形态 apply 路径的共同行为：`defaultModel` 为空不下发，`sampling` 与 `thinkingLevel` 无条件下发。宿主启动时先调一次 `fanout.onRunConfigChange(已存设置)`，之后打开新项目的 `runConfig` 取 `fanout.defaults()`。启动路径上两形态原有的差异（server 把空串交给 registry 的构造参数，browser 带守卫）一并消除，统一为「空即省略」；空串与省略在 `RunConfig` 解析上等价（`core/services/session/status.ts:43` 对空值跳过）。
- `@spherse/server` 保留并继续导出一个 Node 文件适配器 `createNodeModelSettingsStore({ filePath? })`（同步读写、tmp + rename 原子写）。desktop 的迁移脚本仍然向它要。现状两形态对损坏文件的容错不对等（server 把读文件、解析、归一化一起包在 try/catch 里回退默认，browser 只容忍缺失与解析失败）；新的 store 不吞错，Node 适配器自己保留回退。

### 4.7 memory 服务化

现状：记忆的读写方法是 `AgentsService` 的 5 个成员（`core/services/agents/agents-service.ts:272-325`），记忆 store 由 `AgentStore` 惰性创建并关闭（`core/store/agent-store.ts:146-160`）；memory 插件 `inject: ["agents"]`，工具经 `agents.get(agentId)?.memory` 伸进 agent 的 store（`core/plugins/memory/index.ts:27-33`）。

改为与 trigger、data 同一个模式——能力插件拥有自己的数据服务：

- 新增 `core/plugins/memory/memory-service.ts`：`MemoryService`，`inject = ["agents", "project", "memoryStore"]`（store 工厂需要 `project.fsPort`），每个 agent 一份惰性创建的 `MemoryStorePort`。
- 对外：`get`、`update`（切换 `memory.enabled` 仍写在该 agent 的 profile 上，经 `agents.updateFrontmatter`——现状 `updateMemory` 本来就是这样做的）、`listEntries`、`updateEntry`、`deleteEntry`，以及给工具用的 `store(agentId)`。除 `get` / `update` 之外的入口是异步的：`MemoryStorePort` 增加可选的 `ready?: Promise<void>`（只有端口类型要改；`LazyMemoryStore` 本来就有 `ready`，`SqliteMemoryStore` 构造即开库、`IdbMemoryStore` 经 `static open()` 完整打开后才返回，都不用改），服务在访问前 `await` 它，`ready` 拒绝就作为该次调用的拒绝返回；Node 的 sqlite store 没有 `ready`，首次使用即打开，行为不变（D-N4-17）。memory 插件的 5 个工具在 `execute` 开头改为 `await memory.store(agentId)`（它们本来就是 async），browser 上首次使用会等 IDB 打开，而不是抛 not ready。这样 browser 打开项目时对记忆 store 的预热（`browser/registry.ts:248-254`）与运行期新建 agent 时的预热都可以去掉。
- 关闭：经 `agents.beforeDelete(...)` 登记一步「关闭并丢弃该 agent 的记忆 store」。删除一旦开始（这一步执行时）或服务已卸载，所有入口都抛 `NotFoundError`、不再新建 store——否则删除窗口内的调用会泄漏句柄，在目录删除之后的调用还会复活已删 agent 的目录。`delete()` 开头按登记顺序逐个 `await` 这些步骤，`sessions` 在构造函数里最先登记，所以这一步排在会话排空之后、`agent/deleted` 广播之前，工具不会再碰到已关闭的 store。任一步骤抛错会让整个删除中止（不广播、不删目录），所以这一步 try/catch 只记日志，不让关 store 的失败阻断删除。服务卸载时关闭全部 store——项目关闭时它与会话排空并发、可能更早（与 `McpService` 同形）。相对现状（`AgentStore.close()` 在广播之后才关）记忆 store 关得更早；现有监听 `agent/deleted` 的插件都不读记忆。
- memory 插件改为 `inject: ["agents", "project", "memoryStore"]`，用 `startMemoryService(ctx)` 启动服务并拿句柄（与 trigger / mcp / data 的写法一致——插件自己的 `ctx` 上读不到自己 provide 的服务），5 个工具与 2 个 block 改用该句柄。
- `AgentsService` 去掉 5 个方法、`AgentMemoryView` 类型与 `memoryStore` 这个 inject；`AgentStore` 去掉 `memory` getter 与对应的关闭。
- `PROJECT_SERVICES` 加 `memory`；外部插件的 inject 白名单由它派生（`core/node/plugin-loader.ts:30`），自动跟上。这不扩大暴露面：今天外部插件已经可以 inject `agents` 并调用它的记忆方法。
- RPC 侧是可选组 `rpc-memory`。
- 过渡：阶段 1 之后门面仍被使用到阶段 5，所以门面的 5 个记忆方法在这个窗口里临时转发到 `memory` 服务（strict 的 `host.get("memory")`，与它现在取 `triggers` 的写法相同；插件缺席时返回被拒绝的 Promise），阶段 5 随门面一起删除。

### 4.8 删除兼容门面：各消费方的改法

| 消费方 | 现在 | 改为 |
|---|---|---|
| RPC 九个基座组与宿主组 | handler 经 `ctx.resolveProject()` 取门面 | 组组件，`inject` 服务 + 配置，handler 闭包直连（§4.3） |
| server `bus/bus-channels.ts`、browser `bus.ts` | 经门面的 `onAgentChange` / `onSessionChange` / `triggerManager.on` | 共享通道组件直接订阅（§4.5） |
| server `ProjectRegistry` | 存 `ProjectContextCompat`（门面加 4 个 getter） | 存 `ProjectRecord { projectId, handle, rpc }`，构造参数里拿到 hub、`onRunConfigChange`、项目级 groups 与 channels；`getRootPath` → `handle.project.rootPath`，`regenerateProjectId` → `handle.project.regenerateProjectId`，runConfig 扇出 → 共享 fanout，移除 → `closeProject(handle, hub)`；两个 provider 目录方法（`registry.ts:74-80`）改由 settings 组直接读 `models` 后删除 |
| browser `BrowserProjectRegistry` | 同上；预热经门面；`onAgentChange` 监听经门面 | 同上；session store 的预热监听改挂 `handle.ctx.on("agent/created" \| "agent/updated")`（记忆预热删除）；hub 改为先于 registry 创建；移除经 `closeProject`（D-N4-11） |
| server 资源面路由（preview / download / upload / attachments / images） | `req.projectCtx!.projectManager.*` | `req.project.handle.project.*`：`getRootPath()` → `rootPath`，`writeBinaryFile` / `deletePath` / `copyFileWithin` 同名 |
| 连接处理器的 chat `sub` | `project.sessionRuntime` | `project.handle.sessions` |
| `rpc/chat-session-hub.ts`、`chat-channel.ts`、`chat-run-snapshot.ts` 的 `SessionManager` 类型 | 根入口的别名 | 根入口的 `SessionsService` 类型 |
| `sessions.delete` | RPC 层经门面拼装 | `SessionsService.delete()` |
| `server/routes/connection.ts:6`、`server/server-info.ts:1` | `./host` 的 `SERVER_VERSION` / `API_VERSION` | 不变（仍在 `@spherse/rpc/host`） |
| `@spherse/server` 导出的 `ProjectContextCompat`、`ModelSettingsStore` | 公开 | 删除，改为导出 `createNodeModelSettingsStore`（`ProjectRecord` 类型留在包内）；`ProjectRegistry` 类型继续导出（desktop 在用） |

### 4.9 `/host` 的去向与 core 导出面

- 根入口新增：`createAgentHost`（两种形态的组合根入口，本身 browser-safe）、`assertActive`（挂载函数在 `await` 之后校验用；此前不导出是因为没有消费者）、类型 `AgentHost` / `ModelsHandle` / `SessionsService` / `TriggerService` / `MemoryService`（与已有的 `McpService` / `DataService` 类型导出同理：只从根入口 import 的消费方，类型程序里不含 `plugins/memory/*`）。`TriggerEventName` 等事件类型经 `TriggerService["on"]` 的参数推导，不单独导出。
- 根入口删除：`createProjectRuntime`、`ProjectManager` / `ProjectRuntime` 类型、`SessionManager` / `TriggerManager` 别名、`AgentChangeAction` / `AgentChangePayload` / `AgentChangeListener` / `SessionChangeListener`。
- `HostContext` 只是 `Context` 的别名，消费方改用根入口已有的 `Context` 类型。`HostServiceKey` 没有读者，删除。
- `core/host/` 目录保留（装配层：`createAgentHost`、`openProject`、平台存储、presets），删的只是 `host/index.ts` 这个子路径入口与 `package.json` 的 `./host` 导出。
- `@spherse/rpc` 的导出面变化：根入口与 `./methods` 不再有 `buildBaseMethodRegistry` 与各 `*Methods` 常量；根入口转出的 `RpcBusEvent` / `RpcBusSource` 类型在 rpc 之外无人消费，一并去掉。`./host` 保留 `RpcDispatcher` / `RpcConnectionHandler` / `RpcAppError` / `SERVER_VERSION` / `API_VERSION` 与仍在使用的端口类型，`RpcBusSource` 在 `./registry`；删除 `registerRpcMethodGroups`、`getRpcMethodGroups`、`defineRpcMethod` 与旧端口类型 `RpcContext` / `RpcProjectContext` / `RpcRegistry` / `RpcModelSettings` / `RpcMethodEntry`。各子路径的导出面以 `packages/rpc/src/__tests__/exports.test.ts` 的快照为准。

### 4.10 `packages/rpc` 的目录与子路径

`rpc/src` 现在是平铺的，借这次按职责分目录：

```
rpc/src/
  client/          RpcClient、transport、typed-client          → 子路径 .
  host/            RpcDispatcher、RpcConnectionHandler、RpcAppError（errors / ports / dispatcher / connection / version）  → ./host
  registry/        两级注册表、attachAppRpc / attachProjectRpc / closeProject、RpcBusSource、defineProjectGroup / defineChannel  → ./registry
  methods/         基座组（§4.3）与共享辅助 shared/                  → ./methods
  bus/             共享通道组件                                    → ./bus
  model-settings/  纯函数、store、端口、runConfig fanout            → ./model-settings
  chat/            现有 chat-* 文件与 classify-run-error                   → ./chat、./chat-wire-projector
  testing.ts       只有 mountGroup，不依赖 vitest                      → ./testing
```

- `./testing` 不再顶层 import vitest，并提供一个「单组 + 桩服务」的挂载辅助（§7）。
- lint：`packages/rpc/src/**`（测试除外）整包禁 `node:*`（现在只覆盖 `methods/**`，而 `host/`、`chat/`、`client/` 同在 browser 的模块图里）；core 以外的包禁直接 import `cordis`；`nanoid` 在 `rpc/package.json` 声明为依赖；删除 `eslint.config.js` 里 `compat/**` 的专属块与 ignore 项。

## 5. 装配时序

**server**（`createMultiProjectServer`）：

1. fastify 与插件 → `new ChatSessionHub()`（hub 先于一切需要它的东西）。
2. `createAgentHost()` → `createNodeModelSettingsStore` → `applyModelSettings(host.models, store.get())` → `createRunConfigFanout`。
3. `ProjectRegistry`（构造参数含 hub、fanout、项目级 groups 与 channels）→ `fanout.onRunConfigChange(store.get().text)`（少了这一步，之后打开的项目都是空 runConfig；有用例钉住）→ 模型配置端口（经 `attachAppRpc` 的配置下发）。
4. `attachAppRpc(host.ctx, { groups: [connection, chat, settings-global, skills-marketplace, marketplace], channels: [debug], config })` → `assertDisjointMethodNames`。
5. `ProjectRegistry.register`：`createProject()` → `attachProjectRpc(handle, { chatHub, groups: [基座项目级组, skills-install], channels: [agent-session, trigger, fs-watch], config })` → 项目对 RPC 可见。
6. `/ws/rpc` 每连接：`RpcDispatcher({ appMethods, projectMethods, resolveProject, logger })` + `RpcConnectionHandler(socket, dispatcher, { hub, resolveProject, bus, logger })`。`/api/rpc-debug` 用同一组输入。
7. 关闭顺序不变：hub → 逐个项目 `closeProject` → fastify → host。

**browser**（`BrowserRpcApp.create`）：

1. `createAgentHost()` → 模型配置：`await` OPFS → `createModelSettingsStore({ initial, save })` → 端口。
2. `new ChatSessionHub()`（现状它在 registry 之后才创建，而 registry 构造时就会打开项目，必须提前）→ `createRunConfigFanout(...)` → `new BrowserProjectRegistry(logger, host, { chatHub, fanout, groups, channels })`。
3. `attachAppRpc(host.ctx, { groups: [connection, chat, settings-global, skills-marketplace, browser-projects], config })` → `assertDisjointMethodNames`（两层清单都来自静态的组声明，不必等项目打开）。
4. `await registry.load()`（此时才打开项目）。`doOpen`：`openProject(runConfig: fanout.defaults())` → `attachProjectRpc(handle, { chatHub, groups: [基座项目级组, attachments], channels: [agent-session, trigger] })` → 预热 → `storesReady()` → 注册表回写，全部成功后才进 records，中途失败销毁项目 fiber。
5. 一个共享的 `RpcDispatcher({ ..., beforeCall: () => registry.storesReady() })`（dispatcher 无状态，所有 port 共用），每个 port 一个 `RpcConnectionHandler`。原来的 `wrapWithStoreBarrier`（给每个 handler 包一层）由 `beforeCall` 取代，覆盖面相同（所有方法）。

## 6. 行为变化

1. 可选组缺席时：`triggers.*` 与 `bus.emitTriggerEvent` 从 -32603 变为 -32601，`data.*` 从 102 变为 -32601；memory 的 5 个方法在 memory 插件缺席时从可用变为 -32601。默认的两种形态都装着这些插件，实际不可达。可选组缺席与未知项目同时出现时先报 100，与现状一致。
2. 不支持的 bus 通道统一报 -32000：server 原来对未知通道落入 debug 订阅，browser 原来报 100。`bus:<真实 projectId>:debug` 在 server 上原来也能订阅，现在只有 `__global__` 可以（app 一直只用 `__global__`）。
3. browser 移除项目会关闭该项目上的 chat channel（原因 `runtime-closed`），原来不关。
4. trigger 订阅不再在项目 fiber 上累积 effect；`fs-watch` 的 watcher 随项目关闭释放。
5. `ModelSettingsStore.applyUpdate` 变为异步且串行；两形态的 runConfig 扇出与启动语义统一。
6. `agents` 服务不再暴露记忆方法；记忆的读写入口变为异步（browser 上首次使用会等 IDB 打开，而不是依赖预热）；删 agent 时记忆 store 关得更早（`agent/deleted` 广播之前），项目关闭时它与会话排空并发。`memory` 成为可 inject 的服务。
7. 项目关闭只 dispose 项目 fiber，门面 `shutdown` 里关事件监听的那一步消失（监听本来就该随 fiber 摘除）。
8. dispatcher 的边角：项目级方法缺 `params` 的帧现在回 -32602（原来 `Value.Parse` 抛出的错误逃出派发、不回包）；browser 上所有方法（含未知方法）都先等 store 屏障，屏障拒绝时回 -32603。
9. core 导出面见 §4.9；`@spherse/server` 的 `ProjectContextCompat` 与 `ModelSettingsStore` 不再导出；`@spherse/rpc` 不再导出 `buildBaseMethodRegistry` 与 `*Methods`。
10. 新增 `connection.capabilities`。
11. 项目级方法现在先解析项目再执行 handler：handler 内部的校验（例如 `triggers.create` 的 cron 校验、browser 的 `attachments.upload` 对 Blob 的检查）遇到未知项目时，错误码从 -32602 变为 100。

## 7. 测试

- **cordis 语义钉住**：实测里与最终形态有关的断言（项目打开之后直接在 `handle.ctx` 上挂组件、可选组随服务启停、异步 `apply` 的 `await`、抛错的 `apply`、项目间的事件隔离、级联销毁）移植为 `core/__tests__/cordis/` 下的测试，按最终形态写（不 isolate）；直接挂载的销毁已有 `open-project.test.ts:234-252`。
- **hub 身份契约**：`sessions.sendMessage` 与连接 `sub` 落到同一个 channel；`closeProject` 之后两者都得 `RuntimeClosedError`。
- **rpc 的契约测试**：每个基座组都对着真实 core 跑——`createProject`（`/node`）+ `attachProjectRpc` + 新 dispatcher，不 mock 被测的服务（现有先例：`rpc/src/__tests__/chat-hub-runtime-contract.test.ts`）。这是 new-core 设计 §9 要求的「rpc 作为消费方至少一条不 mock 被测方法的契约测试」。
- **单组挂载辅助**：handler 级的测试用 `mountGroup(group, { services, config })`——`createAgentHost().ctx` 上 `provide` 桩服务再挂这一个组，不必每个用例都跑 sqlite。`models` 用 host 自带的真服务（再 provide 一个会重名）。
- **可选组的生命周期**：自定义 `plugins` 清单打开项目，断言「缺席 → -32601」「插件到场 → 自动注册」「插件卸载 → 自动摘除」，以及 `connection.capabilities` 的输出随之变化。
- **dispatcher 路由与错误码**：-32602 / -32601 / 100 的优先级各一条；宿主级方法缺 `params`；`beforeCall` 抛错 → -32603；`assertDisjointMethodNames` 本身。
- **模型配置**：并发的 `applyUpdate` 串行且不丢更新；写失败保留旧值；失败之后的下一次调用照常执行。
- **memory**：`beforeDelete` 步骤的顺序（在会话排空之后）与失败隔离（抛错不阻断删除）；browser 上「新建 agent 后立刻调记忆方法」不抛 not ready。
- **bus**：`fs-watch` 随项目关闭释放；`detach` 在提供者销毁之后调用不抛错。
- **server**：`openTestProject` 改为返回 `handle` 与 `ProjectRpc`。迁移面按锚点统计：引用旧 harness 或 `*Methods` 的 23 个文件、用 `createFakeProjectCtx` 的 11 个、用 `openTestProject` 的 14 个（有重叠）。其中 `rpc-sessions-status` 用的是旧 harness 与门面，必须迁，迁完后仍然不 mock 被测方法；`write-facade-contract` 的用例体不改（只有 `beforeAll` 里 4 行装配要换），desktop 的 `server-assembly` 逐字不改即过。
- **desktop**：`migrate-legacy-settings.ts`、`electron/main.ts:16` 的调用点与它的测试（6 处同步调用，其中对 Promise 的 `not.toThrow()` 是空断言，改成 `resolves`）。
- **browser**：`worker-rpc.browser.test.ts` 适配新的装配入口；覆盖「新建 agent 后立刻调记忆方法不抛 not ready」。
- **契约图**：`method-schema-map.test.ts` 的宿主专属清单随 §4.3 更新，新方法补样本。
- 全量 `npm run verify`，e2e 至少跑 `rpc.spec.ts` 与受影响的 spec；合并前跑 `npm run verify:e2e`。

## 8. 实施顺序

每个阶段结束时 `npm run verify` 必须是绿的。

| 阶段 | 内容 | 出口判据 |
|---|---|---|
| 1 | core：`MemoryService`、插件改用它、`AgentsService` / `AgentStore` 瘦身、`PROJECT_SERVICES` 加 `memory`、门面的记忆方法临时转发；根入口加 `createAgentHost`、`assertActive` 与 §4.9 的类型（后续阶段的 import 一次写对）；cordis 语义测试 | 记忆相关测试全部迁到 `MemoryService`；`open-project.test.ts` 的固定清单与关闭顺序断言更新；其余测试照常 |
| 2 | rpc：注册表、挂载函数、新 dispatcher、`defineProjectGroup` / `defineChannel`、基座组（含下沉的 skills）与共享通道组件、模型配置单实现与 fanout、`mountGroup` 辅助；全部带测试，**先不切换宿主**。这一阶段是纯增量的：`./host` 原样不动，新 API 只进 `./registry` / `./bus` / `./model-settings`，新 dispatcher 先以 `TieredRpcDispatcher` 之名出现在 `./registry`（阶段 5 取代旧的 `RpcDispatcher` 并改回原名） | 旧路径与新路径并存，server / browser 一行不改照常工作；每个基座组与可选组生命周期都有契约测试；hub 身份契约测试通过 |
| 3 | server 切换：registry、`/ws/rpc`、debug 网关、资源面路由、宿主组与宿主通道、Node 模型配置适配器；`RpcConnectionHandler` 暂时用适配对象满足旧签名；desktop 迁移脚本、`main.ts` 的调用点及其测试加 `await`（迁移失败时不删旧的 settings，保留下次重试的机会） | server 与 desktop 测试全绿；`server-assembly` 逐字不改即过，`write-facade-contract` 只换装配 |
| 4 | browser 切换：`rpc-app`、registry、宿主组、模型配置、删除记忆预热 | browser 测试全绿 |
| 5 | 收敛与删除：`RpcDispatcher` / `RpcConnectionHandler` 收敛为单一的新形状，server / browser / desktop 的 import 改到根入口；删除 `compat/`、`/host`、`host-bridge`、旧端口类型、别名、两处的旧 glue 与两形态旧的 skills 文件；`connection.capabilities`；lint 与依赖声明 | 全仓没有门面引用；导出面快照更新；`assertDisjointMethodNames` 在两形态启动时执行 |
| 6 | 文档同步、code review、PR | — |

阶段 5 里的 `connection.capabilities` 是否带前端消费方见 O-N4-1。

## 9. 风险表

| 风险 | 应对 |
|---|---|
| 项目在方法组激活之前对 RPC 可见 | 宿主在 `attachProjectRpc` 完成之后才把项目放进 registry；必需组不是 ACTIVE 就让项目打开失败 |
| 可选组在 PENDING / ACTIVE 之间切换时恰有调用 | 方法表在 `apply` 里登记、在 disposer 里摘除；切换期间调用得 -32601。提供者卸载的同步窗口内 `attach` 仍会成功，该窗口只在微任务内，WS 与 MessagePort 是宏任务，I/O 上不可达 |
| 交给 hub 的 `sessions` 句柄不是 `handle.sessions` | 句柄只由 `attachProjectRpc` 经配置下发；hub 身份契约测试钉住 |
| browser 的 store 屏障 | 屏障改为 dispatcher 的 `beforeCall`，覆盖所有方法（与现状相同）；记忆 store 自己等 `ready` |
| 并发的 `settings.updateModels` 丢更新 | store 内部串行化；并发测试 |
| 测试迁移面大（server 约 33 个文件触及门面、harness 或 `/host` 锚点） | 先做 `mountGroup` 与真实 core 的测试辅助，再逐个迁；不以放宽断言换绿 |
| 删门面波及 D-NC14 划在范围外的资源面路由 | 路由改调 `ProjectService` 的同名成员，行为不变；`write-facade-contract` 不改即过 |
| 跨层级方法重名被静默遮蔽 | 启动时 `assertDisjointMethodNames` |
| `rpc` 相关的服务名将来与外部插件贡献冲突 | RPC 层不 provide 任何服务；将来开放时再设计 |
| cordis 升级改变事后挂载 / 可选依赖的语义 | N1–N10 已钉成测试 |

## 10. 待确认

| 编号 | 问题 | 现状 |
|---|---|---|
| O-N4-1 | `connection.capabilities` 加了之后需要有消费方，否则是死契约。最小的消费方是设置弹窗按能力隐藏 memory / triggers 页签，这会碰到 app 的 feature 代码。在 NC4 一并做，还是先只加方法与契约测试、前端消费另开？ | 讨论中未定；默认后者 |

已拍板（2026-12-04 讨论）：memory 服务化（D-N4-6）、加能力查询（D-N4-5）、不合并 registry（D-N4-9）、模型配置统一为异步 `applyUpdate`（D-N4-7）、顺带修 2.5 的三个缺陷并下沉 skills（D-N4-8 / D-N4-11 / D-N4-14）、一个 PR 分阶段（D-N4-1）。

## 11. 文档同步（预填）

- `docs/official/architecture/server.md`、`desktop.md`、`index.md`：组合根链改为 `attachAppRpc` / `attachProjectRpc`；`ModelSettingsStore` 的提法；browser 的 hub 生命周期。
- `docs/official/architecture/core.md`、`capabilities.md`：`memory` 服务与白名单；`sessions.delete`；删除对兼容门面与 `/host` 的描述。
- `docs/official/architecture/chat.md`：hub 只认规范的 `sessions` 句柄；关闭在两形态一致。
- `docs/official/project-structure.md`：`rpc/src` 的分目录、`core/compat` 与 `core/host/index.ts` 的删除、server / browser 的文件变动。
- `docs/official/glossary.md`：方法组、项目级 / 宿主级、通道提供者。
- `docs/official/testing.md`：rpc 的契约测试与 `mountGroup`。
- `packages/rpc/README.md`（重写）、`packages/core/README.md`（含 inject 白名单的枚举）、`packages/server/README.md`。
- `docs/official/glossary.md` 里 `SessionManager` 的措辞；`docs/official/architecture/capabilities.md` 里「`ctx.get` 只允许门面与探测使用」的规则（门面删除后改写）；`docs/dev/backlog.md`「架构契约可测试化」里「门面成员快照改为服务面」由谁接。
- 新 ADR：RPC 方法组是带 `inject` 的组件、两级注册、可选组由服务在场决定、RPC 层不 provide 服务。
- `docs/dev/backlog.md`：删除「NC4」条目。

## Review 处理记录（2026-12-04）

两位只读审查员（现状对照 / 架构风险），共 2 critical、9 important、约 20 medium / minor。全部成立，逐条处理如下；不成立的单列。

| 发现 | 处理 |
|---|---|
| **C1** `chatHub` 在 app 作用域 provide，项目作用域 inject 不到；每项目 re-provide 又会重名 | 采纳并扩大：RPC 层不再 provide 任何服务，注册表 / hub / 模型配置端口全部经组件配置下发（D-N4-3） |
| **C2** `ctx.sessions` 每次返回新 Proxy，hub 按身份索引会 channel 分裂、`closeRuntime` 关不掉 | 采纳：交给 hub 的句柄只认 `handle.sessions`，由挂载函数下发（D-N4-12）；加 hub 身份契约测试 |
| I1 `@spherse/rpc` 缺类型增强与 ACTIVE 校验通道 | 采纳：不做模块增强；core 根入口加 `assertActive`（D-N4-13） |
| I2 `connection.capabilities` 没有取项目方法表的输入 | 采纳：`rpc-connection` 的配置加 `listProjectMethods()`，读活表 |
| I3 装配顺序与「必需组必须 ACTIVE」矛盾 | 采纳：§5 重排——hub 先于 registry；模型配置端口经配置下发，不再是服务 |
| I4 跨层级方法重名不再被发现 | 采纳：`assertDisjointMethodNames` |
| I5 browser 运行期新建 agent 的记忆 store 没有预热 | 采纳更简单的方案：记忆读写入口自己等 `ready`，预热与钩子全部取消（D-N4-17） |
| I1′ 记忆 store 关闭挂在 `agent/deleted` 上，与其余监听器并发 | 采纳（A 的建议）：改挂 `agents.beforeDelete`。未采用 `agent/delete-completed`——它在删除目录之后派发，Windows 上打开的 sqlite 句柄会让删除失败 |
| I3′ `SessionManager` 别名的生产消费方与 compat-only 类型未列 | 采纳：§4.8 / §4.9 补全 |
| I4′ 异步 `applyUpdate` 把 browser 的 lost-update 竞态带进 server | 采纳：store 内串行化（D-N4-7） |
| M1 `sessions.delete` 的语义没钉 | 采纳：三步逐条保持现状（§4.3） |
| M2 `MemoryService` 的 inject 缺 `project` | 采纳 |
| M3 desktop 迁移脚本的改动被低估 | 采纳：`migrateLegacySettings` 与 `seedModelSettings` 变 async；测试的空断言改掉；§7 / §8 列入 |
| M5 / M8 测试迁移面被低估 | 采纳：按锚点重列；加 `mountGroup` 单组挂载辅助 |
| M6 dispatcher 的边角变化没进 §6 | 采纳：保持原有的错误码优先级（先校验参数再解析项目）；`beforeCall` 提前到查表之前；缺 `params` 的帧改回 -32602 并列入行为变化 |
| M7 两形态 runConfig 差异的描述与代码相反 | 采纳：改为「apply 路径两形态相同，差异在启动路径」，并说明统一哪一条 |
| M8′ eslint 的 compat 配置块与 `architecture/index.md` 遗漏 | 采纳 |
| m1–m9（计数口径、`ProjectService.close` 的归因、`./host` 保留符号、带 `projectId` 的宿主级方法举例等） | 全部采纳并改正 |
| M1″ `optional` 标记与 inject 可能不一致 | 采纳：挂载时校验（§4.2） |
| M2′ `beforeCall` 之前查表，屏障期间组可能已卸载 | 采纳：`beforeCall` 提前到路由之前 |
| M3′ `ChannelProvider` 缺失败通道与 watcher 生命周期 | 采纳：`attach` 抛 `RpcAppError`；`fs-watch` 随组件销毁释放 |
| M4′ `__global__` 是 app 私有约定 | 采纳：常量从 `@spherse/rpc` 导出（D-N4-16） |
| M5′ `detach` 契约没写 | 采纳：幂等、提供者销毁后仍可调用 |
| M6′ 宿主级组没有 ACTIVE 断言 | 采纳：`attachAppRpc` 对全部宿主级组断言 |
| M9 N2 的原因写错 | 采纳：更正调研篇（`isolate()` 不产生 fiber；`handle.fiber` 是包装对象），并加一条测试钉住真正的假设 |
| M10 阶段 1 会打断仍在使用的门面 | 采纳：门面的记忆方法临时转发到 `memory` 服务（§4.7） |
| M11 `memory` 进白名单是否有意 | 明确：是有意的，且不扩大暴露面（§4.7） |
| M12「工具改用 `ctx.memory`」不可实现 | 采纳：改为 `startMemoryService(ctx)` 的句柄 |
| M13 lint 改动不完整 | 采纳：整包禁 `node:*`，core 以外禁直接 import `cordis` |
| 其余 minor（`attachProjectRpc` 重入、`closeProject` 的 try/finally、`capabilities` 是快照、rpc 测试不在 typecheck 范围、导出面变化漏列） | 采纳；「rpc 测试不在 typecheck 范围」记入 backlog，不在本次改 |

### 复审（v2）

结论：v1 的两条 critical 已在真实 core 上复验解决（组直接挂在 `handle.ctx` 上全部 ACTIVE；`attach(handle.sessions)` 的订阅者能收到经窄接口发起的 run 的事件，`closeRuntime` 后 `RuntimeClosedError`），架构成立。复审新提的条目处理如下。

| 发现 | 处理 |
|---|---|
| important：宿主级方法缺 `params` 未定义，严格校验会让 `marketplace.projects` 回归成 -32602 | 采纳：缺省 `params` 按 `{}` 校验（§4.1），补用例 |
| important：阶段 2「先不切换宿主」的并存条件没写，改 dispatcher 签名会让两形态当阶段编不过 | 采纳：阶段 2 纯增量，新 dispatcher 先以 `TieredRpcDispatcher` 之名出现，阶段 5 收敛（§8） |
| medium：`MemoryService` 类型不在根入口，`rpc-memory` 里读 `ctx.memory` 编不过 | 采纳（D-N4-13） |
| medium：`beforeDelete` 的 drain 抛错会让删除整体中止 | 采纳：这一步 try/catch 只记日志，并写明顺序依赖登记顺序（§4.7） |
| medium：阶段划分——skills 下沉、根导出的时机、`main.ts` 的调用点 | 采纳：skills 基座组提前到阶段 2，根导出提前到阶段 1，`main.ts` 列入阶段 3（§8） |
| medium：测试清单不准与缺项 | 采纳：`rpc-sessions-status` 必须迁；cordis 测试按最终形态写；补 7 类用例；`mountGroup` 用真 `models`（§7） |
| medium：串行链的失败恢复没规定 | 采纳：`.then(step, step)` 接续（§4.6） |
| minor：hub 改成已绑定 `handle.sessions` 的窄接口，让用错句柄在构造上不可能 | 采纳（D-N4-12） |
| minor：`rpc-connection` 的 `appMethods` 配置重复、`./host` 保留清单不全、旧端口类型没逐个点名 | 采纳（§4.3、§4.9） |
| minor：`GLOBAL_PROJECT_ID` 放 contracts 更贴切；registry 的两个 provider 目录方法将无读者；`closeRuntime` 的异常应隔离；文档同步漏四处；`runConfig` 空值等价的核对可以提前关闭 | 全部采纳 |
| 未采纳 | 无 |

## 实施 review 处理记录（2026-12-05）

实现完成后派两位只读 sub agent 审查（core 与 rpc 机制 / 宿主切换与删除），对照本文与代码现状。反馈处理如下，细节见 `plan.md` 的偏差记录 36–38。

| 级别 | 发现 | 处理 |
|---|---|---|
| medium | `MemoryService` 在删 agent 的窗口内、或服务卸载后仍会新建 store（泄漏句柄、复活已删目录） | 已修：两种情形下所有入口抛 `NotFoundError`（§4.7） |
| important | 两宿主启动时的 runConfig 扇出没有任何测试，删掉那一行全绿 | 已补：server 经 `createMultiProjectServer({ modelSettingsPath })`、browser 在重载用例里断言项目的 runConfig |
| medium | browser `doOpen` 在 `records.set` 之后的失败不回滚 | 已修：全部成功后才进 records，中途失败销毁 fiber（§5） |
| medium | 三项 browser 行为变化没有测试 | 已补 |
| minor | `optional` / `inject` 一致性只在定义时校验，手写组件可绕过 | 已修：挂载时重跑（§4.2） |
| minor | dispatcher「`beforeCall` 先于查表」没有测试 | 已补 |
| minor | `@spherse/rpc` 没有导出面快照 | 已补（9 个子路径） |
| minor | 一批零消费者的导出（rpc 的三个子路径、core memory 插件的再导出、`@spherse/server` 的 `ProjectRecord` 类型） | 已移除；宿主类型标注需要到达的四个类型名保留 |
| minor | lint 对 rpc 的动态 `import()` 不生效；两处消息引用的决策编号不对 | 已修 |
| minor | 模型配置文件不存在时也告警；`ws-rpc.test.ts` 6 处类型错误 | 已修 |
| minor | 「先解析项目再跑 handler」的错误码变化没进 §6 | 已补（§6.11） |
| 未修，转 backlog | `SessionsService.delete` 不校验 `sessionId` 归属（dev 既有）；可选组再次激活时 `apply` 抛错进 FAILED 终态、宿主无感知；browser `storesReady()` 无超时、MessagePort 关闭不触发 `onClose`；browser 注册表条目 id 重复时第二个项目不真正打开、`remove()` 落盘失败时 fiber 不销毁（均为 dev 既有） | 记入 `docs/dev/backlog.md` |
| 未修，记知 | 可选组 FAILED 的触发条件只有运行期重名；`@spherse/server` 的 `DEFAULT_SERVER_PORT` 导出只有自我测试在用（dev 既有） | — |
