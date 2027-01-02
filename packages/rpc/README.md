# @spherse/rpc

RPC 协议运行时：JSON-RPC 2.0 + 事件通道的 client / 连接处理 / 两级派发、方法组基座、bus 通道组件、模型配置与 chat hub。envelope 契约在 `@spherse/contracts`（rpc.ts）。本文是 rpc 的开发守则；跨包机制见 `docs/official/architecture/server.md`，决策见 [ADR-0018](../../docs/dev/decisions/0018-rpc-method-group-components.md)。

## 入口分层

整包 browser-safe（server、browser 的 DedicatedWorker 与 renderer 共用；lint 对 `src/**`（测试除外）禁 `node:*`、`@spherse/{core,storage}/node` 与直接 import `cordis`，动态 `import()` 同样禁止）。

| 入口 | 内容 | 可用环境 |
|---|---|---|
| `.` | `RpcClient` / `RpcCallError` / `RpcTransport` / `RpcCloseInfo` / `RpcCloseReason` + `TypedRpcClient` / `createTypedRpcClient` + `classifyChatErrorMessage` | renderer（无 WS 依赖，transport 可插 postMessage） |
| `./host` | `RpcDispatcher` / `RpcConnectionHandler` / `RpcAppError`、`SERVER_VERSION` / `API_VERSION` 与配套类型（`RpcDispatcherOptions` / `RpcLogger` / `RpcProjectInfo` / `RpcSocket` / `RpcConnectionState` / `RpcHandlerEntry` / `ProjectMethodIndex`） | 宿主装配侧（server、DedicatedWorker） |
| `./registry` | `attachAppRpc` / `attachProjectRpc` / `closeProject`、`defineProjectGroup` / `defineAppGroup` / `defineChannel`、`projectMethodIndex` / `assertDisjointMethodNames`、`createRpcBusSource`；类型 `RpcRegistry` / `RpcGroup` / `RpcChannel` / `AnyRpcGroup` / `AnyRpcChannel`、配置类型（`ProjectGroupConfig` / `AppGroupConfig` / `ChannelConfig` / `ChatStarter` / `ProjectChatHub`）、`RpcBusSource` / `RpcBusEvent`（另再导出 `./host` 的 `ProjectMethodIndex` / `RpcHandlerEntry`） | 宿主装配侧 |
| `./methods` | 18 个基座方法组（12 个项目级 + 6 个宿主级）与对应配置类型 | 宿主（经 `./registry` 挂载） |
| `./marketplace` | browser-safe 市场 HTTP 客户端：`createSkillMarketplaceClient` / `createProjectMarketplaceClient` / `createPromptMarketplaceClient`、`promptFallbackChain`、OSS 默认 URL 常量与配套类型（30s 缓存、in-flight 去重、同源校验、流式字节限额、默认不发自定义头免 CORS 预检） | 宿主组合根（server、DedicatedWorker） |
| `./bus` | 共享通道组件：`busAgentSessionChannels`（`agent` / `session`）、`busTriggerChannel`（`trigger`，可选）、`busFsWatchChannel`（`fs-watch`）、`busSyncChannel`（`sync`，按需挂载） | 宿主（经 `./registry` 挂载） |
| `./model-settings` | `normalizeSettings` / `applyModelSettings`、`createModelSettingsStore`、`createModelSettingsPort`、`createRunConfigFanout`；类型 `ModelSettingsStore` / `RunConfigFanout` / `RunConfigChange` | 宿主组合根 |
| `./chat` | 只导出 `ChatSessionHub`（channel / replay / snapshot 为包内实现） | 宿主组合根 |
| `./testing` | `mountGroup` | 测试环境 |

`RpcTransport` 契约与可选扩展：`send(frame)` 可返回 `boolean | void`（返回 `false` 或同步抛错时 `RpcClient` 清理已登记 pending 并立即 reject `"rpc transport not ready"`）；`probe?()`（`RpcClient.probe()` 原样转发，WS 实现在 `open` 态发 ping 探活、`failed` 态触发重连，browser 实现在 `open` 态发 worker ping 且任意合法入站 RPC 帧视为存活、未启动/超时则重建）；`reconnect?()`（`RpcClient.reconnect()` 先拒绝旧在途请求再转发，缺省回落 `connect()`；WS 与 browser 替换活跃连接时均先通知 `onClosed({ reason: "closed" })`）；`getCloseInfo?()`（同步查询当前关闭或终态 `RpcCloseInfo`）；`onClosed` 回调接收可选 `RpcCloseInfo`（`{ reason: "closed" | "failed" | "fatal", closeCode? }`），`onReopen` 在排队 `connect()` waiter 之前同步触发以确保重订阅先于排队调用发出。

