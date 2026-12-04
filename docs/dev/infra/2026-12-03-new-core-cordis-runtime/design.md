# Design: new-core——agent runtime 完全 cordis 化重写

- 日期：2026-12-03
- 状态：implemented（NC0–NC3）并经实施 review（2026-12-04，反馈已处理，见文末「实施 review 处理记录」）；根 `npm run verify` 全绿；NC4（RPC 方法组组件化、删除兼容门面与 `/host`）已完成，见 `docs/dev/infra/2026-12-04-nc4-rpc-method-components/design.md`。reviewed（design review 反馈已处理，见文末）；同日经讨论修订——去掉顺序敏感性、收集类改为细粒度事件、kernel 退役（见「讨论后修订」）
- 分支：`feat/new-core-cordis-runtime-e4ac3d`，自 `origin/dev`（e4a0ec39）；2026-12-04 rebase 到 `480ef4a2`（#194）
- 关联：
  - dev-v2 总设计 `docs/dev/infra/2026-11-21-plugin-runtime-rpc/design.md`（D1–D10；O3 cordis 4.x、O4 RPC 自研已拍板）
  - `docs/dev/infra/2026-11-22-cordis-host/design.md`（薄 host；本设计取代其 D-H2 / D-H3 / D-H4）
  - `docs/dev/infra/2026-11-28-capability-plugin-loading/design.md`、`2026-11-28-capability-contributions/design.md`（外部插件装载与贡献通道；本设计以 fiber + 事件重做）
  - `docs/dev/infra/2026-11-22-storage-port-abstraction/design.md`（FsPort / SessionStorePort / MemoryStorePort；本设计原样沿用）
  - cordis rc.14 实测：`docs/dev/investigation/2026-12-03-cordis-rc14-runtime-semantics/README.md`（本文「实测 #n」均指该篇断言编号）
- 路径约定：`core/...` 指现 `packages/core/src`，`new-core/...` 指规划中的新包

## 1. 背景与目标

**背景**：dev 已引入 cordis `4.0.0-rc.13`，但只是「薄 host」——cordis 被当作服务注册表和 fiber 容器使用，没有承担生命周期、事件与 effect：

- 全仓库只有 `core/host/context.ts:1` 一处 import cordis，生产代码只调用 `new Context()` / `provide` / `plugin` / `fiber.dispose()`。
- 注册到 host 的 11 个项目级服务没有任何消费者读取；server / rpc 只用了 `spherse/rpc-methods`。
- 插件函数收到的 `ctx` 被丢弃（`core/host/capability-plugin.ts:21` 的 `_ctx`），capability 仍经 `init(KernelServices)` 取手写 DI 对象。
- `Capability` 接口是 15 成员的 god interface（自有 14 个 + 继承的 `eventMiddlewares`，`core/kernel/capability.ts:24-42`）；装配顺序、init 串行、shutdown 循环全部手工维护（`core/assemble.ts:67-185`、`core/project-runtime.ts:148-188`）。
- 为绕 rc.13「FAILED 但读不到错误」自管 `ready` promise（`core/host/capability-plugin.ts:15-20`）；为动态装载引入 copy-on-write 贡献收集器与「拉取类 / 折叠类」生效矩阵（`2026-11-28-capability-contributions` §5）。

**目标**：

1. core 全部特性以 cordis Component / Service 表达：`Capability` 接口与自研 `kernel/` 层一并退役，扩展面是一份事件清单；插件只依赖 cordis 的概念（ctx、服务、事件），不依赖任何自研 kernel API；生命周期由 fiber 承载。
2. 贡献与顺序无关：新增行为 = 订阅新事件，不依赖插件排列顺序。
3. `ProjectRuntime` / `ProjectManager` / `assembleProjectCore` 的手工装配与门面被「服务 + 过渡期兼容门面」取代；trigger / mcp / memory 不再渗漏进核心门面。
4. 桌面（Electron main 进程）与 browser（SharedWorker）装配同一套组件，差异只在平台插件。
5. RPC 消费方经兼容门面切换（server / rpc / browser 三处改动限于 import 路径与 §9 迁移清单）。
6. 顺带修复 §7 清单。

**非目标**：

- 不改 RPC envelope、contracts、前端。
- 不改磁盘格式：`sessions.db` schema、`.spherse/` 布局、事件 `data` 语义不变，store 实现原样迁入。
- 不换 pi：pi-agent-core / pi-ai 仍经粗粒度 bridge 接入（D2）。
- 不做沙箱 / 权限隔离，外部插件信任模型不变（D-P6）。
- REST 路由不在兼容范围（已拍板）；其删除是 NC3 的前置，归 server 线。
- 不做前端插件（D9 / P5），不引入 cordis 生态包（loader / schema / commander）。
- 不设计 RPC 方法组组件化方案（归 rpc 线，D-NC20）；不桥接 pi 的 `transformContext`（D-NC19）。

## 2. 现状盘点（dev @ e4a0ec39）

### 2.1 规模与模块

core 非测试源码 17,273 行，测试 23,325 行。

| 层 | 模块 | 行数 | 职责 |
|---|---|---|---|
| kernel | capability / ports / gates / turn-hooks / event-pipeline / context-block | ~245 | 纯类型 + 2 个组合子 |
| session 运行时 | agent-runner | 560 | 单会话 turn 编排：in-flight guard、事件管线、control sink、reload |
| | agent-assembly | 264 | 折叠 capabilities 贡献为 pi `Agent` |
| | session-manager | 308 | 会话池、单飞 restore、runConfig 派发、状态查询 |
| | event-log / fold / control-bus / status / system-message 等 | ~1200 | 事件真相源、投影、修复、审批 / 问答总线 |
| capabilities | 15 个（data 一项占 1559） | ~2500 | 各实现 Capability 子集（不含 id 最多 5 个成员） |
| 支撑层 | tools/（25 文件） | ~2900 | AgentTool 工厂 |
| | store/（含 port 抽象与 Node / OPFS / IDB 双实现） | ~3500 | 项目、agent、session、skill、trigger、mcp、memory 存储 |
| | mcp/、model-providers/、access/、context/、trigger/、attachments/ | ~3500 | 连接管理、模型目录、访问策略、压缩、调度 |
| 装配与门面 | assemble / factory / project-runtime / project-manager / host / plugins | ~1380 | 手工装配顺序、对外门面、薄 host、外部插件装载 |
| | types / errors / logger / presets / marketplace-project / utils | ~750 | 共享类型、错误、日志、预置、市场安装、路径与杂项工具 |

### 2.2 问题

1. **god interface**：`Capability` 15 成员，`pathRules` / `eventMiddlewares` 零实现者；`StoreRegistry` 全链路注入但零读写。
2. **生命周期手工维护**：trigger / mcp / data / memory 用闭包 `let manager` + `ensure()` 延迟构造；shutdown 是显式循环加 5 秒超时；22 个测试文件要手动 `timerService.stop()`。
3. **门面渗漏**：`ProjectRuntime` 按 `id === "trigger"` 查找并强转暴露 manager；5 个 memory 方法与 `updateAgentMcp` 硬编码在核心门面，`packages/rpc/src/methods/agents.ts:111-191` 直接消费。
4. **分层渗漏**：`session/agent-assembly.ts` 反向 import `capabilities/shared/llm-policy`；`store/session.ts` import `session/fold`；kernel 依赖 `session/events` 类型；`ProjectStore` 作为事实 service locator 塞进 `ToolHost`。
5. **绕过贡献点**：MCP 在 beforeTurn 直接改 `agent.state.tools` 并改写 system message（`core/capabilities/mcp/index.ts:81-87`）；`contextBlocks(view)` 声明 `SessionView` 实收 `ToolHost`（`core/session/agent-assembly.ts:197`）。
6. **顺序即语义**：工具同名静默覆盖、block / hook / middleware / decorator 顺序全由数组顺序决定。
7. **隐式全局态**：模块级 `defaultCatalog`（`core/model-providers/index.ts:7`），generate_image、web_search 与 `getImageSupportedProviders()` 读它而非注入的 catalog。
8. **双形态靠构建配置兜底**：core 根入口静态导出 factory / sqlite / marketplace（`core/index.ts:30-32,76`），browser 依赖 Vite alias 与 external；31 个文件 import `node:path`，纯实现 `utils/paths.ts` 只有 `assemble.ts` 在用；禁 `node:*` 的 lint 规则只覆盖 `packages/rpc/src/methods/**`（`eslint.config.js:61-77`）。
9. **glue 双份**：bus 接线、model settings 归一化、data 错误映射、trigger 校验在 server 与 browser 各复制一份（`server/src/bus/bus-channels.ts:15-119` 对 `browser/src/worker/bus.ts:5-107` 等）。

### 2.3 对外消费面（兼容门面必须保住的形状）

