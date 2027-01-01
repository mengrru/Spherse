# 能力插件与事件契约

> 覆盖：能力插件（cordis Component）的扩展面——事件清单、合并规则、错误策略、审批、MCP 与 trigger 语义、外部插件契约、装卸生效时机。
> 作用域树、服务与装配见 [core.md](core.md)；新增能力的步骤与作者规则见 `packages/core/README.md`，本文不重复。
> 事件契约的设计决策见 [ADR-0016](../../dev/decisions/0016-cordis-fiber-event-extension.md)。

## 契约

- 扩展面是一份事件清单：每种贡献一个事件，载荷是 `scope` 加单一类型的数组；插件只订阅自己要贡献的事件，向数组 push
- 插件只依赖 cordis 的概念（ctx、服务、事件），不依赖任何自研 kernel API；监听是 fiber 的 effect，装卸自动生效
- 贡献与顺序无关：需要确定先后就声明不同的 `priority`；同名工具冲突在装配时报 `ConflictError`
- 事件只由发起它的 service 派发（会话级以 `sessions`、项目级以 `project` 做 thisArg），业务代码不直接 `ctx.emit` / `ctx.parallel`
- 不变量不做插件：路径穿越校验、写互斥、in-flight guard、event log、persist-before-callback、附件 sanitizer 钉在 `project` / `sessions` / `session` 内，依赖一律 required

## 能力一览

browser-safe 内置插件 14 个（`TOOL_PLUGINS` + `SERVICE_PLUGINS`，见 `plugins/group-tools.ts`、`group-services.ts`），另加 Node 专属插件 `run-command`（`node/run-command-plugin.ts`，由 `createProject` 加入），共 15 个。

| 插件 | inject | 贡献 |
|---|---|---|
| `fs` | project、access、models | `read_file` / `write_file` / `edit_file` / `list_files` / `search_content` / `move_file` / `copy_file` / `generate_image` |
| `skill` | project、agents | `load_skill` + `<skill-catalog>` block（priority 300；按 name 去重，agent-level 覆盖 project） |
| `render` | project、access | `render_card` |
| `agent-mgmt` | agents | `manage_agent`（写 action 经 `withApproval`；工具名校验读 `scope.toolNames()`） |
| `interaction` | — | `ask_user`（问答门） |
| `project-config` | project | `manage_project_config` |
| `deepseek-tools` | models、project、access | `web_search` / `image_search` / `fetch_url` / `ocr_document` + stream decorator（priority 50）：无 DeepSeek key 时从出站请求 `tools` 中隐藏上述工具 |
| `attachments` | — | 图片与文件附件处理器（均仅校验路径/扩展名/大小，不内联 base64，统一两轮由 `read_file` 按需读图）+ context projector（注入 `[Attached image/file: ...]` 标注并过滤 `toolResult` 空图块） |
| `time-perception` | — | `<time>` stream decorator（100）+ preview transform（100）+ 提示 block（200） |
| `memory` | agents、project、memoryStore | provide `memory` 服务（per-agent 记忆 store）；feature 工具 ×5（`memory.enabled` 门控）+ `<memory-guide>`（110）/ `<memory-core>`（100）block，工具与 block 经 `startMemoryService(ctx)` 返回的服务句柄读写 |
| `mcp` | agents、project | provide `mcp` 服务（含配置读写代理 `getConfig` / `updateConfig`）；`agent/turn/before` 合并 `mcp__` 命名空间工具与 `<mcp-context>`（Browser 本地版装配时过滤不装载） |
| `trigger` | agents、project、sessions | provide `triggers` 服务；`emit_trigger_event` / `manage_trigger`（写 action 经 `withApproval`）+ 调度 |
| `data` | project、access | provide `data` 服务；`read_data` / `query_data` / `mutate_data` |
| `compaction` | — | `agent/turn/after` 与 `agent/context/compact` 的上下文压缩（`compaction/applied` 重启点） |
| `run-command`（仅 Node） | project | `run_command`（每次执行经 `withApproval`） |

- `memory` 由插件 provide 为独立服务、以及可选组机制的由来见 [ADR-0018](../../dev/decisions/0018-rpc-method-group-components.md)

## 事件清单

会话级事件都以 `sessions` 做 thisArg，只有同一 project 作用域内的监听器收到；过滤粒度是 project 而非会话，因此每个载荷都带 `scope`，需要会话粒度的监听器按 `scope` 自行区分。

