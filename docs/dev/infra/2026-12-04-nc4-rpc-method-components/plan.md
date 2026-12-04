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

- [ ] `ProjectRegistry`：改存 `ProjectRecord { projectId, handle, rpc }`；构造参数含 hub、`onRunConfigChange`、项目级 groups 与 channels；runConfig 扇出换共享 fanout；移除走 `closeProject`；删两个 provider 目录方法
- [ ] `index.ts` / `rpc/ws-rpc.ts` / `rpc/debug-gateway.ts`：`attachAppRpc` + `assertDisjointMethodNames`；每连接 `TieredRpcDispatcher`；`RpcConnectionHandler` 暂用适配对象满足旧签名
- [ ] 宿主组与通道组件化：`rpc-skills-install`、`rpc-marketplace`、`fs-watch` 通道（随组件销毁释放该项目的 watcher）、`debug` 通道；删 `bus/bus-channels.ts`
- [ ] 模型配置：`model-settings.ts` / `rpc/model-settings-port.ts` 换成共享实现 + Node 文件适配器，导出 `createNodeModelSettingsStore`，不再导出 `ModelSettingsStore`
- [ ] 资源面路由：`req.projectCtx.projectManager.*` → `req.project.handle.project.*`
- [ ] 测试迁移：`openTestProject` 返回 `handle` 与 `ProjectRpc`；以 `createFakeProjectCtx` / `createRpcHarness` / 门面 / `/host` 为锚的约 33 个文件
- [ ] desktop：`migrate-legacy-settings.ts`、`seedModelSettings`、`electron/main.ts:16` 的调用点加 `await`；迁移失败时不删旧的 settings；`migrate-legacy-settings.test.ts`
- [ ] 验证：`npm run verify`；`write-facade-contract` 与 `server-assembly` 不改即过

## 阶段 4：browser 切换

- [ ] `rpc-app.ts`：hub 先于 registry 创建；`attachAppRpc` + 跨层断言；每 port `TieredRpcDispatcher`，`beforeCall` 取代 `wrapWithStoreBarrier`
- [ ] `registry.ts`：改存 `ProjectRecord`；session store 的预热监听改挂 `handle.ctx.on`；删记忆预热；runConfig 扇出换共享 fanout；移除走 `closeProject`
- [ ] 宿主组：`rpc-attachments`、`rpc-browser-projects`；删 `worker/bus.ts` 与 `worker/model-settings.ts` 里的重复实现
- [ ] 测试：`worker-rpc.browser.test.ts` 适配；「新建 agent 后立刻调记忆方法不抛 not ready」
- [ ] 验证：`npm run verify`；`npm run verify:web-e2e`

## 阶段 5：收敛与删除

- [ ] `TieredRpcDispatcher` 取代 `RpcDispatcher` 并改回原名；`RpcConnectionHandler` 的入参收敛为新形状；server / browser / desktop 的 import 改到根入口
- [ ] 删除：`core/compat/`、`/host` 子路径与 `HostServiceKey`、`rpc/host-bridge.ts`、旧端口类型（`RpcContext` / `RpcProjectContext` / `RpcRegistry` / `RpcModelSettings`）、`SessionManager` / `TriggerManager` 别名与只为门面存在的类型、`buildBaseMethodRegistry` 与 `*Methods`、两形态旧的 skills 文件、`eslint.config.js` 的 compat 块、`@spherse/server` 的 `ProjectContextCompat` 导出
- [ ] `connection.capabilities`：contracts 的 schema、组实现、`method-schema-map` 的宿主专属清单与新样本；`GLOBAL_BUS_PROJECT_ID` 进 contracts，app 的 `bus-store.ts` 改用常量
- [ ] lint 与依赖声明收尾；core 与 rpc 的导出面快照更新
- [ ] 验证：`npm run verify`

## 阶段 6：收尾

- [ ] 文档同步（design §11）
- [ ] code review（sub agent）与反馈处理
- [ ] 全量 e2e：`npm run verify:e2e`
- [ ] PR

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
