# NC4 实施计划

- design：`design.md`（同目录；两轮 sub agent review 已处理，文末有处理记录）
- 调研：`docs/dev/investigation/2026-12-04-cordis-late-mount-optional-groups/README.md`
- 分支：`refactor/nc4-rpc-components-cbfa65`，自 `origin/dev`（86de40bd）
- 约定：每个阶段结束时根 `npm run verify` 必须是绿的；测试按场景选——不变量密集的逻辑（dispatcher 的路由与错误码、store 的串行与失败恢复、可选组的生命周期）先写测试再实现，集成路径实现后补；不以放宽断言换绿。
- 待确认：O-N4-1（`connection.capabilities` 的前端消费方是否在本次做），做到阶段 5 之前问 owner。

## 阶段 0：文档

- [x] 调研篇（cordis 语义实测 N1–N10，含可复现脚本）
- [x] design（v1 → 两轮 review → 定稿）

## 阶段 1：core——memory 服务化、`sessions.delete`、根导出、cordis 语义测试

- [x] `plugins/memory/memory-service.ts`：`MemoryService`，`inject = ["agents", "project", "memoryStore"]`；每个 agent 一份惰性 store；`get` / `update` / `listEntries` / `updateEntry` / `deleteEntry` / `store(agentId)`；除 `get` / `update` 外的入口等 `ready`
- [x] `store/memory-port.ts`：`ready?: Promise<void>`（三个实现不改）
- [x] memory 插件：`inject` 加 `project` / `memoryStore`，经 `startMemoryService(ctx)` 取句柄；5 个工具与 2 个 block 改用句柄
- [x] `AgentsService`：删 5 个记忆方法、`AgentMemoryView`、`memoryStore` inject；`AgentStore`：删 `memory` getter 与对应的关闭
- [x] 关闭：经 `agents.beforeDelete` 登记一步关 store（try/catch 只记日志）；服务 disposer 关全部
- [x] `SessionsService.delete(agentId, sessionId)`：三步语义逐条保持（未知 agent no-op、不等排空、立即归档）
- [x] `host/open-project.ts`：`PROJECT_SERVICES` 加 `memory`
- [x] `compat/*`：记忆方法在这个窗口里临时转发到 `host.get("memory", false)`
- [x] 根入口：`createAgentHost`、`assertActive`、类型 `AgentHost` / `ModelsHandle` / `SessionsService` / `TriggerService` / `MemoryService`；`exports.test.ts` 同步
- [x] cordis 语义测试：`__tests__/cordis/` 下按最终形态（直接挂 `handle.ctx`，不 isolate）
- [x] 测试迁移：`agents-service` 的记忆用例 → `memory-service`；`open-project.test.ts` 的固定清单与关闭顺序；`compat/project-runtime.test.ts` 的同步 throw 断言与自定义清单下用 `.memory` 的用例；`plugins/memory` 的测试
- [x] 验证：`npm run verify` 全绿（core 155 文件 / 2048 例，其余包不变）

## 阶段 2：rpc——新机制（纯增量，不切换宿主）