- `agent/*`（贡献、turn 钩子、工具、reload）由会话 fiber 内的 `SessionEvents`（`services/session/dispatch.ts`）在会话 fiber 的 ctx 上派发，声明在 `services/session/events.ts`
- `session/event` / `session/closed` 由 `sessions` 服务在自己的 ctx 上派发，声明在 `services/sessions/cordis-events.ts`

贡献事件（装配时由 `SessionRunner` 派发，`parallel`，监听器向数组 push）：

| 事件 | 载荷 |
|---|---|
| `agent/tools` | `scope`、`tools: AgentTool[]` |
| `agent/feature-tools` | `scope`、`tools: AgentTool[]` |
| `agent/context-blocks` | `scope`、`blocks: ContextBlock[]` |
| `agent/attachment-processors` | `scope`、`list: AttachmentProcessor[]` |
| `agent/stream-decorators` | `scope`、`list: Prioritized<StreamDecorator>[]` |
| `agent/context-projectors` | `scope`、`list: Prioritized<ContextProjector>[]` |
| `agent/preview-transforms` | `scope`、`list: Prioritized<PreviewTransform>[]` |

turn 钩子（`parallel`，每 turn 派发）：

| 事件 | 载荷 |
|---|---|
| `agent/turn/before` | `scope`、`turn: TurnStart`（`tools.replaceNamespace(ns, tools)`、`setContextRegion(kind, text \| null)`） |
| `agent/turn/after` | `scope`、`turn: TurnEnd`（`log`、`entries` 投影消息、`context` token 用量含可选 `toolSchemaTokens`、`summarize()`）；会话关闭导致的 abort 不派发 |
| `agent/context/compact` | `scope`、`request: CompactionRequest`（继承 `TurnEnd`，附 `mode: "post-turn" \| "pre-turn" \| "overflow"`、`signal?`、`targetTailRatio?`、`ignoreSeqs?`） |

其他会话级事件：

| 事件 | 派发 | 载荷 |
|---|---|---|
| `agent/reload` | 观察 | `scope` |
| `session/event` | 观察 | `scope`、`SessionEvent`（落盘后、通知订阅者前） |
| `session/closed` | 观察 | `scope` |
| `agent/tool/before` | `waterfall` | `scope`、`ToolCallView`、`next`；返回 `{ block: true, reason }` 即否决并短路 |
| `agent/tool/after` | 观察 | `scope`、`ToolResultView` |

项目级事件在 project fiber 的 ctx 上派发（thisArg = `project`）；`agent/*` 与 `session/updated` 声明在 `services/agents/events.ts`（发起方 `agents`），`fs/changed` 声明在 `services/project/events.ts`（发起方 `project`）：

| 事件 | 发起方 | 派发 | 载荷 |
|---|---|---|---|
| `agent/created` / `agent/updated` | `agents` | 观察 | `AgentProfile` |
| `session/updated` | `agents` | 观察 | `SessionChangePayload`（store 回调转播） |
| `agent/deleted` | `agents` | 广播 | `agentId`（在删除数据之前） |
| `agent/delete-completed` | `agents` | 观察 | `agentId`（在删除数据之后） |
| `agent/config-changed` | `agents` | 广播 | `agentId`、`kind`（`"mcp" \| "tools" \| "profile"`，当前生产只发 `"mcp"`） |
| `fs/changed` | `project` | 观察（懒启停） | `FsWatchEvent`（`kind: "add" \| "change" \| "unlink"`、`relPath`） |

- `fs/changed` 由 `project` 经 cordis `internal/listener` + `project` 隔离域管理：首个监听器挂载时启动 `fsPort.watch("", …)`，最后一个卸载或项目关闭时停止（见 [ADR-0019](../../dev/decisions/0019-unified-fs-watch-events.md)）
  - 底层不支持或启动失败时在 `ctx.on` 处同步抛错；不支持 root `app.ctx` 或 `{ global: true }` 订阅

## 合并规则

合并规则与派发顺序无关（`services/session/assembly.ts`）：