- 两种形态都经 `RpcContext.resolveProject()` 取 `{ runtime, projectManager, sessionRuntime, triggerManager }`（`packages/rpc/src/context.ts:86-91`）。
- `ProjectRuntime` 被生产代码使用的成员：`projectManager`、`sessionRuntime`、`triggerManager`、`dataStore`、`projectId`、`deleteAgent`、`deleteSession`、`updateAgent`、`updateAgentMcp`、memory 读写 5 个方法、`shutdown`。`host` / `capabilities` / `loadCapability` / `unloadCapability` / `pluginLoadReport` / `dispatchAgentConfigChanged` 外部零调用；`timerService` 只有测试调用 `.stop()`。
- `ProjectManager`：agent 增删改查（含 browser 直接调用的 `getAgentMemory`）、session 列表 / 历史 / 搜索 / 重命名、项目设置、skills、文件写门面（`writeFile` / `writeBinaryFile` / `createEntry` / `deletePath` / `renamePath` / `copyFileWithin`）、`getRootPath` / `getFsPort` / `regenerateProjectId`、`onAgentChange` / `offAgentChange` / `onSessionChange` / `offSessionChange`（`off*` 以原 handler 为参数、返回 void）。
- `SessionManager`：`createSession` / `restoreSession` / `sendMessage` / `retryLastTurn` / `withdrawLastTurn` / `abortSession` / `resolveControlRequest` / `releaseSession` / `subscribeSessionEvents` / `readSessionEventsAfter` / `getSessionLastSeq` / `getSessionStatus` / `getTurnContext` / `setDefaultModel` / `setSampling` / `setThinkingLevel`。
- 组合根：Node 形态 `createProject(root, opts)`（`packages/server/src/registry.ts:93-99`）；browser 形态 `assembleProjectCore(root, { storage, ... })`（`packages/browser/src/worker/registry.ts:195-208`）。server 另经 `@spherse/core/host` 取 `createHostContext` / `HostServiceKey` 注册 RPC 方法组（`packages/rpc/src/host-bridge.ts:1`、`packages/server/src/rpc/ws-rpc.ts:28`）。
- 值依赖：6 个根错误类、6 个 data 错误类、`ModelCatalog`、`serverAccessPolicy`、`resolveProjectPath` 一族、`FsPort` 及 Node / OPFS / IDB 实现、trigger 校验函数、desktop 的 `isPathInside` / `settleWithin`。app 与 contracts 仅 type-only。

## 3. 决策

| # | 决策 | 理由 |
|---|---|---|
| D-NC1 | cordis 精确锁 `4.0.0-rc.14`；`new-core/src/cordis.ts` 是全仓库唯一的 cordis 运行时 import 点；cordis 类型（`Context` / `Service` / `Component`）经 new-core 再导出，插件作者 `import type` 自 `@spherse/core` | 延续 O3（锁版本 + 依赖收敛）；消费方与插件不直接依赖 cordis 包 |
| D-NC2 | 作用域树：app ctx（logger / models）→ project（`isolate` + 一个 fiber）→ session（`isolate('session')` 后 `use`，每会话一个 fiber） | 实测 #1 / #6 / #9 / #13；会话级状态随 fiber 生灭 |
| D-NC3 | 服务两层：平台插件服务 `fs` / `sessionStore` / `memoryStore` / `models` / `logger`，核心聚合服务 `project` / `access` / `agents` / `sessions` / `session`；`triggers` / `mcp` / `memory` / `data` 由能力插件 provide | 对齐 dev-v2 D2 / D3；dev 的三个 Port 接口原样成为服务类型 |
| D-NC4 | 扩展面是一份事件清单：每种贡献一个事件，载荷是 `scope` 加单一类型的数组；turn 钩子、决策、观察各自是事件。不设 kernel 层 | 消灭 god interface；新增贡献点 = 新增事件，不改任何接口；监听是 fiber 的 effect，装卸自动生效 |
| D-NC5 | 派发只在发起事件的 service 内部进行（`sessions` / `project` 的私有函数）：项目级以 `project`、会话级以 `sessions` 做 thisArg；业务代码禁止直接 `ctx.emit` | 按 project 过滤（已拍板）；省略 thisArg 会跨 project 串扰并吞掉首个对象参数 |
| D-NC6 | 贡献与顺序无关：同名工具冲突在装配时报错；contextBlock / streamDecorator / contextProjector / previewTransform 带显式 priority；不保证监听器的派发与完成顺序 | 已拍板；消除「顺序即语义」，`parallel` 的完成序本就不可依赖 |
| D-NC7 | 可选依赖：事件解耦为主；同时依赖基础与可选服务的拆成 `inject` 子插件；`ctx.get(name)`（strict）仅限门面与探测 | 已拍板；实测 #11 |
| D-NC8 | 不变量不做插件：路径穿越校验、写互斥、in-flight guard、event log、persist-before-callback、附件 sanitizer 钉在 `project` / `sessions` / `session` 内，依赖一律 required | core README 设计哲学第 6 条 |
| D-NC9 | 服务是稳定身份，运行期禁止 re-provide；`models` 的 key 与自定义 provider 原地更新 | 实测 #10：re-provide 重载整棵依赖树 |
| D-NC10 | 错误策略五类：贡献事件里失败的监听器已 push 的条目保留、记 warn；turn 钩子与决策类向上抛；广播类聚合后 warn；观察类由发起方捕获 | 插件自行兜底（已拍板）；已落库的事实不能被观察者异常影响 |
| D-NC11 | agent 事件流三分：delta 直连 sink、落库事实进 cordis、否决点经 pi 钩子桥 | 三类频率与语义不同（§4.7） |
| D-NC12 | 路径处理分两类：项目内相对路径走 `utils/paths`（POSIX，共享层）；OS 路径只在 `/node` 用 `node:path`。共享层不构造任何绝对路径：互斥锁 key 与 `filePath` 字段统一用项目内相对路径（互斥锁每 project 一把，相对路径即唯一身份；browser 形态没有绝对路径概念）。根入口 browser-safe，`/node` 子路径放 Node 平台插件 | 取代 Vite alias 兜底；保持 Windows 语义；实施中发现共享层用 POSIX `join` 拼 OS 绝对路径会产生混合分隔符 |
| D-NC13 | 外部插件契约改为 cordis Component，manifest 不变；不做 Capability 适配器 | 无已发布插件（已拍板） |
| D-NC14 | 兼容门面只覆盖 RPC 链路；REST 路由不在范围；`/host` 子路径保留到 NC4 | 已拍板；server / rpc 的 RPC 方法组注册仍依赖 `/host` |
| D-NC15 | `new-core` 为过渡名，NC3 末改名 `@spherse/core` 替换旧包 | 已拍板 |
| D-NC16 | 装配纪律：平台服务由独立子组件 provide；`ProjectComponent.apply` 为 async，逐个 `await ctx.use()` 并校验 `state === ACTIVE` | 实测 #3 / #16：`await` 一个 PENDING fiber 立即返回，不 await 则子组件失败静默 |
| D-NC17 | 审批统一保留工具级 `withApproval` 包装（MCP 工具并入）；`agent/tool/before` 只做否决，不做改参 | pi 1.3.0 的 `beforeToolCall` 只能返回 `{ block, reason, terminate }`；审批拒绝结果的形状（`details.rejected`）被前端识别，不能变 |
| D-NC18 | app ctx 由 new-core 的 `createAgentHost()` 创建，一个进程一个；server 现有的 `appHost` 并入（`createMultiProjectServer` 改为调用 `createAgentHost()`，不再自建 Context）；`models` 是进程级稳定服务，经 `ModelsHandle` 交给 RPC 的 settings 方法组 | 已拍板；re-provide 会重载所有 project（实测 #10），`models` 的归属必须唯一 |
| D-NC19 | pi 的 `transformContext` 首期不桥接 | 已拍板；core 现状零使用，出现消费者时按 `waterfall` 新增一个事件即可 |
| D-NC20 | RPC 方法组组件化（NC4）归 rpc 线；本设计只保证服务面与 `inject` 契约，不替 rpc 线出实施方案 | 已拍板；方法组是 RPC 层的消费者，与 core 的重写解耦 |

## 4. 架构

### 4.1 作用域树

```
app ctx（createAgentHost：logger / models）
 │
 └─ projectFiber = isolate(fs, sessionStore, memoryStore, project, access,
                           agents, sessions, triggers, mcp, memory, data)
                   .use(ProjectComponent, options)                    ← 每 project 一个
      ├─ 平台组件：fs / sessionStore / memoryStore（Node 或 browser 实现）
      ├─ 核心服务：project → access → agents → sessions
      ├─ 能力组件 ×N（fs skill … mcp trigger memory data）
      └─ 会话 fiber = projectFiber.ctx.isolate('session').use(SessionComponent, { agentId, sessionId })
           ctx.session = SessionRunner（pi Agent 的唯一持有者）
           会话级事件在会话 ctx 上派发，thisArg = sessions
```