- [x] 依赖与 lint：`nanoid` 进 `rpc/package.json`；`packages/rpc/src/**`（测试除外）整包禁 `node:*`；core 以外禁直接 import `cordis`；`testing.ts` 不再顶层 import vitest
- [x] `registry/`：项目级 / 宿主级注册表（`methods`、`channels`）、`defineProjectGroup`、`defineChannel`、`attachAppRpc`、`attachProjectRpc`（配置里下发绑定 `handle.sessions` 的 `chat` 窄接口；重入保护；`optional` 与 `inject` 的一致性校验）、`closeProject`、`assertDisjointMethodNames`、`TieredRpcDispatcher`、`createRpcBusSource`
- [x] `methods/`：基座组（sessions、agents、content、settings-project、debug、skills、connection、chat、settings-global、skills-marketplace；可选的 memory、triggers、data）——与旧的 `*Methods` 并存
- [x] `bus/`：`bus-agent-session-channels`、`bus-trigger-channel`（用 `on()` 返回的 disposer）
- [x] `model-settings/`：纯函数、store（`applyUpdate` 异步且串行，失败不毒化后续）、端口、`createRunConfigFanout`
- [x] `testing.ts`：`mountGroup(group, { services, config })`（`models` 用 host 自带的）
- [x] 测试：每个基座组对真实 core 的契约测试；可选组生命周期（缺席 → -32601、到场 → 注册、卸载 → 摘除）；hub 身份（`sendMessage` 与连接 `sub` 同一 channel，`closeProject` 后都 `RuntimeClosedError`）；dispatcher 的路由与错误码（含宿主级缺 `params`、`beforeCall` 抛错、跨层重名断言）；store 的并发与失败恢复；`detach` 在提供者销毁后调用
- [x] 验证：`npm run verify` 全绿（rpc 43 文件 / 486 例、contracts 88，其余包不变；server / browser 一行不改）

## 阶段 3：server 切换

- [x] `ProjectRegistry`：改存 `ProjectRecord { projectId, handle, rpc }`；构造参数含 hub、`onRunConfigChange`、项目级 groups 与 channels；runConfig 扇出换共享 fanout；移除走 `closeProject`；删两个 provider 目录方法
- [x] `index.ts` / `rpc/ws-rpc.ts` / `rpc/debug-gateway.ts`：`attachAppRpc` + `assertDisjointMethodNames`；每连接 `TieredRpcDispatcher`；`RpcConnectionHandler` 暂用适配对象满足旧签名
- [x] 宿主组与通道组件化：`rpc-skills-install`、`rpc-marketplace`、`fs-watch` 通道（随组件销毁释放该项目的 watcher）、`debug` 通道；删 `bus/bus-channels.ts`
- [x] 模型配置：`model-settings.ts` / `rpc/model-settings-port.ts` 换成共享实现 + Node 文件适配器，导出 `createNodeModelSettingsStore`，不再导出 `ModelSettingsStore`
- [x] 资源面路由：`req.projectCtx.projectManager.*` → `req.project.handle.project.*`
- [x] 测试迁移：`openTestProject` 返回 `handle` 与 `ProjectRpc`；以 `createFakeProjectCtx` / `createRpcHarness` / 门面 / `/host` 为锚的约 33 个文件
- [x] desktop：`migrate-legacy-settings.ts`、`seedModelSettings`、`electron/main.ts:16` 的调用点加 `await`；迁移失败时不删旧的 settings；`migrate-legacy-settings.test.ts`
- [x] 验证：`npm run verify` 全绿（server 47 文件 / 400 例、desktop 296）；`server-assembly` 逐字不改即过，`write-facade-contract` 只改了 4 行装配、用例体不动（见记录 16）

## 阶段 4：browser 切换

- [x] `rpc-app.ts`：hub 先于 registry 创建；`attachAppRpc` + 跨层断言；每 port `TieredRpcDispatcher`，`beforeCall` 取代 `wrapWithStoreBarrier`
- [x] `registry.ts`：改存 `ProjectRecord`；session store 的预热监听改挂 `handle.ctx.on`；删记忆预热；runConfig 扇出换共享 fanout；移除走 `closeProject`
- [x] 宿主组：`rpc-attachments`、`rpc-browser-projects`；删 `worker/bus.ts` 与 `worker/model-settings.ts` 里的重复实现
- [x] 测试：`worker-rpc.browser.test.ts` 适配；「新建 agent 后立刻调记忆方法不抛 not ready」
- [x] 验证：`npm run verify` 全绿（browser 3 文件 / 53 例）；browser e2e 2 例通过；desktop e2e 113 例通过

## 阶段 5：收敛与删除