连接的收口信号有两个：传输层关闭（WS 的 socket close / error → `onClose()`），或客户端帧 `{ type: "close" }`（`RpcConnectionHandler` 收到即 `onClose()` 并进入终态——之后忽略该连接的帧，不回包）。没有关闭事件的传输（如 `MessagePort`）由客户端在断开前发这一帧。

## 方法组：带 `inject` 的对象组件

- 方法组与通道都是 cordis 对象组件（`{ name, inject, apply }`），**RPC 层不 provide 任何服务**：注册表（`methods` / `channels` 两张表）是挂载函数持有的普通对象，经组件配置 `rpc` 下发；`inject` 只声明对 core 服务的依赖
- 写法：`defineProjectGroup({ name, inject, optional?, methods: { "<方法名>": (ctx, config) => (params, conn) => result } })`（对象键为 `@spherse/contracts` 的 `RpcMethodName`，定义时直接绑定 `rpcMethodSchemas[name].params` 原引用，编译期自动推导 `params` 并约束返回值匹配 `rpcMethodSchemas[name].result`，运行时校验方法名归属与 binder 为函数）；通道用 `defineChannel`（`attach(ctx, config, emit)` 返回 `detach`）；多通道的 `defineChannels` 是包内实现（`src/bus/` 用），不对外导出。依赖在 binder 里经 `inject` 或配置取得并闭包
- 登记（`registerMethod` / `registerChannel`）是登记方 fiber 的 effect：组卸载即摘除；方法 / 通道重名在登记时抛错

### 两级与放置判据

| 层级 | 挂载点 | 时机 | 放什么 |
|---|---|---|---|
| 项目级（`defineProjectGroup`） | `handle.ctx`（`attachProjectRpc`，一个 handle 只能调一次） | 打开项目时 | 方法带 `projectId` 且依赖项目级服务（`sessions` / `agents` / `project` / 能力服务） |
| 宿主级（`defineAppGroup`） | `createAgentHost().ctx`（`attachAppRpc`） | 宿主启动时 | 不依赖项目的方法（`connection.*` / `chat.*` / 模型配置 / 市场）；带 `projectId` 参数但不解析项目的方法（`connection.projectInfo`、`skills.listMarketplace`、`browser.removeProject`、`browser.deleteProject`）也放这里 |
| 可选组（`optional: true`） | 上面两级之一 | 随能力服务在场 | 只 inject 能力服务（`memory` / `triggers` / `data` / `mcp`）的组或通道：服务不在时停在 PENDING、不注册（调用得 -32601），插件到场自动注册、卸载自动摘除 |

- 进基座（`src/methods/`）：两形态共用、只依赖 core 服务与 browser-safe API 的方法（含共享 `skills-marketplace-install-group` 与 `marketplace-group`，项目安装动作经回调配置注入）；平台专属机制（Node 本地 zip 路径、Blob 附件、browser 项目注册表）放宿主包（`packages/server/src/rpc/`、`packages/browser/src/worker/methods/`），依赖经配置注入
- 宿主启动时调一次 `assertDisjointMethodNames(appMethods, projectMethodIndex(projectGroups))`：两级同名时项目级优先、宿主级被静默遮蔽，必须在启动时暴露
- 挂载校验：`attachAppRpc` 对全部宿主级组断言 ACTIVE；`attachProjectRpc` 只放行可选组的 PENDING，必需组未激活即抛错（调用方负责销毁项目 fiber）
  - 两个挂载函数对传入的每个组件（组与通道）重跑下一条的 `optional` / `inject` 一致性校验，不经 `define*` 手写的对象组件同样绕不过
- 定义校验：`optional` 与 `inject` 必须一致——标了可选的组只能 inject 能力服务且至少一个，必需组不得 inject 能力服务，否则 `define*` 当时抛错
- 交给 `ChatSessionHub` 的句柄只认 `handle.sessions`：`attachProjectRpc` 把 `{ startDetachedRun(agentId, sessionId, content) }` 作为 `chat` 配置下发，组不接触 runtime 参数；`closeProject(handle, hub)` 先让 hub 收口该句柄，再 dispose 项目 fiber

### 派发与 bus