- app ctx 由 new-core 的 `createAgentHost()` 创建，一个进程一个；server 现有的 `appHost` 并入（D-NC18）。
- 项目内所有 `use()` 必须经 `projectFiber.ctx`，组件才随 project fiber 一起销毁（实测 #13）。
- 服务内一切结构性操作（`use` / `provide` / `effect`）只用构造时捕获的 ctx：Service 方法里的 `this.ctx` 是调用方 ctx，用它创建的会话 fiber 会挂到调用方插件下（实测 #15）。
- 会话级子组件首期不开放：需要会话生命周期状态的插件以 sessionId 键控，并在 `session/closed` 时清理。
- 能力组件的排列顺序不承载语义（D-NC6）；数组顺序只决定启动先后。

### 4.2 服务清单

| 服务 | 作用域 | 提供者 | 吸收的旧模块 |
|---|---|---|---|
| `logger` | app | `createAgentHost` | cordis 内置 logger；注册 exporter 桥接宿主 `Logger`（dev 的结构接口保留为桥接与 compat 类型） |
| `models` | app | `ModelsService` | `model-providers/*`；只暴露 catalog / stream / 携带 key 的调用面，原始 key 不进插件可达面（D2） |
| `fs` | project | 平台组件 | `FsPort`：`NodeFsPort` / `OpfsFsPort` |
| `sessionStore`、`memoryStore` | project | 平台组件 | 两个工厂：sqlite / IDB |
| `project` | project | `ProjectService` | `ProjectStore` + `ProjectManager` 的配置、skills、index / changelog、写门面；持有 storage 选项（含可选的 `installSkillZip`）作为能力位；`[Service.init]` 异步 open / create / presets；disposer 执行 `ProjectStore.close()` |
| `access` | project | `AccessService` | `access/*`；`register(rule)` 返回 disposer |
| `agents` | project | `AgentsService` | `AgentStore` 聚合与 agent 增删改查（按 `sessionStore` / `memoryStore` 工厂构造 per-agent store）；发 `agent/*` 事件 |
| `sessions` | project | `SessionsService` | `SessionManager`：会话池、单飞 restore、会话目录查询（列表 / 历史 / 搜索 / 重命名）、runConfig；发 `session/updated` |
| `session` | session | `SessionComponent` | `AgentRunner` |
| `triggers` / `mcp` / `memory` / `data` | project | 对应能力插件 | `TriggerManager` / `McpConnectionManager` / 记忆管理面 / `DataStore` |

依赖声明（全部 required）：`project` → `fs`、`models`；`access` → `project`；`agents` → `project`、`sessionStore`、 `memoryStore`；`sessions` → `agents`；`SessionComponent` → `sessions`、`agents`、`project`。激活顺序由 inject 决定，不再依赖书写顺序。

### 4.3 事件契约

所有会话级事件都在会话 fiber 的 ctx 上派发，thisArg = `sessions`。过滤粒度是 project，因此每个载荷都带 `scope`。

贡献事件（装配时由 `SessionRunner` 派发，`parallel`；监听器向数组 push，派发后按 §4.5 合并）：

| 事件 | 载荷 | 取代 |
|---|---|---|
| `agent/tools` | `scope`、`tools: AgentTool[]` | `tools` |
| `agent/feature-tools` | `scope`、`tools: AgentTool[]` | `featureTools` |
| `agent/context-blocks` | `scope`、`blocks: ContextBlock[]` | `contextBlocks` |
| `agent/attachment-processors` | `scope`、`list: AttachmentProcessor[]` | `attachmentProcessors` |
| `agent/stream-decorators` | `scope`、`list: Prioritized<StreamDecorator>[]` | `streamDecorators` |
| `agent/context-projectors` | `scope`、`list: Prioritized<ContextProjector>[]` | `contextProjectors` |
| `agent/preview-transforms` | `scope`、`list: Prioritized<PreviewTransform>[]` | `previewTransforms` |

turn 钩子（`parallel`）：

| 事件 | 载荷 | 取代 |
|---|---|---|
| `agent/turn/before` | `scope`、`turn: TurnStart` | `turnHooks.beforeTurn` |
| `agent/turn/after` | `scope`、`turn: TurnEnd` | `turnHooks.afterTurn` |

其他会话级事件：

| 事件 | 派发 | 载荷 | 取代 |
|---|---|---|---|
| `agent/reload` | 观察 | `scope` | `turnHooks.onReload` |
| `session/event` | 观察 | `scope`、`SessionEvent` | `eventMiddlewares`（零实现者，删除） |
| `session/closed` | 观察 | `scope` | — |
| `agent/tool/before` | `waterfall` | `scope`、`ToolCallView`、`next`；返回 `{ block, reason }` 即短路 | pi `beforeToolCall` |
| `agent/tool/after` | 观察 | `scope`、`ToolResultView` | pi `afterToolCall` |

项目级事件（在 project fiber 的 ctx 上派发，thisArg = `project`）：

| 事件 | 派发 | 载荷 | 取代 |
|---|---|---|---|
| `agent/created`、`agent/updated` | 观察 | `AgentProfile` | `ProjectStore` 的 `agent_updated` |
| `session/updated` | 观察 | `SessionChangePayload` | `ProjectStore` 的 `session_updated` |
| `agent/deleted` | 广播 | `agentId` | `onAgentDeleted` |
| `agent/config-changed` | 广播 | `agentId`、`kind` | `onAgentConfigChanged` |

「观察」= 发起方以 `parallel` 派发、不 await、`.catch` 记 error（实测 #17）；「广播」= 发起方 `await parallel`，把 `AggregateError` 记 warn。会话级事件的发起方是 `SessionRunner`（装配与 turn 钩子）与 `sessions`（`session/event`、`session/closed`），项目级事件的发起方是 `agents` / `sessions`。

`pathRules` 并入 `access.register(rule)`（插件在 `apply` 内注册，随 fiber 摘除）；`shutdown` 由 fiber dispose 取代；`init` 由 `apply` / `[Service.init]` 取代。

类型草案（事件声明跟着发起方走：`new-core/services/session/events.ts` 声明会话级事件，`services/sessions/events.ts` 与 `services/agents/events.ts` 声明项目级事件；`Events` 与 `Context` 两个接口都要增强，否则 `ctx.sessions` 无类型）：

```ts
interface SessionScope {
  readonly agentId: string
  readonly sessionId: string
  readonly profile: AgentProfile
  readonly approval: ApprovalGate
  readonly ask: AskGate
  toolNames(): readonly string[]
}
interface TurnStart {
  readonly tools: NamespaceToolSet
  setContextRegion(kind: string, text: string | null): void
}
interface TurnEnd {
  readonly log: TurnEventAppender
  readonly context: {
    currentTokens: number;
    contextWindow: number | null;
    systemPromptTokens: number;
    maxOutputTokens: number | null;
  }
  summarize(input: { messages: Message[]; maxTokens: number; signal?: AbortSignal }): Promise<SummarizeOutcome | null>
}
interface Prioritized<T> {
  readonly priority?: number
  readonly value: T
}
type StreamDecorator = (base: StreamFn) => StreamFn
type ContextProjector = (messages: readonly AgentMessage[]) => AgentMessage[]
type PreviewTransform = (messages: readonly AgentMessage[]) => AgentMessage[]

declare module 'cordis' {
  interface Events {
    'agent/tools'(this: SessionsService, scope: SessionScope, tools: AgentTool[]): Awaitable<void>
    'agent/feature-tools'(this: SessionsService, scope: SessionScope, tools: AgentTool[]): Awaitable<void>
    'agent/context-blocks'(this: SessionsService, scope: SessionScope, blocks: ContextBlock[]): Awaitable<void>
    'agent/attachment-processors'(this: SessionsService, scope: SessionScope, list: AttachmentProcessor[]): Awaitable<void>
    'agent/stream-decorators'(this: SessionsService, scope: SessionScope, list: Prioritized<StreamDecorator>[]): Awaitable<void>
    'agent/context-projectors'(this: SessionsService, scope: SessionScope, list: Prioritized<ContextProjector>[]): Awaitable<void>
    'agent/preview-transforms'(this: SessionsService, scope: SessionScope, list: Prioritized<PreviewTransform>[]): Awaitable<void>
    'agent/turn/before'(this: SessionsService, scope: SessionScope, turn: TurnStart): Awaitable<void>
    'agent/turn/after'(this: SessionsService, scope: SessionScope, turn: TurnEnd): Awaitable<void>
    'agent/reload'(this: SessionsService, scope: SessionScope): void
    'session/event'(this: SessionsService, scope: SessionScope, event: SessionEvent): void
    'session/closed'(this: SessionsService, scope: SessionScope): void
    'agent/tool/before'(this: SessionsService, scope: SessionScope, call: ToolCallView, next: () => Promise<void>): Promise<ToolVeto | void>
    'agent/tool/after'(this: SessionsService, scope: SessionScope, result: ToolResultView): void
    'agent/created'(this: ProjectService, profile: AgentProfile): void
    'agent/updated'(this: ProjectService, profile: AgentProfile): void
    'session/updated'(this: ProjectService, change: SessionChangePayload): void
    'agent/deleted'(this: ProjectService, agentId: string): Awaitable<void>
    'agent/config-changed'(this: ProjectService, agentId: string, kind: AgentConfigChangeKind): Awaitable<void>
  }
  interface Context {
    sessions: SessionsService
    project: ProjectService
  }
}
```

