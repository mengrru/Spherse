# 术语表

> 覆盖：全仓通用的领域术语与重载词——一张表对齐「这个词在 Spherse 里指什么」。
> 每条只给一句定义与权威文档指针，机制细节一律看链接目标。
> 引入新概念时同步本表（doc-sync 检查项）；定义与链接目标冲突时以链接目标为准并修本表。

## Agent 与会话

| 术语 | 定义 | 详见 |
|---|---|---|
| Agent | 拥有独立 system prompt、工具权限、skill、MCP 与触发器的运行实体，目录 `.spherse/agents/{slug}/` | [data-conventions.md](data-conventions.md) |
| agent slug | agent 目录名 = `slugBase`（name 派生）+ `shortId`（UUID 前缀），创建后不变 | [data-conventions.md](data-conventions.md) |
| profile.md | agent 定义文件：YAML frontmatter（name / tools / context / yolo 等）+ system prompt 正文 | [data-conventions.md](data-conventions.md) |
| yolo | agent frontmatter 的自动放行开关：true 时危险工具跳过审批门，文件访问策略不受影响 | [architecture/security.md](architecture/security.md) |
| Session（会话） | agent 的对话单元，存于该 agent 的 `sessions/{id}/`（`meta.json` + 分片 `.jsonl`）；status 为 active / archived | [data-conventions.md](data-conventions.md) |
| restore | 会话恢复：事件日志校验 + 未闭合 turn 修复 + fold 重建 | [architecture/core.md](architecture/core.md) |
| ChatSessionHub | 宿主侧的 channel 注册表（server 与 browser 本地版各一个）：按 `sessions` 服务句柄（规范句柄 `handle.sessions`）的对象身份 + sessionId 索引，提供 closeRuntime / close 收口与 admission（详见 [ADR-0012](../dev/decisions/0012-chat-hub-lifecycle-ownership.md)） | [architecture/chat.md](architecture/chat.md) |
| ChatChannel | 单 session 生命周期对象：opening/open/closed 状态机、lazy restore、lease 计数、run 序列化、快照压缩、握手重放、fanout、空闲 release；多个 RPC 订阅连接共享 | [architecture/chat.md](architecture/chat.md) |
| ChatWireProjector | persist→wire 翻译纯状态机：echo、seq 引用配对、run 级 messageId | [architecture/chat.md](architecture/chat.md) |
| 游标重放 | chat scope 订阅带 `since` 时服务端重放 `seq > since` 的原始持久事件，renderer 以 `applyPersistedEvents` 归约；旧 server 或首页未加载时回落历史冷对账 | [architecture/chat.md](architecture/chat.md) |

## 事件与投影

| 术语 | 定义 | 详见 |
|---|---|---|
| Event Log（分片 JSONL） | 消息唯一真相：per-session append-only 事件日志，1 MiB UTF-8 滚动不可变分片（`00000000.jsonl`…），单会话内 `seq` 从 0 连续 | [data-conventions.md](data-conventions.md) |
| fold（投影） | 从事件日志推导内存消息数组的纯函数过程；内存只是可重建缓存 | [architecture/core.md](architecture/core.md) |
| 控制事件（重启点） | `turn/retried` / `turn/withdrawn` / `compaction/applied` 三类事件，restore 时按语义重建 | [architecture/core.md](architecture/core.md) |
| control gate 事件 | `control/requested` / `control/resolved` 审批/问答门事件（区别于上面的重启点控制事件），落库并附 seq；pending = requested 未配对 resolved 且无 turn/end 隔断 | [architecture/core.md](architecture/core.md) |
| compaction（上下文压缩） | 历史超阈值时生成摘要、以 `compaction/applied` 重启点表达；LLM 双路与机械回退 | [architecture/core.md](architecture/core.md) |
| withdraw（撤回） | 以 `turn/withdrawn {seq}` 锚定被撤回 user message，fold 推导废弃区间 | [architecture/core.md](architecture/core.md) |
| 历史对账 | renderer 重连后拉取历史、按 `seq` upsert 合并的过程 | [architecture/chat.md](architecture/chat.md) |
| Entry（会话条目） | 事件日志的前端 1:1 投影，按 `seq` / `streamId` / `clientId` 身份寻址，含 user/assistant/tool-result/error 四类 | [architecture/chat.md](architecture/chat.md) |
| MessageGroup（消息组） | 由 entries 组装出的渲染单元（turn / trigger-turn 组，含 assistant/tool-result/error 气泡），保证每条 entry 有归宿 | [architecture/chat.md](architecture/chat.md) |