- `RpcDispatcher`（`./host`）的输入是 `{ appMethods, projectMethods, resolveProject, beforeCall?, logger }`：`beforeCall(frame)`（收到当前 call 帧，宿主可据此决定等什么）→ 方法名在项目级索引里则校验参数（-32602）→ 解析项目（未命中 100）→ 项目的方法表；否则查宿主级表（未命中 -32601）→ 校验参数 → `handler`。参数校验统一为 `raw === undefined ? {} : raw` 后执行纯 `Value.Check`：零克隆透传（保留 browser 端 `Blob`/`File` 引用）、不做隐式 `Convert`/`Clean`（严格拒收错类型与 `additionalProperties: false` 多余字段）、不依赖 TypeBox `default` 注解也不原地修改入参；`beforeCall` 抛错即以该错误回包（普通 Error → -32603），不再查表
- `RpcBusSource`（`createRpcBusSource`）：`projectId === GLOBAL_BUS_PROJECT_ID`（`@spherse/contracts`）查宿主级通道表，否则经 `resolveProject` 查项目的表；未知项目抛 100，不支持的通道抛 -32000
- 通道提供者契约：`attach(emit)` 成功只返回 `{ detach }`，失败抛错（带错误码的失败抛 `RpcAppError`，连接层经 `toAppError` 映射）；`detach` 必须幂等，且在提供者销毁之后调用也安全（连接的退订可能晚于项目的销毁）
- 共享通道组件（`src/bus/`）只做「core 事件 → 通道」的映射：`agent` / `session` / `fs-watch` 在组件 ctx 上 `ctx.on` 订阅，`trigger` 调 `triggers.on` 并用其返回的 disposer 释放；宿主专属通道（server 的 `debug`）留在宿主包

## 模型配置（`src/model-settings/`）

- store 同步创建（`createModelSettingsStore({ initial?, save? })`），`applyUpdate` 与 `applyTransform` 异步且串行：先 `await save(next)` 成功才更新内存，写失败保留旧值并只拒绝该次调用；`save` 省略即纯内存 store；归一化与写入均剥离内置云供应商 `spherse` 的 key 并拒绝 `customProviders` 使用保留 ID `"spherse"`
- 端口 `createModelSettingsPort({ store, models, onRunConfigChange, onCloudAuthChange?, logger? })`：`sanitize()`（合并 `models.getRuntimeConfiguredProviders()` 运行时配置态）/ `apply(request)`（落盘 → `models.configure` → `onRunConfigChange` → 返回 sanitized 视图）/ `syncCloudAuth(authenticated)`（经 `applyTransform` 在登录且默认模型为空时自动设为 `spherse/deepseek-flash`，登出时清空 `spherse/*`），经配置交给 `rpc-settings-global`
- `createRunConfigFanout({ listProjects, logger? })`：宿主启动时先调一次 `onRunConfigChange(已存设置)`，之后新开项目的 `runConfig` 取 `defaults()`；`defaultModel` 为空时向活跃项目下发 `undefined` 清空默认模型
- 平台适配（文件 / OPFS 读写与损坏文件的回退）由宿主提供：server 的 Node 文件适配器在 `@spherse/server`

## 契约测试

- 每个基座组都有对真实 core 的契约测试（`src/__tests__/groups/{project,app}/`：项目级组走 `createProject` + `attachProjectRpc`，宿主级组走 `createAgentHost` + `attachAppRpc`，都经真实 dispatcher 调用，不 mock 被测的服务）；注册机制、可选组生命周期与 hub 身份契约在 `src/__tests__/registry-*.test.ts`
- handler 级用例用 `mountGroup(group, { services, config })`（`./testing`）：在真实 `createAgentHost().ctx` 上 provide 桩服务、只挂一个组或通道，返回它的方法表 / 通道表；`models` 用 host 自带的真服务，不能用桩替换
- `method-schema-map.test.ts` 按真实基座组算基座，钉住契约图 97（基座）/ 2（server 专属）/ 6（browser 专属）共 105 个方法的划分与 `params` 引用同一；新增方法必须同步 `@spherse/contracts` 的 `rpcMethodSchemas` 与结果样本
- 双实现面（如 store、transport）共用同一组语义测试；transport 两实现（WS / postMessage）行为分叉是仓库红线测试项
- 导出面由 `src/__tests__/exports.test.ts` 钉住：核对 `package.json` `exports` 的全部子路径（9 个），逐入口快照运行时导出、入口文件声明的导出名与类型导出；增删导出或子路径必须同步该测试与 `package.json`，新增导出先查消费面
- 测试目录经 `tsconfig.test.json` 纳入 `npm run typecheck`（不进入生产 `tsc` 构建产物 `dist/`）