载荷成员按现有消费者的真实用量逐项列出（`TurnStart` 对应 MCP，`TurnEnd` 对应 compaction），新增成员必须有消费者。decorator / projector / previewTransform 经 `Prioritized<T>` 携带 priority，且不再接收 `SessionView` 参数——监听器已拿到 `scope`，push 的是解析后的函数（现状的 `(view) => fn` 形态随 `SessionView` 一并退役）。

### 4.4 错误策略

| 事件类别 | 未兜底异常的处理 | 理由 |
|---|---|---|
| 贡献事件（tools / blocks / decorators …） | 其余监听器照常执行；失败监听器已 push 的条目保留，记 warn | **行为变化**：现状只有 `featureTools` / `contextBlocks` 兜底，`tools()` / decorator / projector 抛错会让会话创建失败；新策略下会话可用。事件不标识监听器来源，发起方无法按插件整体回滚 |
| turn 钩子（turn/before、turn/after） | 向上抛，turn 失败 | 插件自行兜底（已拍板） |
| 决策类（tool/before） | 向上抛，本次工具调用失败 | 否决出错不能静默放行；pi 会把钩子异常转成工具错误结果 |
| 广播类（agent/deleted、agent/config-changed） | 聚合为 `AggregateError` 后记 warn，逐个监听器全部执行 | 与现状「逐 capability warn 后继续」一致 |
| 观察类（session/event、agent/created、session/updated、reload、tool/after、session/closed） | 发起方捕获（含异步拒绝），记 error | 事实已落库，观察者不能反向影响事实路径 |

### 4.5 贡献事件的合并规则

监听器只订阅自己要贡献的事件，向数组 push：

```ts
export const name = 'fs'
export const inject = ['project', 'access']

export function apply(ctx: Context) {
  ctx.on('agent/tools', (scope, tools) => {
    const policy = ctx.access.forAgent(scope.profile)
    tools.push(createReadFileTool(ctx.project, policy), createWriteFileTool(ctx.project, policy))
  })
  ctx.on('agent/stream-decorators', (_scope, list) => {
    list.push({ priority: 50, value: hideWebSearchWithoutKey(ctx.models) })
  })
}
```

合并规则与派发顺序无关：

| 贡献 | 合并规则 |
|---|---|
| `agent/tools` | 按 `profile.tools` 白名单过滤；名字重复抛 `ConflictError`，会话装配失败，错误信息含工具名 |
| `agent/feature-tools` | 在白名单之后追加，不进目录；与已挂载工具同名 → 跳过并 warn（现状）；feature 工具之间同名抛 `ConflictError` |
| `agent/context-blocks` | 按 `(priority 降序, kind 升序, 渲染文本升序)` 排序，结果完全确定 |
| `agent/stream-decorators` | 按 priority 升序逐层包裹（先包裹者在内层）：priority 高者最外层、在线上先生效；同 priority 的相对顺序不保证 |
| `agent/context-projectors` | 与 decorator 同序的管线 |
| `agent/preview-transforms` | 按 decorator 的逆序重放（最外层先生效），与线上一致 |
| `agent/attachment-processors` | 顺序无关，逐个尝试 |

- priority 分段：project-instructions 1000、agent-profile 900、session-context 800、preloaded-context 700；内置插件显式声明——block：skill 300、time-perception 200、memory-guide 110、memory-core 100（同优先级会按 kind 字典序把 core 排到前面）；decorator：time-perception 100（最外层）、web-search 50（内层），与现状的包裹层次一致。第三方默认 100。需要确定先后就声明不同的 priority。
- `SessionScope` 是工具工厂可见的全部会话级环境；项目级依赖（`project` / `access` / `agents`）由插件经自己的 ctx 取，`ToolHost.projectStore` 这类聚合根不再下放。`toolNames()` 在 `agent/tools` 收集完成后解析，返回全部 `agent/tools` 贡献的名字（白名单之前），不含 feature 工具与 turn 时合并的命名空间工具——与现状 `toolCatalog` 口径一致，供 `manage_agent` 在调用时读取。
- 监听器可以 await（memory 读 core 是异步）；作者规则要求先构造完再一次性 push，失败时不留半成品。
- 同名工具冲突在会话装配时暴露（创建 / 恢复 / reload），不在项目打开时；错误只报工具名，不报插件名。
- MCP 保持现状的 turn 时合并：监听 `agent/turn/before`，经 `turn.tools.replaceNamespace('mcp__', tools)` 合并工具，经 `turn.setContextRegion('mcp', text | null)` 写入 `<mcp-context>`（由 bridge 存入 system message，取代正则替换）。两步都是按命名空间的整体替换，与派发顺序无关；每 turn 重试直到 revision 合并，`agent/config-changed(mcp)` 触发 reload。

**行为变化清单**（均源于「去掉顺序敏感性」）：

| 现状 | 新行为 |
|---|---|
| 同名工具后注册者静默覆盖先注册者 | 装配报错 |
| feature 工具之间同名，后者跳过并 warn | 装配报错 |
| `tools()` / decorator / projector 抛错 → 会话创建失败 | 该监听器未 push 的部分缺失，其余照常，记 warn |
| block 与 decorator 的顺序由插件数组决定 | 由 priority 决定；同 priority 的 block 按 kind 字典序 |

### 4.6 会话组件

```ts
const SessionComponent = {
  name: 'session',
  inject: ['sessions', 'agents', 'project'],
  apply(ctx: Context, { agentId, sessionId }) {
    const runner = new SessionRunner(ctx, agentId, sessionId)
    ctx.provide('session', runner)
    return () => runner.dispose()
  },
}
```

- `SessionsService` 在构造函数里把 ctx 存入普通字段 `home`；`open(agentId, sessionId)` 用 `home.isolate('session').use(SessionComponent, ...)`，`await fiber` 后登记 `sessionId → { ctx: fiber.ctx, fiber, runner }`。会话 ctx 即 `fiber.ctx`，无需闭包传出（实测 #6）。
- `runner.dispose()` = abort 在跑的 turn → 等待 settle（设上限，超时强制释放并记 error；首期实现未加上限，见 plan 偏差记录 21）→ 派发 `session/closed` → 释放（backlog「abort-and-drain」的 core 部分）。关闭顺序由 inject 链保证：会话排空 → sessions 清理 → `project` disposer 关 store（实测 #14）。
- `SessionRunner` 是唯一读写 pi `Agent` 状态的地方。turn 钩子经 `TurnStart` / `TurnEnd` 拿到窄面：`TurnStart.tools` 是命名空间工具集（`replaceNamespace(namespace, tools)`），`setContextRegion` 写 system message 的命名区域，`TurnEnd.log` 是现有 `TurnEventAppender`，`TurnEnd.summarize` 用不带 streamDecorator 的基础 streamFn、按当前请求前缀发起摘要（修复 §7 的 compaction 问题），`TurnEnd.context` 给出 token 用量。
- 贡献事件的派发与 §4.5 的合并规则都在 `SessionRunner.assemble()` 内，不对外导出；插件只经事件参与装配。
- 删除 agent 的顺序：排空该 agent 的会话 fiber → 广播 `agent/deleted` → 删除 agent 数据。广播放在删除之前，处理器才能读到 agent 的配置与存储做级联清理。

### 4.7 pi bridge（`new-core/bridge/`）

pi 的 agent loop 只在 bridge 内出现（D2）。bridge 是唯一接触 agent loop 的层，负责构造 `Agent`、挂直连事件管线、把 pi 的钩子选项桥接到事件；provider 侧（`services/models`）值 import pi-ai，pi 的消息类型经 bridge 与服务类型对外投影。直连管线写死为 log → sanitizer → persist → sink 四步，不再有通用 middleware 组合子（capability middleware 零实现者）：