## 扩展机制

| 术语 | 定义 | 详见 |
|---|---|---|
| fiber | cordis 的组件实例与生命周期单元：`ctx.use(component)` 产生，dispose 时级联销毁依赖方与子组件 | [architecture/core.md](architecture/core.md) |
| 能力插件（Component） | 订阅事件贡献工具 / block / 钩子的 cordis 组件（`name` / `inject` / `apply`）：fs / skill / mcp / trigger / memory 等 14 个 | [architecture/capabilities.md](architecture/capabilities.md) |
| 事件契约 | 扩展面：每种贡献一个事件，载荷是 `scope` 加单一类型数组；没有自研 kernel 接口 | [architecture/capabilities.md](architecture/capabilities.md) |
| SessionScope | 贡献事件载荷里的会话级环境：agentId / sessionId / profile / approval / ask / `toolNames()` | [architecture/capabilities.md](architecture/capabilities.md) |
| priority | block 与 decorator 的显式排序权重，取代插件排列顺序；同 priority 的 block 按 kind 字典序 | [architecture/capabilities.md](architecture/capabilities.md) |
| 服务（service） | 经 `ctx.provide` / `Service` 注册、经 `inject` 声明依赖的稳定身份：models / project / access / agents / sessions / session / mcp / triggers / data / memory | [architecture/core.md](architecture/core.md) |
| PathRule | 插件经 `access.register(rule)` 声明的私有路径规则，裁决优先于内置 category | [architecture/security.md](architecture/security.md) |
| 组合根（composition root） | 依赖装配的唯一起点：desktop main（全局），server 的 `createMultiProjectServer` 与 browser 的 `BrowserRpcApp`（宿主），`createAgentHost` / `openProject`（core 内） | [architecture/index.md](architecture/index.md) |
| `agent/config-changed` | 运行时配置变更信号（kind：`mcp` / `tools` / `profile`，当前只发 `mcp`） | [architecture/core.md](architecture/core.md) |

## RPC 与宿主

| 术语 | 定义 | 详见 |
|---|---|---|
| 方法组（method group） | 一组 RPC 方法的容器：`defineProjectGroup` / `defineAppGroup` 产出的带 `inject` 的对象组件，`apply` 时把方法登记进注册表（登记是登记方 fiber 的 effect）；RPC 层不 provide 任何服务 | [rpc README](../../packages/rpc/README.md) |
| 项目级 / 宿主级 | RPC 的两级方法表：项目级组挂在 `handle.ctx` 上、随项目打开 / 关闭，方法按 `projectId` 路由；宿主级组挂在 `createAgentHost().ctx` 上、随宿主启动 / 关闭，不依赖项目 | [architecture/server.md](architecture/server.md) |
| 可选组（optional group） | 只 inject 能力服务（`memory` / `triggers` / `data`）并标 `optional: true` 的方法组或通道：服务不在时停在 PENDING、不注册，调用得 -32601；插件到场自动注册、卸载自动摘除 | [rpc README](../../packages/rpc/README.md) |
| 通道提供者（ChannelProvider） | 注册表 `channels` 表里的一项：`attach(emit)` 把 core 事件或平台事件映射成某个 bus 通道的事件流并返回 `detach`；`detach` 幂等，且在提供者销毁后调用也安全 | [architecture/server.md](architecture/server.md) |
| 能力查询（`connection.capabilities`） | 宿主级 RPC 方法：一次返回宿主级方法名与各项目当前已注册的方法名（读活表，不是快照），即「哪些方法现在可调」的查询入口 | [architecture/server.md](architecture/server.md) |
| 规范句柄（`handle.sessions`） | `OpenProjectHandle.sessions` 这个对象：`ChatSessionHub` 按它的对象身份索引 channel，交给 hub 的句柄只能来自它（`ctx.sessions` 每次访问都返回新的 Proxy） | [architecture/chat.md](architecture/chat.md) |