- [x] `TieredRpcDispatcher` 取代 `RpcDispatcher` 并改回原名；`RpcConnectionHandler` 的入参收敛为新形状；server / browser / desktop 的 import 改到根入口
- [x] 删除：`core/compat/`、`/host` 子路径与 `HostServiceKey`、`rpc/host-bridge.ts`、旧端口类型（`RpcContext` / `RpcProjectContext` / `RpcRegistry` / `RpcModelSettings`）、`SessionManager` / `TriggerManager` 别名与只为门面存在的类型、`buildBaseMethodRegistry` 与 `*Methods`、两形态旧的 skills 文件、`eslint.config.js` 的 compat 块、`@spherse/server` 的 `ProjectContextCompat` 导出
- [x] `connection.capabilities`：contracts 的 schema、组实现、`method-schema-map` 的宿主专属清单与新样本；`GLOBAL_BUS_PROJECT_ID` 进 contracts，app 的 `bus-store.ts` 改用常量
- [x] lint 与依赖声明收尾；core 与 rpc 的导出面快照更新
- [x] 验证：`npm run verify` 全绿（core 154 文件 / 2027 例、contracts 92、rpc 420、server 407、browser 56；其余包不变）

## 阶段 6：收尾

- [x] 文档同步（design §11）
- [x] code review（sub agent）与反馈处理（见下「Code review 处理记录」）
- [x] 全量 e2e：`npm run verify:e2e` 通过（desktop 113 例，1 例打包冒烟跳过）；browser e2e 2 例通过
- [x] PR（随推送创建，base = dev）

## Code review 处理记录（2026-12-05）

提交 28e480ba 之后派两位只读 sub agent 审查（core 与 rpc 机制 / 宿主切换与删除），对照 design 与代码现状，并做了变异实验。反馈处理如下，修复落在提交 c28502d4。

| 级别 | 发现 | 来源 | 处理 |
|---|---|---|---|
| important | 两宿主启动时的 runConfig 扇出（`fanout.onRunConfigChange(stored)`）没有任何测试，删掉那一行全绿 | 本次引入 | 已补两形态的用例（server 经带 `modelSettingsPath` 的 `createMultiProjectServer`、browser 在重载用例里断言 runConfig），变异验证通过 |
| medium | `MemoryService` 在删 agent 的窗口内、或服务卸载后仍会新建 store：泄漏 sqlite 句柄，在目录删除之后的调用还会复活已删 agent 的目录 | 本次引入 | 已修：删除一旦开始或服务已卸载，所有入口抛 `NotFoundError`；3 条新用例，变异验证通过（记录 36） |
| medium | browser `doOpen` 在 `records.set` 之后的失败不回滚，预热失败的项目仍出现在 `connection.projects` | dev 既有，与记录 21 的声明不符 | 已修：全部成功后才进 records，中途失败销毁 fiber（记录 37） |
| medium | 记录 21 / 22 列出的三项 browser 行为变化没有测试 | 本次引入 | 已补（`project-registry.browser.test.ts`、`project-registry.node.test.ts`） |
| minor | `optional` / `inject` 一致性只在定义时校验，手写组件可绕过 | 本次引入 | 已修：挂载时对每个组件重跑 |
| minor | dispatcher「`beforeCall` 先于查表」没有测试（把查找提前 42 例全绿） | 本次引入 | 已补 |
| minor | `@spherse/rpc` 没有导出面快照 | dev 既有缺失，本次放大 | 已补：9 个子路径、运行时 42 个与类型 34 个导出 |
| minor | 零消费者的导出：rpc 三个子路径的一批符号、core memory 插件的再导出、`@spherse/server` 的 `ProjectRecord` 类型 | 本次引入 | 已移除；`AppGroupConfig` / `ChannelConfig` / `RpcChannel` / `RpcGroup` 因宿主导出的类型标注需要到达而保留 |
| minor | lint 对 rpc 的动态 `import()` 不生效；两处消息引用的决策编号不对 | 本次引入 | 已修 |
| minor | 「先解析项目再跑 handler」使 handler 内校验遇到未知项目时从 -32602 变为 100 | 本次引入 | 记入 design §6.11 |
| minor | 模型配置文件不存在时也告警；`ws-rpc.test.ts` 6 处类型错误 | 本次引入 | 已修 |
| minor | `SessionsService.delete` 不校验 `sessionId` 归属；-32603 原样回传内部错误消息 | dev 既有 | 转入 backlog |
| 未修 | 可选组再次激活时 `apply` 抛错进 FAILED 终态、宿主无感知；browser `storesReady()` 无超时、MessagePort 关闭不触发 `onClose`；browser 注册表条目 id 重复时第二个项目不真正打开、`remove()` 落盘失败时 fiber 不销毁 | dev 既有 | 转入 backlog |
| 未修 | 被跟踪的失败截图 `__screenshots__/…method-map-guard…png`（dev 既有，对应测试已不存在） | dev 既有 | 从索引移除 |