| 类别 | 例子 | 频率 | 接入点 | 处理 |
|---|---|---|---|---|
| delta | `message_update`、`tool_execution_update` | 每个 token | `agent.subscribe` | 直连 sink（log → sanitizer → persist → RPC 通道），不进 cordis |
| fact | 每条落库的 `SessionEvent` | 每条消息 | `SessionEventLog.appendBatch` 成功之后 | `session/event`；为记忆自动记录、用量统计、eval 提供统一的观察点，与 backlog「统一 chat 事实流为原始 SessionEvent」同向 |
| veto | 每次工具调用 | 每次调用 | pi `beforeToolCall` / `afterToolCall` | `agent/tool/before`（`waterfall`，否决即短路）；`agent/tool/after` 为观察类，bridge 对 pi `afterToolCall` 包 try/catch |

- pi 1.3.0 的 `beforeToolCall` 只能返回 `{ block, reason, terminate }`，不能改参；`agent/tool/before` 因此只做否决，用于策略类扩展（如调用上限）。审批不迁到这里（D-NC17）：既有工具与 MCP 工具的审批都保持 `withApproval` 包装，拒绝结果仍是 `details.rejected: true`。
- 不走 cordis 的只有 delta：cordis 每次派发要做 hooks 过滤加 Proxy，且观察类事件需要 `parallel` 派发。
- pi 的 `transformContext` 首期不桥接（D-NC19）：core 现状零使用；`beforeToolCall` / `afterToolCall` 首期照做。

### 4.8 可选依赖

| 情形 | 做法 | 例 |
|---|---|---|
| 可选功能扩展基础流程 | 订阅贡献事件，基础侧零感知 | memory 加 block / 工具、trigger 加工具 |
| 可选功能暴露自己的门面 | 由可选插件自己注册，基础方法组里不出现分支 | memory 的 RPC 方法从 `agents` 基础组拆到 memory 插件 |
| 第三方插件同时依赖基础与可选服务 | 拆成带 `inject: ['memory']` 的子插件，cordis 保证 memory 不在就不启动、卸载时跟着卸载 | — |

`ctx.get(name)` 绕过 inject、无激活门控、无生命周期联动，只允许用于门面取插件提供的服务与探测（能力矩阵上报）；业务目录下 lint 禁用。

### 4.9 外部插件

- 位置与 manifest 不变（`.spherse/plugins/<dir>/manifest.json`：`name` / `version` / `main` / `engines`）。
- `main` 的 default export 改为 cordis Component：`{ name, inject, apply }` 或 class；`inject` 的数组与对象两种形式都校验，只能声明服务白名单内的名字。
- 失败策略沿用 dev 的 D-P5 两段分档：manifest / 形状 / import / 白名单违例 → warn 跳过并记入装载报告；`init` 运行时失败 → 项目装配失败（`await ctx.use()` 以原始错误 reject，实测 #4）。外部插件与内置工具同名 → 会话装配报错（§4.5），这是新的失败面。
- 仅 Node 形态装载；loader 住在 `/node`，不进 browser 模块图（机制与现状相同）。

### 4.10 兼容门面（过渡期）

`new-core/compat/` 提供与现状同形的对象，内部全部转发到服务：

| 门面成员 | 来源 |
|---|---|
| `runtime.projectManager` | `project` + `agents` + `sessions` 的聚合视图（方法集见 §2.3，含 `getAgentMemory`） |
| `runtime.sessionRuntime` | `sessions` 服务 |
| `runtime.triggerManager`、`runtime.dataStore` | `projectFiber.ctx.get('triggers')` / `.get('data')`（strict；插件提供的服务在该 ctx 上不能直接读，实测 #2）；缺失时 getter 抛错，与现状一致 |
| `runtime.deleteAgent` / `deleteSession` / `updateAgent` / `updateAgentMcp` / memory ×5 | 转发 `agents`、`sessions`、`memory`；`deleteSession` 返回 Promise（排空在后台完成，现有调用方不 await，行为等同现状的立即返回） |
| `runtime.shutdown()` | `await projectFiber.dispose()` |
| `runtime.projectId`、`runtime.host`（= `projectFiber.ctx`） | 直接映射 |
| `runtime.timerService` | 仅为既有测试保留，随门面删除 |
| `projectManager.onAgentChange` / `onSessionChange` | 转接为 `agent/updated` / `session/updated` 监听，返回 disposer；同时保留 `offAgentChange(handler)` / `offSessionChange(handler)`（handler → disposer 映射）；shutdown 之后调用返回 no-op disposer 并 warn（实测：dispose 后的 ctx 上注册 effect 会抛错） |
| `runtime.capabilities` / `loadCapability` / `unloadCapability` / `pluginLoadReport` | 不提供（外部零调用）；外部插件装载报告改由 loader 直接返回 |

`/host` 子路径保留到 NC4：导出 `HostContext` 类型、`HostServiceKey`（`rpcMethods` / `hub`）与 `createAgentHost`，供 `packages/rpc/src/host-bridge.ts` 与 server 注册方法组。门面是唯一保留旧形状的地方，NC4 随 RPC 方法组组件化一并删除。

### 4.11 插件作者规则

1. disposer 内不再解析服务（实测约束 1）；需要的数据在 effect 建立时捕获。
2. turn 钩子自行兜底；监听器不得阻塞事件管线。
3. 监听器用闭包里的 `ctx`，不依赖 `this`（`this` 是每次派发新建的 Proxy，读 `#field` 会抛错，实测 #18）；服务不用 `#private` 字段。
4. Service 内为自身做的结构性操作（`use` 子组件、`provide`、给自身登记 effect）只用构造时捕获的 ctx（实测 #15）；替调用方登记、应随调用方 fiber 摘除的资源（如 `access.register(rule)`）用方法内的 `this.ctx`——它是调用方 ctx，这正是 cordis 可释放方法的机制。
5. 日志统一用 `ctx.logger`（printf 风格）；宿主 `Logger`（pino 风格）只在 exporter 桥接与 compat 类型出现。
6. 事件只由发起它的 service 派发，业务代码不直接 `ctx.emit` / `ctx.parallel`；可选依赖按 §4.8 三情形处理，业务代码不用 `ctx.get`。
7. 贡献事件的监听器先构造完再一次性 push；工具名全局唯一；需要确定先后就声明不同的 priority。
8. `agent/tool/before` 的监听器必须 `return next()`，否则等于静默放行并跳过后面的监听器（cordis `waterfall` 语义）；要否决就返回 `{ block: true, reason }`。
9. 不持有 `TurnStart` 及其 `tools` 的引用：`TurnStart.tools` 是会话级的长生命周期对象，插件只能在 turn 钩子内通过它替换自己的命名空间。

## 5. 包形态与目录

```
packages/new-core/                      过渡名，最终改名 packages/core
  src/
    cordis.ts          唯一运行时 import 点，再导出 cordis 类型
    host/              createAgentHost / openProject / ProjectComponent（本身是 cordis 组件）
    services/          models / project / access / agents / sessions / session
                      sessions 含事件声明、派发与 fold；session 含装配与 §4.5 合并规则
    bridge/            pi 桥：Agent 构造、直连事件管线（log → sanitizer → persist → sink）、pi 钩子 → 事件
    plugins/           15 个能力组件，各自 = index.ts + tools + 私有 store（compaction 含 plan / digest）
    node/              /node 子路径：node-fs-port、sqlite-session-store、sqlite-memory-store、
                       run-command、skill-zip-install、marketplace-zip、external-plugin-loader
    utils/             paths、token estimate 等纯函数
    presets.ts / index.ts
    compat/            兼容门面与 /host
```

- 不设 `kernel/`：原 kernel 的 `Capability` / ports / `TurnHooks` / `EventPipeline` / `serializeBlocks` 全部退役。事件词汇表归发起方，派发是发起方的私有函数，合并规则在 `SessionRunner.assemble()`，fold 归 `sessions`，compaction plan 归 compaction 插件，paths / token estimate 归 `utils`。

- 导出面：根入口 browser-safe；保留 `/node`（Node 平台插件与 `createProject`）、`/errors`、`/trigger/validation`、`/paths`、`/host`（至 NC4）；`/assemble` 随旧装配删除。
- lint：共享层禁 `node:*`（`/node` 除外）、全包禁 `ctx.plugin`、业务目录禁 `ctx.get` 与直接 `ctx.emit` / `ctx.parallel`。
- browser 构建对 `@modelcontextprotocol/client/stdio` 与 `node:process` 的动态 import 仍需 external 配置（stdio MCP 继续经动态 import 隔离在 Node 侧）。

## 6. 装配时序

```ts
createAgentHost({ logger?: Logger }): { ctx: Context; models: ModelsHandle; dispose(): Promise<void> }
openProject(app: HostContext, options: OpenProjectOptions): Promise<{ ctx: Context; fiber: Fiber; runtime: ProjectRuntimeLike }>
interface OpenProjectOptions {
  projectRoot: string
  projectName?: string
  logger?: Logger
  runConfig?: { defaultModel?: string; sampling?: SamplingParams; thinkingLevel?: ThinkingLevel }
  storage: ProjectStorageOptions
  plugins?: Component[] | ((builtin: Component[]) => Component[])
}
```

