# ADR-0018：RPC 方法组是带 `inject` 的对象组件，两级注册，可选组由能力服务在场决定

- 状态：accepted
- 日期：2026-12-04
- 影响：`packages/rpc`（registry / methods / bus / model-settings / host）、`packages/server` 与 `packages/browser` 的组合根、`packages/core`（`memory` 服务化、根入口导出）

## 背景

ADR-0016 把 agent 运行时换成 cordis 之后，RPC 链路仍经 `core/compat/` 的兼容门面取服务：方法表是启动时拼好的一张全局表，每个 handler 自己拿门面再转发；bus 接线与模型配置 glue 在 server 与 browser 各有一份。「可选方法组」并不可选——能力缺席时分别回 -32603、102 或照常可用，前端也无从查询哪些方法可用。

## 决策

- 方法组与通道组件是 cordis 对象组件（`{ name, inject, apply }`），handler 闭包直连服务；`inject` 只声明对 core 服务的依赖
- 两级注册：项目级组直接挂在 `handle.ctx` 上、随项目打开 / 关闭，宿主级组直接挂在 `createAgentHost().ctx` 上、随宿主启停；dispatcher 按「项目级方法索引 + `projectId`」路由，宿主启动时断言两级没有同名方法
- RPC 层不 provide 任何服务：注册表（`methods` / `channels`）是挂载函数持有的普通对象，经组件配置下发——app 作用域 provide 的服务，项目作用域 `inject` 不到
- 可选 = `inject` 一个能力插件提供的服务（`memory` / `triggers` / `data`）：服务不在时组停在 PENDING、不注册，调用得 -32601；插件到场自动注册、卸载自动摘除。为此 `memory` 服务化（`MemoryService` 由 memory 插件 provide，`AgentsService` 不再有记忆方法）
- 交给 `ChatSessionHub` 的句柄只认 `handle.sessions`：hub 按对象身份索引 channel，而 `ctx.sessions` 每次访问都返回新的 Proxy，所以句柄由 `attachProjectRpc` 以绑定了 `handle.sessions` 的窄接口下发
- bus 接线与模型配置归一化只有一份实现（`@spherse/rpc/bus`、`@spherse/rpc/model-settings`），平台细节经配置注入；新增 `connection.capabilities` 查询两级活表

## 后果

- 正：wire 协议只多一个方法；可选组随插件装卸自动启停；两形态共用同一套组、通道与模型配置实现
- 负：能力缺席时的错误码统一为 -32601、不支持的 bus 通道统一为 -32000（不再是 -32603 / 102）；`ModelSettingsStore.applyUpdate` 变为异步且串行；browser 上所有方法调用先过 store 屏障
- 完成 ADR-0016 留下的过渡：`core/compat/`、`/host` 子路径与 `SessionManager` / `TriggerManager` 别名随之删除，消费方直接用 `OpenProjectHandle` 的服务句柄

## 原始记录

- `docs/dev/infra/2026-12-04-nc4-rpc-method-components/`（design + plan，含 review 处理记录与实施偏差记录）
- `docs/dev/investigation/2026-12-04-cordis-late-mount-optional-groups/README.md`（事后挂载与可选组的 cordis 语义实测）