## 实施过程的关键偏差记录（供 review 参考）

1. **门面转发用 strict 的 `host.get("memory")`**（阶段 1）：design §4.7 原写 `host.get("memory", false)`；实现与门面取 `triggers` 的写法一致，memory 插件缺席时 5 个方法返回被拒绝的 Promise（`Error("memory capability is not registered")`），不是同步 throw——为了照顾 browser 预热里 `getAgentMemory(...).catch(...)` 的写法。窗口期的三个方法（`listAgentMemoryEntries` / `updateAgentMemoryEntry` / `deleteAgentMemoryEntry`）由同步变为返回 Promise。
2. **`MemoryService.store()` 对未知 agent 抛 `NotFoundError`**（阶段 1）：由插件映射成「store unavailable」。原来的 `memoryStoreOf` 吞掉所有错误；现在工厂失败或 `ready` 拒绝会让工具调用 reject、block 降级并告警——错误路径更诚实，属行为变化。
3. **记忆 store 的关闭是同步的，不等未完成的 `ready`**（阶段 1）：`LazyMemoryStore` 若在 IDB 打开完成前被关仍会漏关，是原有行为；阶段 4 处理 browser 时一并看。
4. **`get` / `update` 不显式等 `ready`**（阶段 1）：依赖端口的异步 `getCore` / `saveCore`。
5. **`exports.test.ts` 改为用 AST 快照类型导出**（阶段 1），并与运行时导出名交叉核对。
6. **`SessionsService.delete` 的排空失败日志前缀**由 `[project]` 变为 `[SessionsService]`（阶段 1）。
7. **lint 的存量漏洞**（阶段 2 准备）：`rpc/src/methods/**` 的 `node:*` 禁令此前被文件靠后的「禁 `@spherse/core/node`」块整体覆盖（flat config 里后出现的同名规则整体替换先出现的），从未生效。现在 rpc 的块放在最后并给出完整清单（`node:*`、`@spherse/core/node`、`cordis`）；browser / app / web 的块加了 `cordis`；server、desktop、contracts 等由一个通用块禁 `cordis`。
8. **`testing.ts` 去掉顶层 vitest import 的方式**（阶段 2）：模块顶层 `await import("vitest").catch(() => undefined)`，`dist/testing.js` 因此成为带 top-level await 的模块。只有测试消费它；mock 工厂在 vitest 不可用时抛明确的错误。
9. **注册 API 的最终形状**（阶段 2，design §4.2 的写法以此为准）：组上的索引叫 `methodSchemas`；另有 `defineChannels`（一个组件管多个通道，`agent` 与 `session` 合在一个组件里）；`defineAppGroup<Extra>` 的额外配置靠显式类型参数；可选组没有任何能力服务 inject 也抛错；`closeProject(handle, chatHub, logger?)`；`attachAppRpc` 对所有宿主级组断言 ACTIVE；`RpcBusSource` 的类型在阶段 5 之前保持含 `{ ok: false }` 的联合。
10. **`GLOBAL_BUS_PROJECT_ID` 提前在阶段 2 进了 contracts**。
11. **模型配置**（阶段 2）：`createModelSettingsStore(options?)`（全部可选）；端口的 `sanitize` / `apply` 是精确类型；`createRunConfigFanout({ listProjects, logger? })`。宿主启动时必须先调一次 `fanout.onRunConfigChange(stored.text)`，否则 `defaults()` 为空；空默认模型不记入 `defaults()`（已有项目保留旧默认模型，新项目没有——与现状一致）；`applyModelSettings` 仍由宿主启动时自己调。
12. **两份旧实现之间 design 没提到的差异**（阶段 2 发现）：损坏文件的容错不对等——server 把读文件、解析、归一化一起包在 try/catch 里回退默认，browser 只容忍缺失与解析失败。新 store 不吞错，阶段 3 的 Node 适配器要自己保留回退。
13. **组的实现**（阶段 2）：共享辅助挪到 `methods/shared/{errors,file-content}.ts`，旧的 `agents.ts` / `content.ts` / `triggers.ts` 改为从那里 import（旧测试照常过）；`chat-group.ts` 复制了旧 `chat.ts` 未导出的 `requireAttachment` 与 `sessionRef`；`rpc-connection` 的配置加了 `listProjects()`；`listMarketplace` 的类型定为 `MarketplaceManifestResponse`（browser 的来源在阶段 4 需要收窄）。
14. **搬组时发现并照旧保留的现状行为**（阶段 2）：`mapMemoryError` 实际冗余（`toAppError` 本来就映射 `ValidationError`）；`triggers.update` 必须剥掉 `projectId`（`TriggerStore.update` 会把 patch 原样持久化）；server 旧的欢迎页测试是 mock 撑着的（真实 `ProjectConfigStore` 只接受 html / 图片扩展名），新的契约测试用 `pages/welcome.html`；`agents.getTheme` 对未知 agent 返回空串、`agents.delete` 与 `triggers.delete` 对未知 id 返回 `{ ok: true }`、`skills.create` 返回 `files: []`。
15. **测试目录**（阶段 2）：注册机制的测试平铺在 `__tests__/registry-*.test.ts`，组的契约测试在 `__tests__/groups/{project,app}/`，模型配置的在 `__tests__/model-settings/`；`legacy-parity.test.ts` 依赖旧 `*Methods` 与 `createRpcHarness`，阶段 5 删旧表时一并删除。
16. **`write-facade-contract.test.ts` 不是「不改即过」**（阶段 3）：它的 `beforeAll` 手工用了 `project.runtime.projectManager` 与 `req.projectCtx = { projectManager }`，正是本阶段删除的锚点。只改了这 4 行装配，4 个 `it` 体逐字未动。`server-assembly.test.ts` 逐字不改即过。
17. **阶段 3 多删了三个已无生产消费者的文件**：`server/src/rpc/methods/{skills,marketplace}.ts`、`server/src/rpc/model-settings-port.ts`。server 少了 6 例旧断言：`applyModelSettings` 的 3 例与 rpc 的测试同名同内容；`bus-channels` 里三路映射的用例，实现与等价测试从阶段 2 起在 rpc 包。
18. **项目级组没有额外配置通道**（阶段 3）：`attachProjectRpc` 只给项目级组传 `{ rpc, chat }`，所以 server 的 `rpc-skills-install` 直接 import `marketplaceService` 单例；`fsWatchChannel` 是展开 `defineChannel` 再包一层释放 effect 组合出来的（`mountGroup` 不返回 `channels`、`registerChannel` 未导出）。阶段 5 视情况补齐。
19. **阶段 3 的两处小变化**：`fs-watch` 获取失败不再打 debug 日志，只抛 100；新项目的 runConfig 省略空默认模型（fanout 的语义），现状是传 `defaultModel: ""`。
20. **阶段 3 的导出面**：`@spherse/server` 导出 `createNodeModelSettingsStore`，不再导出 `ModelSettingsStore` 与 `ProjectContextCompat`（`ProjectRecord` 类型留在包内，review 后不再从入口导出）；`ProjectRegistry` 新增 `records()` 供 fanout 的 `listProjects`。
21. **browser 的 `listInfo()` 只列已打开的 record**（阶段 4，与 server 一致）：预热失败的项目以前会出现在 `connection.projects` 但不可用，现在不出现。
22. **阶段 4 顺手修掉的 browser 存量缺陷**：旧预热自己拼 `.spherse/agents/${slug}` 建的 session store 没带 `onSessionChange` 回调，又被工厂复用，导致 browser 从不发 `session_updated` 总线事件；现在预热经 `AgentStore.sessions` 触发工厂。另外 `doOpen` 在 `attachProjectRpc` 或重生成 id 失败时会销毁项目 fiber；持久化条目改按 `dirName` 匹配，id 冲突重生成后 registry 文件里的 id 会同步（原来留的是旧 id，service worker 的预览会 404）。
23. **懒 store 的漏关已修**（阶段 4，对应记录 3）：`LazySessionStore` / `LazyMemoryStore` 在 IDB 打开完成前被 `close()` 会漏关连接。同时删了按 agent 目录去重的两个 store map（`AgentStore` 与 `MemoryService` 各自已缓存）与预热后的 `listProjectSessions(1)`。
24. **阶段 4 的结构**：`BrowserProjectRegistry` 改为 `new` + `await load()`（原来是 `static open()`），hub 与 fanout 经构造参数传入；fanout 在两种形态都由组合根创建；`BrowserRpcApp` 公开只读的 `appRpc` / `projectMethods` 供测试；`skills.listMarketplace` 的来源搬到 `worker/marketplace.ts`；browser 的 vitest 加了 node project（`*.node.test.ts`），`testTimeout` 挪进各 project（顶层值不会被 project 继承，原来的 30s 实际已退回 15s）。
25. **阶段 4 的行为变化**（design §6 已列，均有用例）：不支持的总线通道回 -32000（`__global__:debug` 也是）；移除项目后旧连接上的 `chat.send` 回 102「is closed」（原来 100「No active session」）。
26. **阶段 3+4 的检查点**：全仓 `npm run verify` 绿；browser e2e 2 例通过；desktop e2e 113 例通过（1 例打包冒烟跳过）。
27. **项目级组有了配置通道**（阶段 5a，结掉记录 18）：`attachProjectRpc<Extra>(handle, { chatHub, groups, channels?, config? })`，下发给组与通道的是 `{ ...config, rpc, chat }`；server 的 `rpc-skills-install` 与 `fs-watch` 通道改经配置注入；`mountGroup` 返回 `channels`。`registerChannel` 没有导出——新的写法不需要它。
28. **`fs-watch` 的释放机制变了**（阶段 5a）：每次订阅把「获取 watcher → 释放」登记为组件 ctx 的 effect，退订或项目关闭都会释放，不在项目 fiber 上累积；`releaseProjectWatch` 因此没有消费者，连同它的用例一起删除。
29. **`connection.capabilities` 的落点**（阶段 5a）：结果 schema 按另外三个 connection 方法的做法命名在 `contracts/src/connection.ts`；`app` 是注册顺序、没有排序；`method-schema-map.test.ts` 改为按真实基座组算基座，断言 74 / 5 / 4 的精确划分。前端消费方按 owner 决定另开 backlog。
30. **browser 的 `BrowserProjectRegistry` 没有加 `config` 转发**（阶段 5a）：browser 目前没有需要配置的项目级组，没有加未测试的通路；server 的 `ProjectRegistry` 是泛型转发的。
31. **rpc 的目录与导出面**（阶段 5b）：按 design §4.10 分为 `client/`、`host/`、`registry/`、`methods/`、`bus/`、`model-settings/`、`chat/`。`TieredRpcDispatcher` 取代旧实现并改回 `RpcDispatcher`；`RpcConnectionHandler` 的入参收敛为 `{ hub, resolveProject, bus, logger }`；`RpcBusSource.attach` 成功只返回 `{ detach }`，失败一律抛 `RpcAppError`。根入口不再转出 `RpcBusEvent` / `RpcBusSource`（design §4.9）；`toAppError` 定义在 `host/errors.ts` 但不从 `./host` 导出（rpc 之外无消费者）。`./testing` 只剩 `mountGroup`，不再依赖 vitest。
32. **rpc 的测试从 494 降到 420**（阶段 5b）：删 107 例旧路径测试（`rpc-ws`、`rpc-bus`、`rpc-chat`、`legacy-parity`、`rpc-triggers`、`rpc-agents`、`host-bridge` 与两条依赖旧表的用例），新增 33 例（连接层的帧与 chat 订阅 24、`toAppError` 全矩阵 9）。逐文件的现存覆盖对照见提交说明。`rpc-settings` 的「图片目录违反契约时回 -32603」没有迁——`mountGroup` 不允许用桩替换 `models`，同样的路径由 `skills-marketplace-group` 的用例覆盖。
33. **server / browser 的适配层删除**（阶段 5b）：`toLegacyConnectionContext`、`legacyContextFieldsUnusedByTheConnection`、`toLegacyDispatcher` 与 `as unknown as RpcDispatcher` 全部消失；两宿主直接把 `registry.get` 交给连接处理器。app 的 `LogPanel.tsx` 里第二个 `"__global__"` 字面量也换成了常量。
34. **rpc 的 chat 测试有 31 条既有类型错误**（阶段 5b 发现，未改）：`chat-replay`、`chat-run-snapshot`、`chat-session-hub` 三个测试文件里的 `FakeEvent` 用法；rpc 的测试不在 typecheck 范围内。记入 backlog。
35. **core 的删除**（阶段 5c）：删除 `core/src/compat/`（两个文件与 20 例测试）、`host/index.ts` 与 `package.json` 的 `./host` 导出、`SessionManager` / `TriggerManager` 别名、`createProjectRuntime`、`ProjectManager` / `ProjectRuntime` / `AgentChange*` / `SessionChangeListener` 类型；`exports.test.ts` 少了 `/host` 入口那一例（10 → 9）；`eslint.config.js` 去掉 compat 的专属块与 ignore 项。
36. **`MemoryService` 拒绝在删除窗口内与卸载后新建 store**（code review 修复）：`retiring` 集合在 `discard` 开头登记、`disposed` 标志在 `closeAll` 开头置位，守卫放在 `requireAgent` 里所以 `update` 在改 frontmatter 之前就会被拒。两处留白：`agents.delete()` 发起到记忆 drain 之间的窗口不拒绝（那时建的 store 会被随后的 `discard` 关掉）；`retiring` 不随删除完成而移除——若删除在 drain 之后失败，agent 仍留在注册表而记忆持续拒绝（`AgentsService` 没有失败钩子）。
37. **browser 的 `doOpen` 改为全部成功后才进 records**（code review 修复，修正记录 21 的措辞）：attach → id 冲突重生 → 预热 → `storesReady()` → 注册表回写，任一步失败销毁项目 fiber。残留：回写失败时内存条目已换新而磁盘未变，与 `create()` / `remove()` 的「先改内存再落盘」一致。记录 21、22 的三项行为变化此后都有用例。
38. **review 后的收口**：挂载时重跑 `optional` / `inject` 一致性校验；rpc 的导出面快照（`__tests__/exports.test.ts`）；移除零消费者导出（宿主类型标注需要到达的四个类型名保留）；lint 对 rpc 的动态 `import()` 生效；`createNodeModelSettingsStore` 对 `ENOENT` 静默。最终测试数：core 154 文件 / 2030 例、contracts 7 / 92、rpc 39 / 446、server 47 / 409、browser 5 / 62、desktop 22 / 296、app 175 / 1439。