```
createAgentHost({ logger? })                         app 级，一个进程一个
  1. new Context()；注册 logger exporter 桥接宿主 Logger
  2. await ctx.use(ModelsService) → provide models（跨 project 共享；ModelsHandle 供 RPC 的 settings 方法组使用）

openProject(app.ctx, options)
  1. ctx = PROJECT_SERVICES.reduce((c, n) => c.isolate(n), app.ctx)
  2. fiber = ctx.use(ProjectComponent, options)
       apply（async，逐步 await 并校验 state === ACTIVE）：
         a. 逐个 await ctx.use(平台组件)        fs / sessionStore / memoryStore
         b. await ctx.use(ProjectService)         [Service.init]：open / create / presets
         c. await ctx.use(AccessService)、use(AgentsService)、use(SessionsService)
         d. 按数组顺序逐个 await ctx.use(plugin)   顺序只决定启动先后，不承载语义
         任一子组件未在 await 后变为 ACTIVE → 抛错并指明组件名与它等待的服务
  3. await fiber                                   失败 → dispose 级联关闭已打开的资源 → reject
  4. return { ctx: fiber.ctx, fiber, runtime: 兼容门面 }
```

- 会话装配（创建 / 恢复 / reload）：bridge 依次派发贡献事件，每个事件 `await parallel` 并捕获 `AggregateError` 记 warn，再按 §4.5 合并；随后构造 pi `Agent`。
- 关闭：`await fiber.dispose()` → 状态迁移通知 → 依赖方先卸载（会话 fiber abort + 排空 → sessions 清理）→ `project` disposer 执行 `ProjectStore.close()`（关闭 sqlite 句柄）。父组件自身不挂「排空后清理」的 effect（实测 #14）。
- 桌面：`createProject(root, opts)` = 兼容导出，内部以 Node 默认 storage（`NodeFsPort` / sqlite / `installSkillZip`）+ 全量插件（含 run_command）+ 外部插件调用 `openProject`；`logger` 取 `logger.child({ projectRoot })`，`runConfig` 来自 server 传入的默认值。
- browser：`openProject(app.ctx, { storage: OPFS / IDB 工厂, plugins: defaultProjectPlugins })`，不含 run_command 与外部插件。

## 7. 顺带修复清单

| 问题 | 位置 | 处置 |
|---|---|---|
| 模块级 `defaultCatalog`，注入 catalog 的 key 到不了图片生成与 web-search | `core/model-providers/index.ts:7` | 删除；两处改读 `ctx.models` |
| `getImageSupportedProviders()` 读模块级 catalog | `core/model-providers/index.ts:9-11`、消费方 `packages/rpc/src/methods/settings.ts` | 改为 `createAgentHost().models.getSupportedProviders()` |
| server 写 `process.env`、browser 调 `setProviderApiKeys`，两形态配置方式不同 | `packages/server/src/model-settings.ts:145-161`、`packages/browser/src/worker/rpc-app.ts:70-71` | 统一为 `models.configure()` 原地更新 |
| MCP 工具不经审批门 | `core/capabilities/mcp/index.ts` | MCP 工具合并时包 `withApproval`（yolo 免）；`mcp.json` 可按 server 声明 `trusted` 免审批，细节 NC2 定 |
| compaction 摘要请求经过 streamDecorator | `core/capabilities/compaction/summarize.ts:52` | 走 `TurnEnd.summarize` 的基础 streamFn |
| `SkillStore` 默认自建 mutex | `core/store/skill.ts:56` | mutex 由 `project` 唯一持有，必填注入 |
| `closeAll` 不 abort 在跑的 turn | `core/session/session-manager.ts:271-276` | 会话 fiber disposer：abort → 排空 → 释放 |
| 装配失败不关已打开的 store | `core/assemble.ts:155-170` | init 失败即 fiber dispose 级联关闭 |
| 根入口非 Node-free、`node:path` 散落 | `core/index.ts:30-32,76` | D-NC12 |
| loader 不校验 `eventMiddlewares` | `core/plugins/loader.ts:28-45` | 随契约更换消失（Component 形状校验） |
| `contextBlocks` 收到 `ToolHost` | `core/session/agent-assembly.ts:197` | 载荷只有 `SessionScope` |
| `StoreRegistry`、`host.sessionId`、`metaDir` 死端口 | `core/kernel/ports.ts` | 删除 |

## 8. 实施顺序

| 阶段 | 内容 | 出口判据 |
|---|---|---|
| NC0 | 包骨架；cordis 精确锁与 `src/cordis.ts`；rc.14 行为探针测试（调研篇 18 项断言各一条单测，另含「不 await 子组件则失败静默」一例）；lint：共享层禁 `node:*`、全包禁 `ctx.plugin`、业务目录禁 `ctx.get` 与直接派发 | 探针测试全绿；lint 生效 |
| NC1 | 服务层：logger 桥、`models`、三个平台端口组件、`project` / `access` / `agents` / `sessions` / `session`；事件声明与派发随各服务落地；dispose 级联与 abort-and-drain；领域纯函数（fold / compaction plan / token estimate / paths）平移 | §9 可平移类测试全绿；Node 与 browser mode（补 `openProject` 冒烟，dev 现无）两形态装配冒烟通过 |
| NC2 | 15 个 capability → Component；7 个贡献事件与合并规则（冲突报错、priority）；turn 钩子载荷拆分；`session/event`；pi 钩子桥；§7 清单 | §9 重写类测试全绿；顺序无关契约测试全绿 |
| NC3 | 兼容门面与 `/host`；server / rpc / browser 切换 import；server 以 `createAgentHost()` 取代自建 `appHost`（D-NC18）；删除旧 core 的 host / plugins / kernel / assemble / factory / project-runtime；外部插件 loader 以 Component 契约重做；包改名。**前置：REST 路由已删除** | rpc / server / browser 现有测试除 import 路径与 §9 迁移清单外零 diff；desktop e2e RPC 场景全绿 |
| NC4 | （归 rpc 线，D-NC20；本设计只保证服务面与 `inject` 契约）RPC 方法组改为带 inject 的组件；bus 接线与 model settings 的 glue 下沉为共享组件；删除门面与 `/host` | 可选方法组随插件装卸自动启停 |

## 9. 测试

- **cordis 行为探针**：调研篇 18 项断言各一条单测，钉住本设计依赖的语义；rc 升级时最先变红。
- **顺序无关契约测试**：打乱插件数组顺序、给部分监听器注入延迟，装配结果一致；同名工具（`agent/tools` 之间、feature 工具之间）冲突报错；`withApproval` 等既有包装不受影响。
- **生效时机契约测试**：插件装载后 turn 钩子 / 事实事件立即生效，贡献事件在下次装配生效；卸载后监听立即摘除；运行中的 turn 不受影响。
- **服务契约测试**（AGENTS 红线：消费方包 server / desktop 至少各一条；rpc / browser 作为新增消费方一并覆盖）：对 `project` 写门面与 `sessions` 各至少一条不 mock 被测方法的测试，锚点从 PM 门面迁移。
- **两形态共用用例**：store 端口契约套件（dev 已有）继续共用；`openProject` 增加 browser mode 冒烟。
- **热路径**：`session/event` 派发开销做一次基准并记录，不设门槛。
- **core 测试处置三分类**（NC1 / NC2）：
  - 可平移：store 端口契约、fold / compaction / token estimate、access、data、trigger scheduler / validation、各工具单测、MCP client / 连接管理、model-providers。
  - 重写：围绕 `Capability` 折叠与装配的用例（`builtin-assembly`、`agent-assembly-blocks`、`p2-behaviors`、`factory` / `assemble` 系列、`dynamic-capability-loading`）→ 以顺序无关契约测试、生效时机契约测试与装配探针替代；其中断言「同名覆盖」的用例改为断言报错。
  - 删除：`host/cordis-host`、贡献收集器、`CapabilityRegistry`，以及 `kernel/` 组合子自身的单测（event-pipeline / turn-hooks / kernel）。
- **消费方测试迁移清单**（NC3）：伸入私有成员的用例需重写——`runtime.projectManager.projectStore`、`runtime.sessionRuntime.sessions`、`runner.agentRef` 的直接访问（server / rpc 测试共 5 个文件）；`createProject` 对 stub catalog 的 `as never` 转换。

## 10. 风险表