| 贡献 | 合并规则 |
|---|---|
| `agent/tools` | 名字重复抛 `ConflictError`；再按 `profile.tools` 白名单过滤——未声明的 agent 拿不到该工具 |
| `agent/feature-tools` | 白名单之后追加、不进目录；与已挂载工具同名 → 跳过并 warn；feature 工具之间同名抛 `ConflictError` |
| `agent/context-blocks` | 按 `(priority 降序, kind 升序, 渲染文本升序)` 排序；`render()` 抛错或空文本的块丢弃 |
| `agent/stream-decorators` | priority 升序逐层包裹：高者最外层、在线上先生效；同 priority 的相对顺序不保证 |
| `agent/context-projectors` | 与 decorator 同序的管线 |
| `agent/preview-transforms` | decorator 的逆序重放（最外层先生效），与线上一致 |
| `agent/attachment-processors` | 逐个尝试；同类型重复抛 `ConflictError` |

- priority 分段（内置 block）：project-instructions 1000、agent-profile 900、session-context 800、preloaded-context 700、skill-catalog 300、time-perception 200、memory-guide 110、memory-core 100；未声明取 100
- decorator 分段：time-perception 100（最外层）、deepseek-tools 50（内层）
- `scope.toolNames()` 返回全部 `agent/tools` 贡献的名字（白名单之前，不含 feature 工具与 turn 时合并的命名空间工具），供 `manage_agent` 校验
- `SessionScope` 是工具工厂可见的全部会话级环境：`agentId` / `sessionId` / `profile` / `approval` / `ask` / `toolNames()` / `supportsImageInput()`；项目级依赖由插件经自己的 ctx 取
- 监听器可以 await；先构造完再一次性 push，失败时不留半成品
- 同名工具冲突在会话装配时暴露（创建 / 恢复 / reload），不在项目打开时；错误只报工具名，不报插件名

## 错误策略

| 事件类别 | 未兜底异常的处理 |
|---|---|
| 贡献事件（tools / blocks / decorators …） | 其余监听器照常执行；失败监听器已 push 的条目保留，记 warn；会话仍可用 |
| turn 钩子（`turn/before`、`turn/after`） | 向上抛，turn 失败 |
| 决策类（`tool/before`） | 向上抛，本次工具调用失败——否决出错不能静默放行 |
| 广播类（`agent/deleted`、`agent/config-changed`） | 聚合为 `AggregateError` 后记 warn，逐个监听器全部执行 |
| 观察类（`session/event`、`session/closed`、`agent/reload`、`tool/after`、`agent/created`、`agent/updated`、`session/updated`、`agent/delete-completed`、`fs/changed`） | 发起方捕获并记 error，不影响事实路径 |

- turn 钩子与决策类的异常由插件自行兜底；观察类监听器不得阻塞事件管线
- 事件不标识监听器来源，发起方无法按插件整体回滚贡献

## 审批

- 危险工具经 `withApproval(tool, gate, shouldApprove?)` 包装（`services/session/with-approval.ts`）：`run_command`、`manage_agent` / `manage_trigger` 的写 action、未声明 `trusted` 的 MCP 工具
  - `gate` 必填：审批门由调用方注入（会话内取 `scope.approval`），没有缺省放行
  - execute 前经 `scope.approval` 请求人工确认；拒绝结果仍是 `details.rejected: true`（前端识别）
  - yolo agent 的 `scope.approval` 是自动放行门，审批整体跳过；`ask` 不受影响
- `agent/tool/before` 只做否决、不做改参（`pi-agent-core` `1.8.0` 的 `beforeToolCall` 只返回 `{ block, reason }`）；审批不迁到这里

## MCP

- `mcp` 插件监听 `agent/turn/before`，每 turn 调 `mcp.load(agentId)`：按管理器 revision memo，revision 变化（配置变更、断线、状态迁移）才重新合并
  - 工具经 `turn.tools.replaceNamespace("mcp__", tools)` 整体替换；命名 `mcp__{server}_{shortid}__{tool}`，`mcp__` 前缀为保留命名空间
  - 与已挂载工具或其他命名空间同名抛 `ConflictError`：记 warn，本 turn 不挂 MCP 工具，下一 turn 重试
  - 说明经 `turn.setContextRegion("mcp", text | null)` 写入 system message 的上下文区（`<mcp-context>`），不是 context block
  - 两步都是按命名空间的整体替换，与派发顺序无关