## 工具与访问控制

| 术语 | 定义 | 详见 |
|---|---|---|
| Tool（AgentTool） | agent 可调用的操作，工厂函数模式 `createXxxTool(deps)`，由插件在 `agent/tools` 监听器内构造 | [architecture/capabilities.md](architecture/capabilities.md) |
| 审批门（ApprovalGate） | 危险工具 execute 前的人工确认（`withApproval` 包装） | [architecture/security.md](architecture/security.md) |
| 问答门（askGate） | `ask_user` 工具向用户提问的同步等待机制 | [architecture/capabilities.md](architecture/capabilities.md) |
| category（PATH_PATTERNS） | 路径语义分类（18 类 + `userFiles` 兜底），access policy 的裁决基础 | [architecture/security.md](architecture/security.md) |
| llmAccessPolicy / serverAccessPolicy | LLM 工具与 server 路由各自的白名单裁决器，基于 category | [architecture/security.md](architecture/security.md) |
| 规范形（canonical path） | `toProjectRelativePath(projectRoot, input)` 的输出——项目内相对 POSIX 路径（绝对路径折回相对、`\` 视为分隔符、`.` / `..` 归一）；策略裁决、锁 key 与 FsPort 入参只用它 | [architecture/security.md](architecture/security.md) |
| FileWriteMutex | `project` 服务持有、全链路注入的共享文件写互斥（防并发写撕裂）；锁 key 取规范形 | [architecture/core.md](architecture/core.md) |
| ModelCatalog | 模型目录；以 `models` 服务的形式由 `createAgentHost()` 创建，所有权在 server 组合根 | [architecture/desktop.md](architecture/desktop.md) |

## Skill 体系

| 术语 | 定义 | 详见 |
|---|---|---|
| Skill | LLM-facing 指令包：`SKILL.md`（frontmatter + 正文）+ 可选附加文件 | [data-conventions.md](data-conventions.md) |
| 三层 skill | builtin / project（`.spherse/skills` 与 `.agents/skills`）/ agent-level，同名取最高优先级 | [data-conventions.md](data-conventions.md) |
| builtin skill | app 内置 skill，从 `PRESET_SKILL_SOURCES` 内存合并、不落盘，随 app 升级 | [packages/presets/README.md](../../packages/presets/README.md) |
| preset skill | `packages/presets/skills/` 下的 builtin skill 源文件，LLM-facing 内容 | [packages/presets/README.md](../../packages/presets/README.md) |
| load_skill | 按需加载 skill 全文的工具，输出经 `<skill-content>` 包裹 | [data-conventions.md](data-conventions.md) |
| skill catalog | system prompt 的 `<skill-catalog>` 块，仅列 name + description | [data-conventions.md](data-conventions.md) |

## 市场体系

| 术语 | 定义 | 详见 |
|---|---|---|
| 技能市场 | 从 OSS 拉取 skill manifest 并按 `{name, version}` 下载 zip 覆盖安装到 `.spherse/skills/` 的市场，项目级 RPC 方法组（`skills.*`） | [data-conventions.md](data-conventions.md) |
| 项目市场 | 从 OSS 拉取项目 manifest 并下载 zip 解压到用户选定目录的全局市场（零项目可用），注册复用 open-project IPC | [data-conventions.md](data-conventions.md) |
| 提示词模板市场 | 从 OSS 按语言拉取提示词大 JSON（`spherse/prompts/{lang}.json`）供 Agent dialog 浏览/复制的全局市场，无安装步骤，语言回退 zh 系 → zh-cn 优先 / 缺省 en-us / 兜底 zh-cn | [data-conventions.md](data-conventions.md) |

## 触发器与 MCP

| 术语 | 定义 | 详见 |
|---|---|---|
| Trigger | 自动化触发器：time 型（cron）/ event 型（用户事件），存 `triggers/index.yml` | [data-conventions.md](data-conventions.md) |
| TimerService | time 型触发的调度器：10 分钟墙钟对齐轮询，磁盘为唯一真相源 | [data-conventions.md](data-conventions.md) |
| MCP 连接器（mcp.json） | per-agent 的 MCP server 列表（stdio / http），对 LLM 不可读写 | [data-conventions.md](data-conventions.md) |
| MCP 工具命名 | `mcp__{server}_{shortid}__{tool}`，每 turn 按 revision 合并进 agent 工具集的 `mcp__` 命名空间 | [architecture/capabilities.md](architecture/capabilities.md) |

## 数据文件与卡片

| 术语 | 定义 | 详见 |
|---|---|---|
| DataStore | `*.data.json` 的读写单例：原子落盘 + 乐观锁 + 幂等，SDK 与 agent 共用 | [data-conventions.md](data-conventions.md) |
| `$manifest` | data.json 内的业务命名入口声明（queries / mutations），agent 同源产出 | [data-conventions.md](data-conventions.md) |
| outline | `read_data` 无 path 时输出的结构大纲 + manifest 入口签名 | [data-conventions.md](data-conventions.md) |
| HTML Card | `render_card` 渲染的 HTML 卡片；全文仅经 onUpdate 传输、不落库 | [data-conventions.md](data-conventions.md) |
| Image Card | `generate_image` 渲染的图片卡片，三态 generating / done / error | [data-conventions.md](data-conventions.md) |
| preview URL | `/api/projects/:id/preview/` 静态资源代理，HTML 卡 base 注入的基准 | [architecture/server.md](architecture/server.md) |

## UI SDK 与前端

| 术语 | 定义 | 详见 |
|---|---|---|
| UI SDK（`@spherse/sdk`） | 注入 iframe 的浏览器运行时，暴露 `window.spherse` API | [architecture/ui-sdk.md](architecture/ui-sdk.md) |
| HostBridge | renderer 对宿主通道与同功能实现策略的抽象接口，desktop / web / browser 三壳各有实现 | [architecture/frontend.md](architecture/frontend.md) |
| Surface | 应用运行的壳形态：`"desktop"` / `"web"` / `"browser"`，与 `packages/{desktop,web,browser}` 一一对齐，作为 Feature Gate 第一维度 | [architecture/frontend.md](architecture/frontend.md) |
| Feature Gate | 统一声明式功能开关（`FEATURE_RULES` + `useFeature` / `FeatureGate`），按 `surface × viewport × pointer × runtimeCapabilities` 四维求值，取代已退役的 `HostCapabilities` | [architecture/frontend.md](architecture/frontend.md) |
| 内容区分窗（split pane） | 内容区右侧固定显示一个文件的只读窗格，与左栏路由 / 标签页解耦，按项目持久化文件与宽度比例；与浮窗（floating content browser）相互独立 | [architecture/frontend.md](architecture/frontend.md) |
| 内容区标签页（tab） | 右侧内容区顶部标签栏的一项，由当前 chat / file / browser 路由派生，按项目持久化，非活跃 tab 不渲染；与设置弹窗等组件内的 Tabs 控件无关 | [architecture/frontend.md](architecture/frontend.md) |
| 项目首页（home page） | 项目根路由的常驻主入口与固定首标签：按项目配置的 HTML/图片（`project.yaml` 历史字段 `welcomePage.path`，缺省回退根目录 `index.html`）；UI SDK `navigate` 载荷 `{ kind: "welcome" }` 与主题选择器 `[data-tab="welcome"]` 保持兼容不变 | [data-conventions.md](data-conventions.md) |
| 自定义侧边面板（custom side panel） | ProjectPanel 的可切换视图：按项目配置的 HTML（`project.yaml` 的 `sidePanel.path`）经透明 iframe 占满项目面板内容区（底部工具条仍保留）；与指整个左侧栏的 side panel（ProjectPanel 含底部工具条）无关 | [data-conventions.md](data-conventions.md) |
| chat session store | chat 的 Zustand store（`useChatSessionStore`），持有 Entry 状态、连接投影、分页与 actions | [architecture/chat.md](architecture/chat.md) |
| timePerception | agent 时间感知配置：感知时间 = 真实时间经锚点 / 流速变换 | [data-conventions.md](data-conventions.md) |
| memory | per-agent 跨会话记忆：核心记忆（`core.md` 常驻注入）+ 长期记忆（`entries.jsonl` op-log + 内存检索），`memory.*` 工具读写，`profile.md` 的 `memory.enabled` 门控 | [architecture/capabilities.md](architecture/capabilities.md) |