| 风险 | 缓解 |
|---|---|
| rc API 变动 | 精确锁 rc.14；唯一运行时 import 点；探针测试钉住语义（NC0） |
| 插件在 disposer 里解析服务、用 `this.ctx` 建结构、在监听器里依赖 `this`，都会静默出错 | 写入作者规则；logger exporter 必装；探针测试覆盖这些路径 |
| 异步监听器的拒绝逃逸为 unhandledRejection | 观察类事件统一 `parallel` 派发 + `.catch`；业务代码禁止直接派发 |
| 既有行为隐式依赖插件顺序 | 顺序无关契约测试在 NC2 跑全量内置插件；priority 显式声明内置分段 |
| 事件派发进入热路径 | 仅 delta 之外的类别走事件；bridge 内 `message_update` 不经 cordis |
| Windows 路径语义 | OS 路径只在 `/node` 用 `node:path`；读码推断、未在 Windows 实测，NC1 在 Windows 上跑一次 store 契约套件 |
| 重写规模（17k 行非测试 + 23k 行测试） | store / tools / 领域纯函数大面积原样迁入；host 与 kernel 整体退役，重写面集中在装配与门面；分四阶段各自可验证 |
| 与 dev 长期并行合并冲突 | new-core 是新包，与旧 core 并存到 NC3；NC3 一次性切换 import 并删除旧文件 |
| REST 路由悬空 | NC3 前置删除（D4 既定），由 server 线执行 |
| 双形态行为分叉 | 同一套组件 + 平台插件差异；store 契约套件共用；`openProject` 两形态冒烟 |
| 兼容门面固化 | 门面只保 RPC 链路所需成员；NC4 随方法组组件化删除 |

## 11. 待确认

无。原三项已于 2026-12-03 按讨论结论定为决策：

| # | 问题 | 结论 |
|---|---|---|
| O-NC1 | app ctx 归属 | 已拍板 → D-NC18 |
| O-NC2 | pi `transformContext` 是否首期桥接 | 已拍板 → D-NC19 |
| O-NC3 | RPC 方法组组件化（NC4）归属 | 已拍板 → D-NC20 |

## 12. 文档同步（预填）

- `docs/official/project-structure.md`：`packages/new-core` 目录、`/node` 与 `/host` 子路径；NC3 改名与旧 core 删除
- `docs/official/architecture/core.md`：作用域树、服务清单、装配时序、关闭时序
- `docs/official/architecture/capabilities.md`：事件清单、合并规则、错误策略、priority 分段、外部插件 Component 契约；删除「贡献通道 / 生效矩阵」节与「注册顺序是全局载荷语义」表述
- `packages/core/README.md`（随包迁移）：§4.11 插件作者规则
- `docs/dev/decisions/`：新增 ADR「core 以 cordis fiber + 事件为唯一扩展机制，自研 kernel 退役，贡献与顺序无关」，修订 ADR-0002（Capability 内核）与 ADR-0003（唯一装配点 → inject 决定激活顺序）
- `docs/dev/backlog.md`：完成「Capability 接口拆分调研」「session ⇄ capabilities 分层渗漏收敛」「架构契约可测试化（导出面与分层 lint）」；「PM 写入门面改为声明式校验组合」「shutdown 生命周期统一契约」按本设计重写范围

## Review 处理记录（2026-12-03）

review 时间：2026-12-03，sub agent review（事实核查 + cordis rc.14 语义复核 + 架构评估 + 完整性 / 可测试性）。#14–#18 为复测 review 结论时补充的断言，已回写调研篇。I8 的处置其后经讨论再次修订，见下一节。

**Critical（4 条，全部成立，已修）**

- **C1（`agent/tool/before`「改参」不可实现）**：pi 1.3.0 的 `beforeToolCall` 只能返回 `{ block, reason, terminate }`。处置：事件降为仅否决，删除「改参 / 参数脱敏」表述；审批保持工具级包装（D-NC17）。✅
- **C2（观察类 `emit` 下异步监听器的拒绝成为 unhandledRejection）**：复测成立（#17）。处置：观察类改为 `parallel` 派发、不 await、`.catch` 记 error；调研篇约束 2 同步。✅
- **C3（父组件内直接 provide 平台服务使 `await ctx.use(ProjectService)` 立即返回）**：同一 fiber 内 provide 的服务要等 fiber ACTIVE 才对子 fiber 可见。处置：平台服务由独立子组件 provide，`ProjectComponent.apply` 为 async 并逐个 `await` + ACTIVE 校验（D-NC16、§6）；实测 #16 钉住机制。✅
- **C4（`serial` 下多个 `agent/tool/before` 监听器互相短路）**：处置：改 `waterfall`，否决即短路、无否决全部执行。✅

**Important（14 条，全部成立，已修；I8 见「讨论后修订」）**

- **I1（Service 方法内 `this.ctx` 是调用方 ctx，会话 fiber 会挂到调用方插件下）**：复测成立（#15）。处置：结构性操作只用构造时捕获的 ctx；作者规则 4。✅
- **I2（「排空后关 store」的父级 effect 时序相反）**：复测成立（#14）。处置：删除该步骤，`ProjectStore.close()` 放 `project` disposer；调研篇 #9 措辞修正。✅
- **I3（不 await 子组件时 init 失败静默）**：处置：并入 D-NC16，NC0 探针覆盖。✅
- **I4（删除 `/host` 打断 RPC 链路）**：`packages/rpc/src/host-bridge.ts`、`packages/server/src/rpc/ws-rpc.ts` 依赖 `/host`。处置：`/host` 保留到 NC4；`createAgentHost()` 返回形状写入 §6；D-NC1 措辞改为「运行时 import 唯一点，类型经 new-core 再导出」。✅
- **I5（门面漏 `session_updated` 流与 `off*` 方法）**：处置：新增 `session/updated` 事件；门面 `on*` 返回 disposer 并保留 `off*(handler)`；`projectManager` 聚合视图补 `getAgentMemory`。✅
- **I6（会话级事件实为项目级过滤、载荷缺会话身份）**：处置：会话级事件载荷统一带 `scope`；新增 `session/closed`；会话级子组件首期不开放（§4.1）。✅
- **I7（审批迁到 `beforeToolCall` 改变拒绝结果形状）**：`details.rejected` 被前端识别。处置：审批统一保留 `withApproval`（含 MCP）。✅
- **I8（监听顺序 = fiber 激活顺序，非插件数组顺序）**：首次处置为「登记式 `ctx.contribute()` + 按登记序合并」；该处置经讨论撤回，见「讨论后修订」。
- **I9（子 fiber 提供的服务在 `projectFiber.ctx` 上读不到）**：处置：门面用 strict `ctx.get(name)` 取插件提供的服务。✅
- **I10（全量改用 POSIX-only `utils/paths` 改变 Windows 语义）**：读码推断。处置：D-NC12 拆为项目内相对路径（`utils/paths`）与 OS 路径（`/node` + `node:path`）两类；lint 范围限定共享层；风险表登记 Windows 实测项。✅
- **I11（`openProject` 签名与依赖声明缺口）**：处置：§6 补全 `OpenProjectOptions` 与 `createAgentHost()` 返回形状；`installSkillZip` 作为 storage 能力位由 `project` 持有；依赖声明按 AgentStore 实际需要修正。✅
- **I12（`agent/deleted` / `agent/config-changed` 时机与错误策略未定）**：处置：§4.4 新增「广播类」；§4.6 写明删除顺序。✅
- **I13（MCP 改 assemble 期连接的回归风险与双路径）**：处置：保留 turn 时合并路径，删除 assemble 期表述；`<mcp-context>` 改经 `TurnStart.setContextRegion` 写入。✅
- **I14（收集类降级是行为变化）**：处置：§4.4 显式标注；§4.5 列出行为变化清单。✅

**Medium（15 条，全部成立，已修）**

- **M1**（监听器 `this` 是 Proxy）→ 复测成立（#18），作者规则 3。✅
- **M2**（`node:path` 31 个文件；`timerService.stop()` 22 个测试文件）→ 修正数字。✅
- **M3**（dispose 后注册 effect 抛错）→ 门面 `on*` 在 shutdown 后返回 no-op disposer 并 warn。✅
- **M4**（省略 thisArg 跨 project 串扰并吞掉首个对象参数）→ D-NC5：派发集中在发起事件的 service 内部（首次写作「kernel 封装」，经「讨论后修订」3 改为 service 私有函数）。✅
- **M5**（两套 logger API）→ 作者规则 5。✅
- **M6**（`getImageSupportedProviders()` 依赖 `defaultCatalog`）→ §7 补一行。✅
- **M7**（默认 priority 下 block 顺序变化）→ 内置插件显式分段（skill 300 / time-perception 200 / memory 100）；同 priority 按 kind 字典序（§4.5）。✅
- **M8**（`toolNames()` 时机与口径）→ §4.5 写明。✅
- **M9**（`session/event` 同步阻塞）→ 并入 C2 处置。✅
- **M10**（类型增强不完整）→ `Events` 与 `Context` 同时增强；类型经 new-core 再导出（D-NC1）。✅
- **M11**（契约测试包写错）→ 改为 server / desktop + rpc / browser。✅
- **M12**（测试平移无清单）→ §9 三分类。✅
- **M13**（`deleteSession` 异步化）→ §4.10 写明返回 Promise 与调用方影响。✅
- **M14**（browser external 仍需）→ §5 注明。✅
- **M15**（外部插件失败策略未定）→ §4.9 沿用 D-P5 两段分档，白名单覆盖数组与对象形式。✅