- `mcp.json` 可按 server 声明 `trusted: true`：该 server 的工具免审批；yolo agent 的全部 MCP 工具免审批
- 连接按 agent per-server 缓存、跨会话共享（同 agent load pass 串行化去重）；单个 server 失败进指数退避（30s 起 ×2 封顶 10min），不阻断会话；单次连接预算 20s
- 声明 `resources` / `prompts` 的 server 额外合成 `read_resource` / `get_prompt` 工具，与发现工具共用命名空间
- `agent/deleted` 与 `agent/config-changed` 使该 agent 的连接缓存失效并 bump revision；`agent/reload` / `session/closed` 清掉该会话的 revision memo
- 协议层基于 `@modelcontextprotocol/client` v2（见 [ADR-0014](../../dev/decisions/0014-mcp-sdk-v2-stateless-protocol.md)），stdio transport 经动态 import 隔离在 Node 侧
- `agents.getMcp` / `agents.updateMcp` 挂在可选 RPC 组 `rpc-mcp`（`inject: ["mcp"]`），Browser 本地版不装载 `mcp` 插件且不注册 `rpc-mcp`

## 触发器

- `triggers` 服务由 `trigger` 插件 provide：time 型每 10 分钟墙钟对齐轮询 cron，event 型收到用户事件即时触发；磁盘是唯一真相源，每 tick 重读
- trigger 直连 `sessions.sendMessage`（`source: "triggered"`），完成通知 = await 该 Promise；`existing_session` 以持久化记录的 `status === "active"` 判定目标会话可复用
- `triggers.on(event, listener)` 经调用方 ctx 登记 effect：订阅方插件卸载时监听自动摘除；`off(type, handler)` 仍可用
- `agent/deleted` 触发 `deleteAllForAgent`（广播在删除数据之前，处理器才能读到该 agent 的触发器）

## 可选依赖

| 情形 | 做法 |
|---|---|
| 可选功能扩展基础流程 | 订阅贡献事件，基础侧零感知（memory 加 block / 工具、trigger 加工具） |
| 可选功能暴露自己的数据或能力 | 由可选插件自己 provide 服务（`memory` / `triggers` / `data` / `mcp`），基础服务里不出现分支 |
| 同时依赖基础与可选服务 | 把依赖可选服务的部分拆成 `inject` 该服务的子组件（插件拆子插件、RPC 做可选组，见 [rpc README](../../../packages/rpc/README.md)）；cordis 保证可选服务不在就不启动、卸载时跟着卸载 |

- `ctx.get(name)` 绕过 inject、无激活门控、无生命周期联动，业务代码不得用它取依赖；生产代码里只有 `assertActive` 的错误诊断用它（`utils/assert-active.ts`），其余用例是测试对已装配服务的探测
- lint 在 `plugins/`、`services/`、`host/`、`bridge/` 下禁用 `.get`——匹配的调用对象是 `ctx` / `home`（含以 `ctx` 结尾的名字）及其成员属性（如 `this.ctx`、`x.home`），`ctx.reflect.get` 单独禁

## 外部插件

用户可在 `<project>/.spherse/plugins/<dir>/` 放置第三方插件，目录约定见 [data-conventions.md](../data-conventions.md)；装载器是 `node/plugin-loader.ts`。

- **契约**：`manifest.json`（`name` / `version` / `main` / 可选 `engines`，TypeBox 校验）+ ESM `main` 的 default export 是 cordis Component（`{ name, inject, apply }` 或 class）
  - `inject` 的数组与对象两种形式都校验，只能声明白名单内的服务：`models` 与 `PROJECT_SERVICES`（fs / sessionStore / memoryStore / project / access / agents / sessions / mcp / triggers / data / memory）
- **装载边界**：仅 Node 形态（`createProject` 动态 import）；browser 模块图不可达，不支持外部插件
- **失败策略两段**：manifest 校验、`main` 路径逃逸、import、形状、白名单、与内置插件重名 → warn 跳过并记入 `pluginLoadReport.skipped`（带 stage），装配继续；`apply` 运行时失败 → 项目装配失败，删目录即恢复
  - 与内置工具同名时在会话装配阶段报 `ConflictError`
- **信任模型**：进程内全权执行、与内置平权，无沙箱；插件约定零宿主值 import（类型消费走 `import type` 自 `@spherse/core`）
- **契约稳定性**：事件清单是对外插件契约，breaking 变更须评估插件生态影响

## 装卸的生效时机

- 监听是 fiber 的 effect：插件装载后 turn 钩子与事实事件的监听立即生效，卸载即摘除
- 贡献事件在下次会话装配（创建 / 恢复 / reload）时生效：运行中的会话不受影响，直到下一次 `agent/updated` 触发 reload
- 装载期的数组顺序只决定启动先后，不承载语义；`plugins` 选项接受数组或 `builtin => list` 函数，用于替换 / 追加内置清单