**Minor（7 条，全部成立，已修）**

- **m1**（行数与文件数）→ 修正：tools 25 文件、session 其余 ~1200、杂项 ~750。✅
- **m2**（引用不精确）→ 修正：15 成员、`capability.ts:24-42`、`agents.ts:111-191`、`index.ts:30-32,76`。✅
- **m3**（`agent/tool/after` 定位不一致）→ 明确为观察类，bridge 对 pi `afterToolCall` 包 try/catch。✅
- **m4**（关闭顺序措辞）→ 修正为 `project` disposer 关 sqlite 句柄。✅
- **m5**（漏 desktop 消费方）→ 补入 §2.3。✅
- **m6**（`access` 依赖未声明）→ 补 `access → project`。✅
- **m7**（inject 白名单形式）→ 并入 M15。✅

## 讨论后修订（2026-12-03）

review 之后与 owner 讨论收集类贡献的形态与 kernel 的去留，三处修订：

1. **`ctx.contribute()` 撤回**。I8 的首次处置引入「登记入口 + 带多个添加方法的 sink」，与 `Capability` 是同一形状（一个入口、一组可选的贡献成员），只是从 15 个成员缩到 4 + 3 个；最初设计里的 `AgentBuilder` 有同样问题。修订为每种贡献一个事件，载荷是 `scope` 加单一类型的数组，插件只订阅自己贡献的那一种（D-NC4、§4.3、§4.5）。不再有自研的贡献接口（kernel 的去留见第 3 条）。
2. **去掉顺序敏感性**（owner 拍板）。`contribute` 的唯一用途是让合并顺序确定，以保住「同名工具静默覆盖」。改为：同名工具冲突在装配时报错；block / decorator / projector / previewTransform 带显式 priority，block 的同 priority 按 kind 字典序；不保证派发与完成顺序（D-NC6）。贡献事件因此统一用 `parallel` 派发，不需要任何顺序机制。
3. **kernel 退役**（owner 拍板）。原设计只退役了 `Capability` 接口，仍保留 `kernel/` 目录，并用「kernel」指代发事件、合并贡献的代码。修订为不设 kernel 层：事件词汇表归发起方（`session` / `sessions` / `agents`），派发是发起方的私有函数，合并规则在 `SessionRunner.assemble()`，fold 归 `sessions`，compaction plan 归 compaction 插件，paths / token estimate 归 `utils`；`EventPipeline` / `TurnHooks` / `serializeBlocks` 组合子一并退役，delta 管线在 bridge 内写死为四步。判断标准：插件只依赖 cordis 的概念（ctx、服务、事件），不依赖任何自研 kernel API（目标 1、D-NC4、D-NC5、§5）。

随之调整：

- **`TurnView` 拆分**：原设计把工具集、上下文区、事件 appender、`request()` 捆在一个对象里。修订为按事件给载荷——`agent/turn/before` 得 `TurnStart`（命名空间工具集、上下文区，对应 MCP 的用量），`agent/turn/after` 得 `TurnEnd`（事件日志、token 用量、`summarize()`，对应 compaction 的用量）。载荷成员逐项对应现有消费者，新增成员必须有消费者（§4.3）。
- **O-NC4 关闭**：事件不标识监听器来源，发起方无法按插件整体丢弃贡献；定为「失败监听器已 push 的条目保留」，并以作者规则要求先构造完再一次性 push。
- **新增行为变化清单**（§4.5）：同名工具与同名 feature 工具从静默处理改为报错；block / decorator 顺序改由 priority 决定。
- **外部插件新增失败面**：与内置工具同名会导致会话装配报错（§4.9）。现 loader 的冲突预检查的是插件 id，不是工具名。
- **测试**：新增顺序无关契约测试，断言「同名覆盖」的既有用例改为断言报错（§9）。
- **实施步骤 6A 的补充**：turn 时命名空间工具与已挂载工具同名改为抛 `ConflictError`（原 MCP 静默改名为 `name__2`）；`toolNames()` 按字母序返回；同类型的两个附件处理器抛 `ConflictError`；`render()` 抛错的 block 被丢弃并 warn；`TurnEnd.context.contextWindow` 在模型未解析时为 `null`（草稿写的是 `number`）；作者规则 8、9 为新增。
- **实施步骤 6B / 6C 的补充**：`agent/deleted` 在删除数据之前广播；`TurnEnd.context` 增加 `maxOutputTokens`（compaction 据此收窄摘要上限）；memory 两个 block 的 priority 为 guide 110、core 100；`run_command` 是 Node 专属插件，由 `createProject` 默认加入；MCP 命名空间冲突抛 `ConflictError`；`triggers.on()` 经调用方 ctx 登记，随订阅方卸载摘除。步骤 7 待办见 plan 偏差记录 29（server 的模型设置改走 `models.configure`、根入口补导出、`web_search` 的 key 调用面）。
- **D-NC12 补充**（实施步骤 3 中发现）：共享层用 POSIX `join` 拼 OS 绝对路径在 Windows 上得到混合分隔符，`createSkill` 与 `installSkillZip` 的互斥锁 key 会不一致。补充为：互斥锁 key 与 `filePath` 字段统一改用项目内相对的 POSIX 路径，共享层不构造绝对路径。`filePath` 的语义变化在 NC3 核对消费方。
- **待确认项清零**：O-NC1–O-NC3 按讨论结论定为 D-NC18–D-NC20（app ctx 由 new-core 创建并并入 server 的 `appHost`；`transformContext` 首期不桥接；NC4 归 rpc 线）。

## 实施 review 处理记录（2026-12-04）

实现完成后派只读 sub agent 对照本文与代码审查（core 两半 + 消费方切换），反馈分级处理。以下各条与本文正文不一致时以此为准，细节见 `plan.md` 记录 44–55。

- **路径（ADR-0017）**：路径约定细化为——`toProjectRelativePath` 是唯一的规范化入口（项目内绝对路径折回相对、`\` 一律视为分隔符、盘符绝对路径与根外路径拒绝），策略 / 互斥锁 key / FsPort 只用规范形；OS 语义的 `isPathInside` / `resolveOsPath` 经 `/node` 导出，消费方处理 OS 绝对路径只能用它们。D-NC12「保持 Windows 语义」对消费方的部分由此落实。
- **`memory` 不是服务**：§4.1 / §4.2 / §4.8 把 `memory` 列为 memory 插件 provide 的服务——实现里记忆读写归 `agents`，memory 插件只 inject `agents`。§4.8「可选功能暴露自己的门面」在 memory 上不成立，待真实需求出现再定。
- **删除 agent 的事件面**：§4.3 的事件表增加观察类 `agent/delete-completed`（数据删除之后）；`agent/deleted` 保持「删除之前」（插件清理）。对外通知（门面 `onAgentChange`、总线映射）以 `delete-completed` 为准。删除编排（先排空会话）归 `AgentsService.delete()`，排空步骤经 `beforeDelete` 登记。
- **关闭时不派发 `agent/turn/after`**：§4.6 的关闭时序补充——会话关闭导致的 abort 不触发 turn 后钩子（否则 compaction 会发一次注定超过排空上限的摘要请求）。
- **事件派发位置**：§4.3「会话级事件在会话 fiber 的 ctx 上派发」——实现中 `session/event` / `session/closed` 在 `sessions` 自己的 ctx 上派发，靠 thisArg 过滤，等价。
- **依赖声明**：§4.2 的 `sessions` 依赖为 `agents`、`models`（无 `project`）；`SessionComponent` 另 inject `access`、`models`。
- **`withApproval`**：gate 必填，没有 fail-open 分支。
- **函数形态的 `builtin`**：§6 装配时序里 `openProject` 的函数形态拿到 browser 内置清单，`createProject` 的函数形态拿到含 `run_command` 的 Node 清单。
- **日志**：宿主 exporter 的输出带 `[组件名]` 前缀；name 是 fiber 的组件名，不是项目标识。
- **lint 守门**：§5 所列 lint 补齐动态 import 与 `<任意>.ctx.get` 的匹配；`plugins/mcp/mcp-client.ts` 是共享层里唯一显式豁免的文件。
- **导出面**：§5「只导出被消费的符号」——事件契约类型与 cordis 类型作为插件作者 API 的例外保留。
