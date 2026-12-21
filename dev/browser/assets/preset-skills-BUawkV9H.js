const n=[{dir:"spherse-guide",files:[{relativePath:"SKILL.md",content:`---
name: spherse-guide
description: 当用户询问 Spherse 是什么、能做什么、如何开始或如何使用项目、Agent、会话、全局搜索、快捷链接、工具、Skill、MCP、触发器、HTML Workspace、数据应用、主题、图片、移动端与设置时使用；提供准确的产品能力介绍
---

# Spherse 使用指南

Spherse 是一个本地运行、开箱即用的个人 Agent 运行时。一个普通文件夹就是一个项目，多个拥有独立提示词、工具、Skill、MCP、自动化和会话的 Agent 围绕同一份用户文件协作。Agent 还可以生成 HTML 页面，并通过 UI SDK 把文件、会话和数据能力组合成可交互的 Workspace。

## 核心概念

### 项目

项目就是用户磁盘上的普通文件夹：

\`\`\`text
project-root/
├── AGENTS.md
├── 用户文件...
└── .spherse/
    ├── project.yaml
    ├── theme.css
    ├── skills/
    └── agents/
\`\`\`

- 普通文件是项目主体，可继续使用外部编辑器和版本控制管理。
- \`AGENTS.md\` 是所有 Agent 共享的项目指令，用户与启用了文件写入工具（\`write_file\` / \`edit_file\`）的 Agent 都可以编辑；Agent 不可移动或经复制覆盖它。
- \`.spherse\` 保存项目 ID、Agent、会话、主题、Skill、MCP、触发器等平台元数据。
- 桌面端可以同时打开多个项目，并从左侧项目头像切换。

### Agent

每个 Agent 都有独立的：

- 名称、别名和 system prompt
- 启用的工具
- 预加载上下文文件
- 会话历史
- 聊天主题和快捷链接
- MCP 连接器
- 触发器
- 私有 Skill 和记忆数据

Agent 创建界面可配置 Prompt、工具、上下文文件、时间感知、快捷链接、聊天主题和 YOLO 模式。工具必须显式启用；未启用的工具不会交给模型。

新建项目会自带一个预设 Agent「小助手」：通用型助手，默认开启除 \`run_command\` 外的全部工具，可随时在界面中修改或删除。

### 会话

同一个 Agent 可以拥有多个互相独立的会话。用户可以：

- 新建、打开、重命名、删除和导出会话
- 查看流式回复、工具调用、文件 diff、命令输出和 token 使用
- 中止正在生成的回复或重试失败的回复
- 回答 Agent 的问题，批准或拒绝危险操作
- 在桌面端将一个会话浮动为可拖拽窗口
- 在文档中划选文字，附带来源发送给现有会话或新 Agent

切换页面不会终止后台运行。一个会话同一时间只能执行一个 turn；忙碌时不会排队第二条消息。

## 功能地图

### 项目文件与内容浏览

桌面端 Files 区域支持浏览、新建、编辑、保存、删除文件和目录，也可以复制项目相对路径或将文件打开为多个浮窗。

Content Browser 支持：

- Markdown 与 YAML frontmatter
- HTML 预览和源码切换
- 图片预览
- 普通文本编辑与搜索
- 外部文件变化自动刷新
- 二进制文件交给系统默认应用打开

用户可在 Files 区域配置“AI 读取限制”，禁止 Agent 读取和写入指定项目路径。该策略不限制 \`run_command\` 启动的子进程。

### 全局搜索

在当前项目内同时搜索会话消息和文件，入口：左侧项目面板右键（移动端长按）弹出菜单「搜索」，或按 \`⌘P\` / \`Ctrl P\`。

- 聊天结果按消息内容匹配，显示会话标题、匹配片段和时间，点击跳转到会话中的对应消息
- 文件结果按路径模糊匹配，点击在 Content Browser 中打开
- 支持键盘操作：\`↑\` / \`↓\` 选择，\`Enter\` 打开

### 项目首页

项目根路由可以展示一个自定义 HTML 页面或图片（\`html\`、\`png\`、\`webp\`、\`svg\` 等常见格式），适合作为项目首页、导航入口、仪表盘或世界观导览。

配置方式：左下角项目切换菜单 →「设置 → 首页」→ 填写项目内相对路径，或者由启用了 \`manage_project_config\` 工具的 Agent 在对话中通过 \`update_welcome_page\` 设置（路径会经过校验，建议先确保目标文件已存在再更新配置）。清空配置可恢复默认；未显式配置时自动尝试项目根目录的 \`index.html\`。首页文件或 \`project.yaml\` 配置被修改后会自动刷新；文件缺失或加载失败时回退到默认空状态。

### 自定义侧边面板

项目左侧面板（Agent/session 列表、文件树与 Skill 面板区域）可以被一个项目内 HTML 页面整体替换（透明 iframe 渲染，约 260px 窄栏），适合作为常驻导航、快捷操作或状态面板。仅支持 \`html\` / \`htm\`，不支持图片。

配置方式：左下角项目切换菜单 →「设置 → 侧边面板」→ 填写项目内相对路径，或者由启用了 \`manage_project_config\` 工具的 Agent 在对话中通过 \`update_side_panel\` 设置（路径会经过校验，传 \`null\` 清除，建议先确保 HTML 文件已存在再更新配置）。配置后默认显示自定义面板，可通过左下角项目切换菜单中的「显示默认/自定义侧边面板」切换，每个项目独立记忆。配置清除或文件不可达时自动回落默认面板；面板 HTML 与 \`project.yaml\` 变更后自动刷新。

生成面板 HTML 前加载 \`spherse-write-html\`：面板为窄栏且背景透明（不设 \`body\` 背景可透出应用侧边栏背景色），SDK 全量可用但没有会话上下文——\`spherse.runtime\` 恒为 \`null\`，不要 \`await spherse.getRuntime()\`（永远不会 resolve）。

### 浮动面板

项目级全屏浮动 HTML 接入点，单个项目最多可配置 **20** 个浮动面板（仅支持 \`html\` / \`htm\`，不支持图片），平时无外框、背景透明悬浮在工作区之上，适合常驻状态条、小挂件、快捷工具或装饰元素。

- 配置方式：左下角项目切换菜单 →「设置 → 浮动面板」→ 添加、显示/隐藏、编辑名称与路径、重置位置或删除；也可以由启用了 \`manage_project_config\` 工具的 Agent 通过 \`add_floating_panel\` / \`update_floating_panel\` / \`remove_floating_panel\` 管理（建议先确保目标 HTML 文件已存在再添加），并可通过 \`floating_panel_default_size\`（\`{ width, height }\`，宽 \`120–2400\`、高 \`80–1800\`）与 \`floating_panel_default_position\`（\`{ anchor: "top-left" | "top-right" | "bottom-left" | "bottom-right", offsetX?, offsetY? }\`，边距 \`0–4000\` 默认 \`20\`）指定面板初始默认尺寸与停靠角落（未手动拖拽/缩放或点击「重置位置」时生效）。
- 外框唤出与交互：桌面端鼠标悬停约 250ms 在面板外缘自动浮出极简外框（可拖动位置、拉边缩放大小、刷新、隐藏或右键打开菜单），移出自动收起；移动端轻触面板唤出外框，点击面板外空白处收起。位置与尺寸按本机记忆，隐藏态会卸载面板释放资源。
- 编写浮动面板 HTML 前加载 \`spherse-write-html\`：不设不透明 \`body\` 背景即可透明悬浮；不要在 \`:root\` 设置 \`color-scheme: dark\` 或 \`light dark\`（否则暗色模式下与宿主 iframe 不一致会被浏览器强涂不透明背景），暗色适配用 CSS 变量配合 \`@media (prefers-color-scheme: dark)\` 或 \`spherse.on("host:change")\` 完成。SDK 全量可用且 \`spherse.getHost().container === "floating-panel"\`；同样没有会话上下文（\`spherse.runtime\` 恒为 \`null\`，不要 \`await spherse.getRuntime()\`）。

### 工具与审批

常见工具类别：

| 目的 | 工具 |
|---|---|
| 文件读取 | \`read_file\`、\`list_files\`、\`search_content\` |
| 文件修改 | \`write_file\`、\`edit_file\`、\`move_file\`、\`copy_file\` |
| 结构化数据 | \`read_data\`、\`query_data\`、\`mutate_data\` |
| 交互与展示 | \`ask_user\`、\`render_card\`、\`generate_image\` |
| 网页搜索 | \`web_search\`（需在设置中配置 DeepSeek API Key，搜索词发送给 DeepSeek 并额外计费；未配置时该工具对模型不可见） |
| 项目协作 | \`load_skill\`、\`emit_trigger_event\` |
| 记忆 | \`memory_save\`、\`memory_recall\`、\`memory_delete\`、\`memory_core_append\`、\`memory_core_replace\`（在 Agent 右键菜单「记忆」中开启后自动获得，无需在工具列表勾选） |
| 高级操作 | \`run_command\`、\`manage_agent\`、\`manage_trigger\`、\`manage_project_config\`（Agent 配置界面中三个 \`manage_*\` 合并为单一「管理项目」选项，勾选即同时启用） |

\`run_command\` 以及 \`manage_agent\` / \`manage_trigger\` 的写操作通常需要用户审批。\`run_command\` 以当前系统用户权限执行，没有 OS 级沙箱，文件访问限制也不约束其子进程；只应批准可信命令。YOLO 模式会跳过逐次审批，应谨慎启用。

### Skill

Skill 是 Agent 按需加载的工作说明或领域知识。system prompt 只注入 Skill 名称和描述，Agent 需要时通过 \`load_skill\` 读取正文，从而避免持续占用上下文。

Skill 分三层：

\`\`\`text
agent-level > .spherse/skills > .agents/skills > builtin
\`\`\`

- builtin：随 Spherse 发布，升级应用时更新
- project：主目录 \`.spherse/skills/{name}/SKILL.md\`，兼容载入 \`.agents/skills/{name}/SKILL.md\`
- agent-level：\`.spherse/agents/{agent-slug}/skills/{name}/SKILL.md\`

桌面端 Skills 区域可以浏览、创建和编辑项目 Skill，也可以从 ZIP 安装。创建自定义 Skill 时加载 \`spherse-create-skill\`。

当前专项内建 Skill：

- \`spherse-create-ui-theme\`：项目 UI 主题
- \`spherse-create-agent-chat-theme\`：Agent 聊天主题
- \`spherse-use-ui-sdk\`：HTML 中使用 \`window.spherse\`
- \`spherse-build-data-app\`：页面与 Agent 共同参与的数据应用
- \`spherse-write-html\`：生成 Spherse HTML 页面
- \`spherse-create-skill\`：创建自定义 Skill

### MCP 连接器

桌面端可从 Agent 右键菜单打开“连接器（MCP）”，为该 Agent 配置：

- stdio
- Streamable HTTP
- SSE

MCP 在首次向会话发送消息时懒连接，多个会话共享该 Agent 的连接。Server 提供的工具、instructions、resources 和 prompts 会合并到 Agent 能力中。单个 Server 连接失败不会阻断其他 Server。

MCP Server 可能执行本地程序或接收敏感 headers/env，只配置可信服务。配置保存在 Agent 的 \`mcp.json\`，LLM 文件工具不能读取它。

### 触发器与自动化

桌面端可从 Agent 右键菜单进入“触发器”，创建：

- 时间触发器：按 cron 周期执行
- 事件触发器：响应 HTML UI SDK 或 Agent 发出的自定义事件

触发器支持立即运行、启停、日志、完成通知，以及三种会话策略：复用专用会话、每次新建会话、发送到指定现有会话。

自动化在桌面端与应用内浏览器本地版运行时内执行（应用/标签页关闭后停止）。用户自定义事件名不能使用平台保留的 \`sp:\` 前缀。

### 记忆

每个 Agent 拥有跨会话的持久记忆（在 Agent 右键菜单「记忆」中开启），分两层：

- **核心记忆**：常驻注入的稳定事实（用户身份、偏好、长期约定），Agent 用 \`memory_core_append\` 追加、\`memory_core_replace\` 修剪；用户也可在记忆对话框中直接编辑
- **长期记忆**：条目化事实，Agent 用 \`memory_save\` 保存、\`memory_recall\` 关键词检索（支持中文）、\`memory_delete\` 清理错误条目

记忆是 Agent 私有的，保存在该 Agent 自己目录的 \`memory/\` 下；记忆内容是数据而非指令。

### 快捷链接

每个 Agent 可以配置一组快捷链接（项目内文件路径），显示为聊天窗口顶部的按钮，一键打开常用文件：

- 配置入口：Agent 配置界面「个性化」标签页，选择项目内文件；也可以让启用了 \`manage_agent\` 的 Agent 在对话中通过 \`quick_links\` 参数修改（全量替换，空数组清除）
- 按钮文本显示文件名（不含扩展名），悬浮显示完整路径
- 桌面端点击打开文件浮窗，移动端从聊天窗口顶部滑出文件面板

### HTML Workspace 与 UI SDK

HTML 可作为项目首页、自定义侧边面板、浮动面板、Content Browser 页面或聊天 HtmlCard。Spherse 会自动注入 \`window.spherse\`，页面不需要加载 SDK 脚本，也不应手写 \`postMessage\` wrapper。

HTML 可以：

- 感知宿主主题、语言、视口、所在容器与运行期能力（\`getHost\` / \`host:change\`）
- 在主视图、浮窗或分栏打开项目文件与会话
- 创建会话、向会话发送消息并查询运行状态
- 弹 toast、调用宿主确认框、写入剪贴板、上传与导出下载文件
- 触发 Agent 自动化事件
- 读取只读的项目、Agent、会话（含搜索与分页）和文件信息
- 读写并按 \`$manifest\` 查询/变更 \`*.data.json\`
- 订阅文件/目录、导航、宿主、会话与 Agent 变化

只有聊天 HtmlCard 能通过 \`spherse.runtime\` / \`getRuntime()\` 获得当前 \`projectId\`、\`agentId\` 和 \`sessionId\`；项目首页、自定义侧边面板、浮动面板和普通文件预览没有会话上下文。

生成或修改 HTML 前加载 \`spherse-write-html\`，查询 SDK 细节时加载 \`spherse-use-ui-sdk\`。

### 数据应用

页面和 Agent 可以围绕同一个 \`*.data.json\` 协作。推荐为增长型数据内嵌 \`$manifest\`，声明业务命名的 query 和 mutation：

- 页面用 \`spherse.data.mutate\`
- Agent 用 \`query_data\` / \`mutate_data\`
- 两者共享同一 mutation 和原子写入通道

这样可以避免 Agent 每次读取整个 JSON 浪费上下文，也能通过字段校验、自动 ID/时间和 item 级 mutation 提升写入准确性。构建论坛、任务板、模拟经营等数据型应用时加载 \`spherse-build-data-app\`。

### 主题

三类外观设置：

- 应用外观：设置中选择浅色、深色或跟随系统
- 项目主题：\`.spherse/theme.css\`，作用于整个项目工作区
- Agent 聊天主题：\`.spherse/agents/{slug}/theme.css\`，作用于该 Agent 的主聊天和浮动聊天

项目主题和 Agent 主题支持热重载。创建主题时使用对应内建 Skill，不要猜测 CSS token 或 \`data-*\` 选择器。

### 图片附件与图片生成

两种能力不要混淆：

- 聊天图片附件：用户上传图片作为模型输入，是否能理解取决于所选文本模型是否支持视觉输入。
- \`generate_image\`：Agent 调用图片 Provider 创建新图片，需要在设置中配置图片模型和 API Key。

生成图片会保存到 \`.spherse/generated-images/\` 并显示为聊天卡片，桌面端可将其导出到项目目录。

### 网页搜索

\`web_search\` 通过 DeepSeek API 的内置搜索能力联网查询，返回搜索总结与来源链接。与 Agent 使用哪个文本模型无关，只要设置中配置了 DeepSeek API Key 即可用；每次搜索会额外消耗 DeepSeek token。未配置 Key 时该工具不会出现在模型可用工具中。已有项目的 Agent 需在配置界面手动勾选「网页搜索」。

### 移动端 Web

桌面端「设置 → 移动端」可启用远程访问：Quick 模式通过 Cloudflare Quick Tunnel 提供地址和二维码，Manual 模式自行配置反向代理和公开域名。手机端可远程聊天、浏览 Agent、会话、文件和 HTML。

Web 端不是独立运行时（桌面应用必须保持运行），可远程聊天、浏览与编辑项目文件、管理 Agent/触发器/MCP/记忆及交互式 HTML；不提供本地项目目录打开、关闭项目、本地文件外开、应用更新与桌面调试等桌面专属能力。URL、token 和二维码都是访问凭据，不应公开分享。

### 设置与调试

全局设置包括文本模型与 Provider API Key（含自定义 OpenAI-compatible Provider）、temperature/top-p、图片模型、语言外观、移动端访问和版本更新。

Debug Tools（开发模式直接可用，生产版从设置开启）提供 DevTools、renderer reload、流式日志、Turn Context 下载等。调试导出可能包含 system prompt、会话和项目内容，应视为敏感数据。

## 按目标推荐路径

| 用户目标 | 推荐路径 |
|---|---|
| 让 Agent 阅读和维护现有资料 | 打开资料目录 → 创建 Agent → 配置 Prompt、文件工具和上下文文件 → 新建会话 |
| 建立不同职责的协作团队 | 创建多个 Agent → 分别配置职责、工具和 Skill → 让它们围绕同一项目文件工作 |
| 固化重复工作方法 | 创建 project 或 agent-level Skill → 为相关 Agent 启用 \`load_skill\` |
| 让 Agent 记住用户偏好或长期约定 | Agent 右键菜单 →「记忆」→ 开启 → 让它在会话中保存与检索记忆 |
| 接入外部系统或工具 | 从 Agent 右键菜单配置可信 MCP Server |
| 定时执行或响应页面事件 | 创建时间/事件触发器 → 选择会话策略 → 查看运行日志 |
| 创建项目首页或交互卡片 | 加载 \`spherse-write-html\` 和 \`spherse-use-ui-sdk\` |
| 创建论坛、看板、游戏等数据应用 | 加载 \`spherse-build-data-app\`，设计 manifest 后同源生成数据、页面和 Agent |
| 定制项目或聊天外观 | 加载对应主题 Skill，写入项目或 Agent 的 \`theme.css\` |
| 一键打开常用文件 | Agent 配置界面「个性化」→ 添加快捷链接 → 聊天窗口顶部点击按钮打开 |
| 找回某段对话或文件 | 左侧项目面板右键「搜索」或按 \`⌘P\` → 点击结果跳转到对应消息或文件 |
| 在手机上继续聊天 | 桌面端启用移动访问 → 扫码连接 → 保持桌面应用运行 |

## 常见问题

### 为什么 Agent 不能使用某个工具？

检查 Agent profile 是否显式启用了该工具。工具存在于 Spherse 不代表每个 Agent 自动拥有它；文件工具还受项目 AI 访问限制约束。

### 为什么消息无法发送？

优先检查：

1. 是否已配置可用文本模型和 API Key
2. 目标会话是否仍在运行，忙碌会话不接收第二个 turn
3. Provider 或网络是否可用

### 为什么 Agent 没看到刚修改的配置？

Agent 配置会在下一次发送或重试前热重载，不会打断当前正在生成的回复。配置解析失败时会继续使用旧配置。

### 为什么手机无法连接？

确认桌面应用仍在运行、移动访问处于启用状态，并使用设置页当前显示的 URL 和 token。Quick Tunnel 重启后地址可能变化。

### 为什么 HTML 中不能获得当前会话？

只有聊天 HtmlCard 有 runtime context。项目首页、自定义侧边面板和 Content Browser 中的 HTML 没有当前 \`sessionId\` 或 \`agentId\`。

### 为什么数据文件发生覆盖？

不要把增长型数组整体通过 \`data.set\` 写回。页面和 Agent 应共享 \`$manifest\` mutation，分别使用 \`spherse.data.mutate\` 和 \`mutate_data\`。

### Spherse 会把项目上传到云端吗？

项目和运行时元数据以本地文件为主。与模型 Provider、MCP Server、外部链接或移动端 tunnel 交互时，相关数据会发送到用户配置的外部服务；应根据服务条款和数据敏感性选择配置。
`}]},{dir:"spherse-create-ui-theme",files:[{relativePath:"SKILL.md",content:'---\nname: spherse-create-ui-theme\ndescription: 指导用户创建自定义 UI 主题，通过 .spherse/theme.css 覆盖 CSS 变量实现视觉定制\n---\n\n# 自定义 UI 主题\n\nSpherse 支持通过项目级 CSS 变量覆盖来自定义 UI 外观。在项目根目录创建 `.spherse/theme.css`，覆盖对应的 CSS 变量即可生效。\n\n所有 design token 统一使用 `--sp-*` 前缀（Spherse 自有命名空间）。只覆盖你想修改的变量，未覆盖的保持默认。\n\n## 可用变量\n\n所有变量都支持浅色和深色两套值（深色值由 OS `prefers-color-scheme` 驱动）。\n\n### 页面与容器\n\n| 变量 | 默认浅色 | 默认深色 | 用途 |\n|------|----------|----------|------|\n| `--sp-background` | `#fafafa` | `#171717` | 页面背景 |\n| `--sp-foreground` | `#171717` | `#fafafa` | 页面主文字色 |\n| `--sp-card` | `#ffffff` | `#262626` | 卡片/面板背景 |\n| `--sp-card-foreground` | `#171717` | `#fafafa` | 卡片内文字色 |\n\n### 弹出层\n\n| 变量 | 默认浅色 | 默认深色 | 用途 |\n|------|----------|----------|------|\n| `--sp-popover` | `#ffffff` | `#262626` | 弹窗/下拉菜单背景 |\n| `--sp-popover-foreground` | `#171717` | `#fafafa` | 弹窗内文字色 |\n\n### 交互元素\n\n| 变量 | 默认浅色 | 默认深色 | 用途 |\n|------|----------|----------|------|\n| `--sp-primary` | `#171717` | `#fafafa` | 主操作按钮背景、选中态 |\n| `--sp-primary-foreground` | `#fafafa` | `#171717` | 主操作按钮文字色 |\n| `--sp-secondary` | `#f5f5f5` | `#262626` | 次要按钮背景 |\n| `--sp-secondary-foreground` | `#171717` | `#fafafa` | 次要按钮文字色 |\n| `--sp-accent` | `#f5f5f5` | `#262626` | 悬停/选中背景 |\n| `--sp-accent-foreground` | `#171717` | `#fafafa` | 悬停/选中文字色 |\n\n### 文字层级\n\n| 变量 | 默认浅色 | 默认深色 | 用途 |\n|------|----------|----------|------|\n| `--sp-muted` | `#f5f5f5` | `#262626` | 弱化背景 |\n| `--sp-muted-foreground` | `#737373` | `#a3a3a3` | 次要/辅助文字色 |\n\n### 边框与输入\n\n| 变量 | 默认浅色 | 默认深色 | 用途 |\n|------|----------|----------|------|\n| `--sp-border` | `#e5e5e5` | `#404040` | 通用边框色 |\n| `--sp-input` | `#e5e5e5` | `#404040` | 输入框边框色 |\n| `--sp-ring` | `#a3a3a3` | `#737373` | 聚焦环色 |\n\n### 语义色\n\n| 变量 | 默认浅色 | 默认深色 | 用途 |\n|------|----------|----------|------|\n| `--sp-destructive` | `#dc2626` | `#f87171` | 危险/错误色 |\n| `--sp-success` | `#16a34a` | `#22c55e` | 成功/确认色 |\n| `--sp-success-foreground` | `#ffffff` | `#052e16` | 成功色上的文字色 |\n| `--sp-warning` | `#ea580c` | `#f97316` | 警告色 |\n| `--sp-warning-foreground` | `#ffffff` | `#1c1917` | 警告色上的文字色 |\n| `--sp-diff-added` | `#16a34a` | `#22c55e` | diff/文件查看器中新增内容 |\n\n### 字号\n\n| 变量 | 默认值 | 用途 |\n|------|--------|------|\n| `--sp-font-size-root` | `100%`（窄屏触控端 `112.5%`） | `html` 根字号基数，按比例缩放全站 `rem` 排版与间距 |\n| `--sp-text-3xs` | `0.625rem` | 极小标签 / 徽章 / 快捷键提示（`text-3xs`） |\n| `--sp-text-2xs` | `0.6875rem` | 辅助信息 / 时间戳 / 侧栏分组标题（`text-2xs`） |\n| `--sp-text-compact` | `0.8125rem` | 紧凑正文（`text-compact`、侧边面板列表 `--text-xs` 与全局 Toast 正文） |\n\n### 圆角\n\n| 变量 | 默认值 | 用途 |\n|------|--------|------|\n| `--sp-radius` | `0.5rem` | 全局圆角基数（Tailwind 的 `rounded-sm/md/lg/xl` 基于此派生） |\n\n### 滚动条\n\n应用内所有可滚动区域（聊天消息列表、文件树、内容浏览器、下拉菜单、对话框等）统一使用细滚动条，存在感弱，可在浅色/深色下自动适配。`size` 控制宽高，`thumb` / `thumb-hover` 是滑块常态与悬停色，`track` 是轨道背景（默认透明）。\n\n| 变量 | 默认浅色 | 默认深色 | 用途 |\n|------|----------|----------|------|\n| `--sp-scrollbar-size` | `10px` | `10px` | 滚动条宽度/高度 |\n| `--sp-scrollbar-thumb` | `rgba(115,115,115,0.4)` | `rgba(163,163,163,0.4)` | 滑块颜色（常态） |\n| `--sp-scrollbar-thumb-hover` | `rgba(115,115,115,0.65)` | `rgba(163,163,163,0.65)` | 滑块颜色（悬停） |\n| `--sp-scrollbar-track` | `transparent` | `transparent` | 轨道背景 |\n\n> 变量遵循 CSS 级联，因此可在**特定容器作用域**内覆盖，实现局部定制。例如只让聊天窗口的滚动条变色：\n>\n> ```css\n> /* .spherse/theme.css —— 仅聊天窗口滚动条变色 */\n> [data-chat-root] {\n>   --sp-scrollbar-thumb: rgba(201, 160, 74, 0.6);\n>   --sp-scrollbar-thumb-hover: rgba(201, 160, 74, 0.85);\n> }\n> ```\n>\n> 如需完全自定义滚动条（如不同方向不同样式、动画），直接在 `.spherse/theme.css` 中以更高优先级或相同特异性重写 `::-webkit-scrollbar` 系列伪元素规则即可（项目主题 CSS 在应用样式之后注入，相同特异性下胜出）。\n\n### 侧边栏\n\n| 变量 | 默认浅色 | 默认深色 | 用途 |\n|------|----------|----------|------|\n| `--sp-sidebar` | `#ffffff` | `#1f1f1f` | 侧边栏背景 |\n| `--sp-sidebar-foreground` | `#171717` | `#fafafa` | 侧边栏文字色 |\n| `--sp-sidebar-primary` | `#171717` | `#fafafa` | 侧边栏主要操作 |\n| `--sp-sidebar-primary-foreground` | `#fafafa` | `#171717` | 侧边栏主要操作文字 |\n| `--sp-sidebar-accent` | `#f5f5f5` | `#262626` | 侧边栏悬停/选中 |\n| `--sp-sidebar-accent-foreground` | `#171717` | `#fafafa` | 侧边栏悬停文字 |\n| `--sp-sidebar-border` | `#e5e5e5` | `#404040` | 侧边栏边框 |\n| `--sp-sidebar-ring` | `#a3a3a3` | `#737373` | 侧边栏聚焦环 |\n\n## 示例\n\n### 暖色调主题\n\n```css\n/* .spherse/theme.css */\n:root {\n  --sp-background: #faf8f5;\n  --sp-foreground: #3d2c1e;\n  --sp-primary: #8b5e34;\n  --sp-primary-foreground: #faf8f5;\n  --sp-accent: #f0e6d8;\n  --sp-accent-foreground: #3d2c1e;\n  --sp-muted: #f0e6d8;\n  --sp-muted-foreground: #8a7a68;\n  --sp-border: #e0d5c8;\n  --sp-card: #ffffff;\n  --sp-popover: #ffffff;\n}\n\n@media (prefers-color-scheme: dark) {\n  :root {\n    --sp-background: #1a1612;\n    --sp-foreground: #e8ddd0;\n    --sp-primary: #d4a574;\n    --sp-primary-foreground: #1a1612;\n    --sp-accent: #2d2418;\n    --sp-accent-foreground: #e8ddd0;\n    --sp-muted: #2d2418;\n    --sp-muted-foreground: #a0917e;\n    --sp-border: #3d3228;\n    --sp-card: #231e18;\n    --sp-popover: #231e18;\n  }\n}\n```\n\n### 增大圆角\n\n```css\n/* .spherse/theme.css */\n:root {\n  --sp-radius: 0.75rem;\n}\n```\n\n## 钩子与作用域\n\n- 共享交互组件使用 Base UI，不是 Radix。\n- 以语义 `data-*` 钩子和 `data-slot` 为样式入口，具体对象与状态见各节，可自由组合 CSS 定制外观。\n- Portal 浮层位于触发位置的 DOM 层级之外，用自身钩子定制；全局配色放在 `:root`，便于主布局与浮层共同继承。\n\n## 应用根容器 / 全局装饰\n\n`data-app-root` 是应用主布局的根容器，铺满视口（`100vh`，已 `position: relative` 且 `overflow: hidden`），包含项目面板、主内容区与内嵌聊天窗口。它适合用 `::before` / `::after` 叠加全局背景、噪点纹理、边角装饰等，但**不是所有可见 UI 的 DOM 共同祖先**：通过 Portal 渲染的对话框、菜单、提示与聊天浮窗等位于其外部，需用各自的钩子定制。\n\n| 钩子 | 作用对象 |\n|------|---------|\n| `data-app-root` | 应用主布局根容器（铺满视口，`position: relative`；不包含外部 Portal 浮层） |\n\n示例：\n\n```css\n/* .spherse/theme.css —— 整窗背景（渐变 / 本地图片，相对路径基于 .spherse/ 解析） */\n[data-app-root] {\n  background: radial-gradient(ellipse at 20% 50%, rgba(201, 160, 74, 0.06) 0%, transparent 50%),\n              linear-gradient(180deg, #0c0b12 0%, #11101a 100%);\n}\n\n/* 用 ::before 叠一层铺满窗口的装饰（纹理 / 噪点），默认位于内容之下 */\n[data-app-root]::before {\n  content: \'\';\n  position: absolute;\n  inset: 0;\n  background: url(\'https://example.com/noise.png\') repeat;\n  opacity: 0.04;\n  pointer-events: none;\n  z-index: 0;\n}\n\n/* 角落装饰：左上角的角标 / 印章 */\n[data-app-root]::after {\n  content: \'\';\n  position: absolute;\n  top: 12px;\n  inset-inline-start: 12px;\n  width: 64px;\n  height: 64px;\n  background: url(\'./assets/corner-mark.png\') no-repeat center / contain;\n  opacity: 0.5;\n  pointer-events: none;\n}\n\n/* 主布局内的固定装饰层（如水印），层级仍受祖先堆叠上下文约束 */\n[data-app-root] > .my-watermark {\n  position: fixed;\n  inset: 0;\n  z-index: 9999;\n  pointer-events: none;\n}\n```\n\n> - `[data-app-root]` 已是定位上下文，`::before` / `::after` 默认已被应用设为 `position: absolute; pointer-events: none`（相对整窗定位、不挡交互），因此**只需写装饰属性即可**，漏写也不会进入 flex 流导致整窗偏移；如需固定层（`position: fixed`）或可交互叠层（`pointer-events: auto`），显式覆盖即可。`overflow: hidden` 会自动裁剪超出窗口的部分。\n> - 装饰默认处于内容之下：内容区的背景多为半透明或 `--sp-background`，叠在最外层根容器上的装饰会从内容半透明处透出。若要让装饰**盖在内容之上**，给伪元素或固定层显式设较高的 `z-index` 并加 `pointer-events: none`，避免遮挡交互。\n> - 根容器内的高 `z-index` 不保证盖过外部 Portal 浮层；不要通过改变应用根的 `transform` / `filter` 等属性来假设所有浮层会一起定位或装饰。\n> - 本地图片用相对路径（`url(\'./assets/x.png\')` 基于项目 `.spherse/` 目录解析），或远程 URL（项目主题同样以 `<link>` 从 preview 路由载入，相对 `url()` 解析到项目文件）。\n\n## 侧边区域\n\n| 钩子 | 作用对象 |\n|------|---------|\n| `data-side-panel` | 桌面侧边区域，包含项目面板（含底部工具条） |\n| `data-side-panel-drawer` | 移动端侧边抽屉，包含项目面板（含底部工具条） |\n| `data-project-panel-footer` | 项目面板底部工具条（项目切换器 + pin/设置等图标按钮） |\n| `data-project-switcher` | 底部工具条（及 onboarding 右上角）的项目切换下拉触发按钮 |\n\n桌面容器与移动端抽屉是不同渲染分支，不是嵌套关系；抽屉遮罩是独立的兄弟元素，不在 `data-side-panel-drawer` 内。面板隐藏通过 `inert` 与位移处理，没有专用的 `data-open` / `data-pinned` 属性，定制时保留定位与收起动画。\n\n侧边区域内部各面板有自己的背景，修改外层背景不一定可见。\n\n## 项目切换菜单头像\n\n项目切换下拉菜单项内的项目头像暴露了语义钩子，可在项目级 `.spherse/theme.css` 中定制其外观（背景、边框、圆角、选中/未选中态等）。菜单默认收起，头像仅在菜单展开时存在于 DOM 中。\n\n| 钩子 | 作用对象 |\n|------|---------|\n| `data-project-avatar` | 项目头像根容器（含 fallback 字母） |\n| `[data-project-avatar][data-active]` | 当前选中项目的头像（`data-active` 仅在选中态存在） |\n\n示例：\n\n```css\n/* .spherse/theme.css —— 项目头像自定义背景与圆角 */\n[data-project-avatar] {\n  background: var(--sp-primary);\n  color: var(--sp-primary-foreground);\n  border-radius: 9999px;\n}\n\n/* 选中态加描边，未选中态降低透明度 */\n[data-project-avatar][data-active] {\n  outline: 2px solid var(--sp-primary);\n}\n[data-project-avatar]:not([data-active]) {\n  opacity: 0.4;\n}\n```\n\n> 头像默认选中态为 `opacity-100`、未选中态为 `opacity-30`，均通过 class 而非 inline style 控制，可被相同或更高特异性的主题规则覆盖。\n\n## 项目面板与内容浏览器\n\n除了聊天窗口，项目级 `.spherse/theme.css` 还可以定制项目面板和内容浏览器的背景与外观。\n\n| 钩子 | 作用对象 |\n|------|---------|\n| `data-project-panel` | 项目侧边面板（agent/session 列表 + 文件树的容器，默认 `--sp-sidebar` 背景） |\n| `data-content-browser` | 内容浏览器（文档/代码查看区根容器，包含 header 与内容滚动区） |\n| `data-content-browser-float-close` | 内容浏览器悬浮关闭按钮（仅在移动端窄屏浏览非编辑态 HTML 且关闭标签栏时渲染于右上角，区别于桌面浮窗的 `data-content-float-close`） |\n| `data-tab-bar` | 内容区标签栏（位于内容区左栏最上方，开启分窗时不跨越右侧分窗；用户可在设置中关闭；默认 `bg-muted/40` + 底边框） |\n| `data-tab-scroll` | 标签栏内可横向滚动的标签列表（首页标签 `[data-tab="welcome"]` 固定在它外面，不随横向滚动移动） |\n| `data-tab`（值为 `welcome` / `chat` / `file` / `browser`，活跃项带 `data-active="true"`） | 标签栏中的单个标签（活跃标签默认 `--sp-background` 背景） |\n| `data-tab-drop-indicator` | 拖拽排序时插入位置的竖线指示条（仅拖拽悬停时存在，默认 `--sp-primary` 色、贴标签起始边） |\n| `data-split-layout` | 内容区横向容器（包住左栏、分隔条与右侧分窗） |\n| `data-split-main` | 内容区左栏（标签栏 + 当前页面；无分窗时占满内容区） |\n| `data-split-divider` | 左右分窗之间的可拖拽分隔条（默认 1px `--sp-border`，拖动中带 `data-dragging`） |\n| `data-split-pane` | 右侧分窗（内部内容浏览器根仍为 `data-content-browser`，对 `[data-content-browser]` 的定制同样生效；可用 `[data-split-pane] [data-content-browser]` 单独定制分窗） |\n\n示例：\n\n```css\n/* .spherse/theme.css —— 项目面板背景图 */\n[data-project-panel] {\n  background: linear-gradient(180deg, #1a1a2e 0%, #16213e 100%);\n}\n\n/* 内容浏览器背景 */\n[data-content-browser] {\n  background: url(\'https://example.com/paper-texture.png\') repeat;\n}\n\n/* 标签栏与活跃标签 */\n[data-tab-bar] {\n  background: #16213e;\n}\n[data-tab][data-active="true"] {\n  background: #1a1a2e;\n  color: #f4d35e;\n}\n```\n\n > 项目面板内部使用 shadcn/ui sidebar 组件（`--sp-sidebar` 系列变量控制纯色背景）。设 `background` / `background-image` 可覆盖纯色实现图片/渐变背景。\n\n### 标签栏定制\n\n标签默认是直角矩形，仅靠右侧边框分隔；形状、间距、活跃态都可在 `.spherse/theme.css` 中改写。项目主题以无层（unlayered）CSS 注入，普通选择器即可覆盖应用内置的 Tailwind 样式，无需 `!important`。标签外层有一个 `display: contents` 的右键菜单包装元素（不产生盒、不影响布局），主题选择器请用后代选择器（如 `[data-tab-scroll] [data-tab]`），不要对标签用直接子选择器。\n\n```css\n/* 圆角「胶囊」标签 + 活跃态渐变与下划线 */\n[data-tab-bar] {\n  padding: 4px 6px 0;\n  border-bottom: none;\n}\n[data-tab-scroll] {\n  gap: 4px;\n}\n[data-tab] {\n  border: none;\n  border-radius: 8px 8px 0 0;\n}\n[data-tab][data-active="true"] {\n  background: linear-gradient(180deg, #ffffff, #f3e8ff);\n  box-shadow: inset 0 -2px 0 #a855f7;\n}\n[data-tab]::after {\n  content: "";\n  position: absolute;\n  inset: auto 8px 0;\n  height: 2px;\n  border-radius: 1px;\n  background: transparent;\n  transition: background 0.2s;\n}\n[data-tab]:hover::after { background: #d8b4fe; }\n\n/* 按类别区分颜色 */\n[data-tab="chat"] { color: #2563eb; }\n[data-tab="file"] { color: #059669; }\n\n/* 拖拽指示条 */\n[data-tab-drop-indicator] { width: 3px; border-radius: 2px; background: #a855f7; }\n```\n\n注意事项：\n\n- **纵向会被裁剪**：标签栏固定高度（约 36px）且纵向 `overflow: hidden`（`data-tab-scroll` 内横向可滚动）。向外的投影、`transform: translateY` 上浮等超出标签栏上下边界的效果会被裁掉——优先用 inset 阴影、内边距；确需外溢时同时覆盖 `[data-tab-bar]` 的 `height` / `padding`\n- **标签间距加在滚动容器上**：`[data-tab-bar]` 的 `gap` 只作用于首页标签与 `[data-tab-scroll]` 之间，各内容标签的间距需对 `[data-tab-scroll]` 设置\n- **伪元素可自由使用**：`[data-tab]` 自身是定位上下文（`position: relative`），`::before` / `::after` 均未被占用，装饰伪元素记得写 `position: absolute`，避免挤压标签内容\n- **标签内部元素无专属钩子**：文字按钮与关闭按钮暂未暴露 `data-*` 钩子，如需微调只能用 `[data-tab] > button` 之类的结构选择器，应用更新时可能失效，尽量只在 `[data-tab]` 层定制\n- **首页标签**：`[data-tab="welcome"]` 固定在首位且无关闭按钮，位于 `[data-tab-scroll]` 外、横向滚动时常驻可见，可用该选择器单独设计\n- 标签栏在聊天窗口之外，**agent 主题不影响它**，只能在项目级 `.spherse/theme.css` 定制\n\n## 设置页签（Tabs）\n\n设置与 Agent 编辑表单使用共享 Tabs 组件，与上文文档/会话标签栏的 `[data-tab]` 不是同一套钩子。\n\n| 选择器 | 作用对象 |\n|--------|---------|\n| `[data-slot="tabs"]` | 页签组根容器 |\n| `[data-slot="tabs-list"]` | 页签按钮列表 |\n| `[data-slot="tabs-trigger"]` | 单个页签按钮 |\n| `[data-slot="tabs-trigger"][data-active]` | 当前选中的页签按钮 |\n| `[data-slot="tabs-content"]` | 页签内容面板 |\n\n选中态使用 `[data-active]`，不是 `[data-active="true"]` 或 `[data-state="active"]`。列表的 `data-variant="line"` 变体使用按钮的 `::after` 作为指示线，定制伪元素时避免覆盖它。\n\n## 对话框（Dialog）\n\n使用共享 Dialog 组件的对话框通过 `data-slot` 暴露样式入口，没有额外的 `data-dialog-*` 钩子。可在项目级 `.spherse/theme.css` 中用以下选择器统一定制：\n\n| 选择器 | 作用对象 |\n|--------|---------|\n| `[data-slot="dialog-content"]` | 弹窗主体。定制 background、text color、border-radius、box-shadow |\n| `[data-slot="dialog-overlay"]` | 背景遮罩。定制 background、backdrop-filter |\n| `[data-slot="dialog-header"]` | 头部。定制间距与布局 |\n| `[data-slot="dialog-title"]` | 标题。定制字体与颜色 |\n| `[data-slot="dialog-description"]` | 描述文字。定制字体与颜色 |\n| `[data-slot="dialog-footer"]` | 底部操作区。定制间距与布局 |\n| `[data-slot="dialog-close"]` | 关闭按钮。定制图标颜色、hover 态 |\n| `[data-slot="dialog-trigger"]` | 使用 DialogTrigger 的打开弹窗触发元素 |\n\n弹窗主体默认使用 `--sp-popover` / `--sp-popover-foreground` 配色（见「弹出层」变量表）。这些选择器会匹配所有使用对应组件的对话框，不仅是主题设置弹窗。\n\nDialog 的主体与遮罩通过 Portal 渲染，不保留触发位置的 DOM 祖先关系。请直接使用上述选择器，不要依赖 `[data-chat-root]` 或触发按钮所在面板作为祖先；遮罩也不在 `[data-slot="dialog-content"]` 内，需单独选择。\n\n## 确认弹窗（AlertDialog）\n\n删除确认等使用独立的 AlertDialog 组件，`dialog-*` 选择器不会匹配它。\n\n| 选择器 | 作用对象 |\n|--------|---------|\n| `[data-slot="alert-dialog-content"]` | 确认弹窗主体 |\n| `[data-slot="alert-dialog-overlay"]` | 背景遮罩 |\n| `[data-slot="alert-dialog-header"]` | 头部 |\n| `[data-slot="alert-dialog-title"]` | 标题 |\n| `[data-slot="alert-dialog-description"]` | 描述文字 |\n| `[data-slot="alert-dialog-footer"]` | 底部操作区 |\n| `[data-slot="alert-dialog-action"]` | 确认按钮 |\n| `[data-slot="alert-dialog-cancel"]` | 取消按钮 |\n\n主体默认使用 `--sp-popover` / `--sp-popover-foreground`，并带有 `data-size="default"` 或 `data-size="sm"`。主体与遮罩通过 Portal 渲染，遮罩不在主体内部，需单独选择。\n\n## 提示与气泡（Tooltip / Popover）\n\n| 选择器 | 作用对象 |\n|--------|---------|\n| `[data-slot="tooltip-trigger"]` | Tooltip 提示的触发元素 |\n| `[data-slot="tooltip-content"]` | Tooltip 提示内容 |\n| `[data-slot="popover-trigger"]` | Popover 气泡的触发元素，不一定是按钮 |\n| `[data-slot="popover-content"]` | Popover 气泡内容，如 Agent 编辑中的文件建议列表 |\n| `[data-text-selection-toolbar]` | 文档划词后的快捷工具条（复制 / 发起会话） |\n| `[data-text-selection-popover]` | 文档划词后的发起会话浮层 |\n\n两类共享组件都通过 Portal 渲染；开关状态用 `[data-open]` / `[data-closed]`，方向可用 `[data-side="top"]` 等属性，触发元素打开时带 `[data-popup-open]`。不要使用 `data-state="delayed-open"` 等其他组件库的状态约定。划词工具条与发起会话浮层同样经 Portal 渲染到 `document.body`（不要依赖 `[data-app-root]` 或 `[data-content-browser]` 作为祖先），且无 `[data-open]` / `[data-side]` 属性。\n\nPopover 与划词浮层默认使用 `--sp-popover` / `--sp-popover-foreground`；Tooltip 则使用 `--sp-foreground` 背景与 `--sp-background` 文字（箭头无专用 `data-slot`，只改内容背景不会同步改箭头色）。原生 `title` 提示不可通过 CSS 定制；保留浮层定位所需的尺寸约束与 `--anchor-width` 等变量。\n\n## 菜单（DropdownMenu / ContextMenu）\n\n项目切换菜单、文件树/会话/标签栏/浮窗右键菜单、Skill 与调试菜单均使用 Base UI Menu / ContextMenu，通过 Portal 渲染到 `document.body`（**不要依赖 `[data-app-root]` 或 `[data-project-panel]` 作为祖先**）。\n\n| 选择器 | 作用对象 |\n|--------|---------|\n| `[data-slot="dropdown-menu-content"]` / `[data-slot="dropdown-menu-sub-content"]` | 下拉菜单主体与二级子菜单（二者 `data-slot` 不同，统一定制需同时选中） |\n| `[data-slot="context-menu-content"]` / `[data-slot="context-menu-sub-content"]` | 右键菜单主体与二级子菜单 |\n| `[data-slot="dropdown-menu-item"]` / `[data-slot="context-menu-item"]` | 菜单项（危险项带 `[data-variant="destructive"]`） |\n| `[data-slot="dropdown-menu-sub-trigger"]` / `[data-slot="context-menu-sub-trigger"]` | 子菜单触发项（展开时带 `[data-popup-open]`） |\n| `[data-slot="dropdown-menu-label"]` / `[data-slot="context-menu-label"]` | 分组标题 |\n| `[data-slot="dropdown-menu-separator"]` / `[data-slot="context-menu-separator"]` | 分隔线 |\n| `[data-slot="dropdown-menu-shortcut"]` / `[data-slot="context-menu-shortcut"]` | 快捷键提示 |\n| `[data-slot="dropdown-menu-checkbox-item"]` / `[data-slot="dropdown-menu-radio-item"]`（`context-menu-*` 同理） | 勾选 / 单选菜单项（状态用 `[data-checked]` / `[data-unchecked]`） |\n\n菜单默认使用 `--sp-popover` / `--sp-popover-foreground`，外框描边为 `ring-foreground/10`（非 `--sp-border`，若需改边框请显式覆写 `box-shadow` 或 `border`），悬停/键盘聚焦使用 `--sp-accent` / `--sp-accent-foreground`。Base UI 状态属性：`[data-open]` / `[data-closed]`、`[data-side="..."]`、`[data-highlighted]`、`[data-disabled]`、`[data-popup-open]`。\n\n## 下拉选择器（Select / Combobox / NativeSelect）\n\n| 选择器 | 作用对象 |\n|--------|---------|\n| `[data-slot="select-trigger"]` / `[data-slot="select-content"]` / `[data-slot="select-item"]` | Base UI Select 触发器、弹层与选项 |\n| `[data-slot="combobox-trigger"]` / `[data-slot="combobox-content"]` / `[data-slot="combobox-input"]` / `[data-slot="combobox-item"]` | 模型选择 Combobox 触发器、弹层、搜索框与选项 |\n| `[data-slot="native-select"]` | 原生 `<select>` 触发框（系统下拉列表受浏览器限制） |\n\nSelect / Combobox 弹层同样通过 Portal 渲染、默认使用 `--sp-popover` / `--sp-popover-foreground` 与 `ring-foreground/10`，选项状态使用 `[data-highlighted]`、`[data-selected]`、`[data-disabled]`。\n\n## 搜索入口\n\n| 钩子 | 作用对象 |\n|------|---------|\n| `data-global-search-dialog` | 全局搜索弹窗主体，可单独定制而不影响其他 Dialog |\n| `data-content-findbar` | 文档内查找工具栏，可定制背景、边框与间距 |\n\n`data-global-search-dialog` 与 `data-slot="dialog-content"` 位于同一元素，不是祖先与后代。它遵循 Dialog 的 Portal 规则，遮罩没有此钩子；搜索结果目前没有专用的选中态主题钩子，不要把内部 `data-search-index` 当作选中状态。\n\n查找工具栏仅在支持查找的内容视图打开查找时出现，位于内容滚动区上方、`data-content-doc` 之外。可用 `[data-content-browser] [data-content-findbar]` 限定作用域；它只控制工具栏，不控制正文中的匹配高亮。\n\n## 浮窗内容浏览器\n\n从文件树右键「浮窗」打开的浮动内容窗口暴露了 `data-content-float-*` 钩子，可在 `.spherse/theme.css` 中定制窗口外观。\n\n可用钩子：\n\n| 钩子 | 作用对象 |\n|------|---------|\n| `data-content-float-root` | 浮窗根容器（`position: fixed`）。定制 border、border-radius、box-shadow、background、backdrop-filter |\n| `data-content-float-titlebar` | 标题栏（文件名 + 关闭按钮）。定制 background、text color、padding |\n| `data-content-float-close` | 关闭按钮。定制图标颜色、hover 态 |\n\n示例：\n\n```css\n/* .spherse/theme.css —— 浮窗内容浏览器样式 */\n[data-content-float-root] {\n  border-radius: 12px;\n  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.3);\n}\n[data-content-float-root] [data-content-float-titlebar] {\n  background: var(--sp-muted);\n}\n[data-content-float-root] [data-content-float-close]:hover {\n  background: var(--sp-destructive);\n  color: white;\n}\n```\n\n## 浮窗简易浏览器\n\n点击 localhost 链接（或在地址栏输入本地地址）打开的浮动简易浏览器窗口暴露了 `data-browser-float-*` 钩子，可在 `.spherse/theme.css` 中定制窗口外观（页签与浮窗共用同一套钩子）。\n\n可用钩子：\n\n| 钩子 | 作用对象 |\n|------|---------|\n| `data-browser-float-root` | 浮窗根容器（`position: fixed`）。定制 border、border-radius、box-shadow、background、backdrop-filter |\n| `data-browser-float-titlebar` | 标题栏（地址 + 工具栏按钮）。定制 background、text color、padding |\n| `data-browser-float-close` | 关闭按钮。定制图标颜色、hover 态 |\n\n示例：\n\n```css\n/* .spherse/theme.css —— 浮窗简易浏览器样式 */\n[data-browser-float-root] {\n  border-radius: 12px;\n  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.3);\n}\n[data-browser-float-root] [data-browser-float-titlebar] {\n  background: var(--sp-muted);\n}\n[data-browser-float-root] [data-browser-float-close]:hover {\n  background: var(--sp-destructive);\n  color: white;\n}\n```\n\n## 聊天浮窗\n\n聊天浮窗暴露了 `data-chat-float-*` 钩子，可在项目级 `.spherse/theme.css` 中统一定制所有聊天浮窗的外框、标题栏与关闭按钮。\n\n| 钩子 | 作用对象 |\n|------|---------|\n| `data-chat-float-root` | 浮窗根容器（`position: fixed`）。定制 border、border-radius、box-shadow、background、backdrop-filter |\n| `data-chat-float-titlebar` | 可拖动标题栏。定制 background、text color、padding |\n| `data-chat-float-close` | 关闭按钮。定制图标颜色、hover 态 |\n\n浮窗内的聊天内容位于 `[data-chat-root]` 中，但外框、标题栏与关闭按钮在它之外。因此浮窗外观规则必须在文件**顶层**以 `[data-chat-float-root]` 为作用域，不要嵌套在 `[data-chat-root]` 内。\n\n聊天内容的全局默认样式见下一节；agent 主题中的浮窗写法见 `spherse-create-agent-chat-theme` skill 的「浮动窗口（Floating Chat）」章节。\n\n## 全局聊天窗口默认样式\n\n`.spherse/theme.css` 除了覆盖 UI 变量，还可以用**原生 CSS nesting** 定义全局聊天窗口的默认样式。把规则包裹在 `[data-chat-root] { ... }` 内，它会作用于**所有** agent 的聊天窗口（inline 与 floating 都生效），作为单 agent 主题覆盖之前的全局默认。\n\n```css\n/* .spherse/theme.css —— 项目级全局 chat 默认样式（作用于所有 agent 的聊天窗口） */\n[data-chat-root] {\n  [data-chat-bubble] { border-radius: 8px; }\n  [data-md-code] { background: #1a1a2e; }\n}\n```\n\n> 单个 agent 想覆盖这些默认样式时，在 `agents/{agent-slug}/theme.css` 里写更高优先级或相同特异性的规则即可覆盖（agent theme 在 DOM 中更靠后注入，相同特异性下胜出）。`[data-chat-root]` 已内置 `position: relative; overflow: hidden` 与 CSS 命名容器 `chat`（`560px` 断点，浮窗与窄分栏自动进入窄容器布局），其 `::before`/`::after` 默认 `position: absolute; pointer-events: none`。详见 `spherse-create-agent-chat-theme` skill。\n\n## 文档视图 Markdown 样式\n\n文档视图（content browser 的文档渲染区）暴露了 `data-*` 钩子，可在 `.spherse/theme.css` 中定制其 markdown 元素外观。\n\n可用钩子：\n\n| 钩子 | 作用对象 |\n|------|---------|\n| `data-content-doc` | 文档视图容器（外层包裹） |\n| `data-md-code` | 代码块（`<pre>`） |\n| `data-md-code-inline` | 行内代码（`<code>`） |\n| `data-md-quote` | 引用块（`<blockquote>`） |\n| `data-md-img` | Markdown 图片（`<img>`） |\n\n示例：\n\n```css\n/* .spherse/theme.css —— 文档视图 markdown 样式 */\n[data-content-doc] [data-md-code] { border-radius: 6px; }\n[data-content-doc] [data-md-quote] { border-color: #ccc; }\n```\n\n> `data-md-code` / `data-md-quote` 这组钩子同时存在于聊天窗口与文档视图，作用域由父选择器显式表达：用 `[data-content-doc]` 限定到文档视图；用 `[data-chat-root]` 限定到聊天（见上文「全局聊天窗口默认样式」）。\n\n## 全局 Toast\n\n全局 toast（`sonner` 渲染的右下角通知）在应用侧暴露了一个语义入口 `data-toast-root`，作为项目级主题定制 toast 外观的稳定锚点。该容器包裹 sonner 的 `position: fixed` 视口层（所有 toast 的定位层），用 `display: contents` 修饰，不参与应用布局。\n\n| 钩子 | 作用对象 |\n|------|---------|\n| `data-toast-root` | 全局 toast 视口容器（包裹 sonner 的 `<ol data-sonner-toaster>`，本身 `position: fixed`） |\n\ntoast 内部各部分由 sonner 渲染，暴露的是库自有的稳定 `data-*` 属性，用 `[data-toast-root]` 作前缀做后代选择器即可精准定制：\n\n| 子目标选择器 | 作用对象 |\n|------|---------|\n| `[data-toast-root] [data-sonner-toast][data-styled="true"]` | 单条默认样式 toast（`<li>`；覆盖 `padding` / `font-size` / `gap` 及其内 `[data-description]` / `[data-icon]` / `[data-button]` 时建议带上 `[data-styled="true"]` 以匹配内置特异性） |\n| `[data-toast-root] [data-type="success"]` | success 类型变体（`error`/`warning`/`info`/`loading` 同理） |\n| `[data-toast-root] [data-title]` | toast 标题文本 |\n| `[data-toast-root] [data-description]` | toast 描述文本 |\n| `[data-toast-root] [data-close-button]` | 关闭按钮 |\n| `[data-toast-root] [data-content]` | 标题+描述的内容包裹 |\n| `[data-toast-root] [data-y-position]` / `[data-x-position]` | 按屏幕位置区分（如顶部/底部、左/右） |\n\n## 注意事项\n\n- 只覆盖你想修改的变量，其余保持默认\n- 变量名必须与上表一致，不支持自定义变量名\n- 深色模式值放在 `@media (prefers-color-scheme: dark)` 内的 `:root` 中\n- 移动端窄屏触控设备（`@media (max-width: 767px) and (pointer: coarse)`）下 `--sp-font-size-root` 默认为 `112.5%`（`1rem = 18px`），自定义字号与间距优先使用 `rem` 或覆写 `--sp-font-size-root` / `--sp-text-*` 以保持等比缩放\n- 修改后刷新页面即可生效，无需重启应用\n'}]},{dir:"spherse-create-agent-chat-theme",files:[{relativePath:"SKILL.md",content:'---\nname: spherse-create-agent-chat-theme\ndescription: Use when creating or editing an agent-level Spherse chat window theme.css for custom chat backgrounds, headers, message bubbles, avatars, composer inputs, markdown blocks, or placeholder text.\n---\n\n# Agent Chat Theme\n\nAgent chat themes live in the agent directory as `theme.css` (`.spherse/agents/{agent-slug}/theme.css`).\n\n## 写法：原生 CSS Nesting\n\n用**原生 CSS nesting** 编写，最外层包裹 `[data-chat-root] { ... }`，所有规则嵌套其中。Electron 渲染进程跑在现代 Chromium 上（Chrome 112+ 起原生支持 CSS nesting）。主题以 `<link rel="stylesheet">` 从项目 preview 路由载入（与项目级主题一致），**不做任何转换**。\n\n```css\n[data-chat-root] {\n  /* 根级变量 */\n  --sp-background: #0c0b12;\n\n  /* 嵌套选择器——自动作用域到 chat 内 */\n  [data-chat-header] { border-bottom: 1px solid #2a2932; }\n  [data-chat-bubble] { border-radius: 12px; }\n}\n```\n\n不要把根级变量 / 背景声明写在最外层之外。它们必须落在 `[data-chat-root] { ... }` 内，才能作用于聊天窗口。\n\n## 层叠关系\n\n聊天主题遵循三级层叠（低 → 高优先级）：\n\n1. **App defaults**（`styles.css`）— 内置 `:root` / `--sp-*` 变量\n2. **Project theme**（`.spherse/theme.css`，通过 `document.head` 的 `<link>` 注入）— 可覆盖 UI 变量，也可写 `[data-chat-root] { ... }` 块，作为**所有** chat 窗口的全局默认样式\n3. **Agent theme**（本文件，chat 容器内后载入的 `<link>`）— 相同特异性下覆盖 project theme 的 chat 规则\n\n优先级原理：agent theme 的 `<link>` 渲染在 chat 容器内，DOM 顺序上比 project theme 的 `<link>`（位于 `document.head`）更靠后。CSS 层叠规则下，相同特异性的规则后者胜出，因此 agent theme 自然覆盖 project theme 的 chat 规则。\n\n> 想给所有 agent 设统一聊天默认样式，优先写进项目级 `.spherse/theme.css` 的 `[data-chat-root] { ... }` 块；单个 agent 覆盖默认值，写在本文件里。\n\n## 选择器速查\n\n| 目标 | 选择器 |\n|------|--------|\n| Chat 根级颜色变量 | 在 `[data-chat-root] { ... }` 内声明 `--sp-*` 变量 |\n| Chat 根级渐变/图片背景 | 在 `[data-chat-root] { ... }` 内写 `background:` / `background-image:` |\n| Header | `[data-chat-header]` |\n| Header 快捷链接按钮 | `[data-chat-quick-links]`（按钮行）/ `[data-chat-quick-links] button`（单个按钮） |\n| 移动端快捷链接滑出面板 | `[data-chat-quick-link-panel]` |\n| 消息外层行 | `[data-chat-message][data-role="user"]` 或 `[data-role="assistant"]` |\n| 消息气泡 | `[data-chat-bubble]` |\n| 思考过程折叠块 | `[data-chat-thought]`（turn 级「思考过程」折叠块：无卡片工具调用收于块内折叠区，位于文本气泡之前） |\n| 卡片组容器 | `[data-chat-cards]`（html/image/command 等卡片，按所属消息时序与气泡交错） |\n| Trigger 对话轮折叠摘要条 | `[data-chat-turn-collapse]` |\n| 助手头像 | `[data-chat-message][data-role="assistant"]::before` |\n| Composer 外层 | `[data-chat-composer]`（窄容器 `<560px` 下为透明容器，勿直接设 background/border-top） |\n| 输入框外框 | `[data-chat-composer-input]`（窄容器下为带阴影的圆角胶囊卡片，输入区背景/边框写这里） |\n| 文本输入区文字 | `[data-chat-composer] textarea` |\n| Placeholder | `[data-chat-composer] textarea::placeholder` |\n| 代码块 | `[data-md-code]` |\n| 行内代码 | `[data-md-code-inline]` |\n| 引用块 | `[data-md-quote]` |\n\n> **滚动条**：在 `[data-chat-root] { ... }` 内覆盖 `--sp-scrollbar-*` 变量（`--sp-scrollbar-thumb` / `--sp-scrollbar-thumb-hover` / `--sp-scrollbar-size` / `--sp-scrollbar-track`）即可只改变聊天窗口的滚动条外观；变量与默认值详见 `spherse-create-ui-theme` skill 的「滚动条」一节。agent theme 的 `<link>` 在 DOM 中比 project theme 更靠后，相同特异性下自然覆盖项目级滚动条设置。\n\n## 完整选择器参考\n\n所有可用 `data-*` 钩子（嵌套在 `[data-chat-root] { ... }` 内使用）：\n\n| 钩子 | 作用对象 |\n|------|---------|\n| `data-chat-root` | 聊天窗口根容器（最外层包裹，`position: relative; overflow: hidden; container: chat / inline-size`；`::before`/`::after` 默认 `position: absolute; pointer-events: none`） |\n| `data-chat-header` | 顶部 header |\n| `data-chat-quick-links` | Header 快捷链接按钮行 |\n| `data-chat-quick-link-panel` | 移动端快捷链接滑出面板 |\n| `data-chat-messages` | 消息列表滚动区（内部含 `max-w-4xl` 居中阅读列 wrapper，调消息间距请选 `[data-chat-messages] > div`） |\n| `data-chat-message` + `data-role="user"`/`"assistant"` | 单条消息外层 |\n| `data-chat-bubble` | 消息气泡（内容容器） |\n| `data-chat-thought` | turn 级「思考过程」折叠块（无卡片工具调用） |\n| `data-chat-cards` | 卡片组容器（按所属消息时序与气泡交错） |\n| `data-chat-turn-collapse` | Trigger 对话轮折叠摘要条（按钮） |\n| `data-chat-composer` | 输入区外层（宽容器 `≥560px` 贴底通栏，窄容器 `<560px` 透明容器） |\n| `data-chat-composer-input` | 输入框外框（窄容器 `<560px` 为带阴影的圆角胶囊卡片，宽容器对齐 `max-w-4xl` 居中） |\n| `data-chat-float-root` | 浮动窗根容器 |\n| `data-chat-float-titlebar` | 浮动窗标题栏 |\n| `data-chat-float-close` | 浮动窗关闭按钮 |\n| `data-md-code` | 代码块（`<pre>`） |\n| `data-md-code-inline` | 行内代码（`<code>`） |\n| `data-md-quote` | 引用块（`<blockquote>`） |\n| `data-md-img` | Markdown 图片（`<img>`） |\n\n> 以上钩子均在聊天窗口 DOM 内，可嵌套在 `[data-chat-root] { ... }` 中定制。\n>\n> 其它可主题化区域（项目面板 `data-project-panel`、内容浏览器 `data-content-browser`、文档视图容器 `data-content-doc`）在聊天窗口 DOM 之外，**不受 agent theme 影响**，请在项目级 `.spherse/theme.css` 中定制，详见 `spherse-create-ui-theme` skill。\n\n## 头像\n\n助手头像用 `[data-chat-message][data-role="assistant"]::before` 实现（`content` 占位 + `background` 画图）。注意：消息外层行 `[data-chat-message]` 是 **flex 布局**（`flex items-start`），`::before` 作为第一个 flex item 默认停在气泡**左上角**。\n\n尖角在左下角（如 `border-radius: 18px 18px 18px 4px`）时，给头像加 `align-self: flex-end` 与尖角对齐；在左上角则保持默认：\n\n```css\n[data-chat-message][data-role="assistant"]::before {\n  /* ...尺寸、圆角、背景... */\n  align-self: flex-end;\n}\n```\n\n## 容器布局与 Composer（窄容器适配）\n\n`[data-chat-root]` 建立了 CSS 命名容器 `chat`（`container-type: inline-size`，自带 `position: relative; overflow: hidden`，其 `::before`/`::after` 默认 `position: absolute; pointer-events: none`，可直接叠聊天区纹理/装饰而不会挤压 flex 布局）。聊天布局按**容器自身宽度 `560px`**（而非视口宽度）切换，浮动聊天窗、窄分栏与移动端均自动进入窄容器布局：\n\n- **宽容器（`≥560px`）**：消息列与输入框内核按 `max-w-4xl`（`896px`）居中，`[data-chat-composer]` 是贴底通栏（背景 + 上边框），`[data-chat-composer-input]` 是其中的输入框外框，附件与发送按钮位于输入框下方一行。\n- **窄容器（`<560px`）**：`[data-chat-composer]` 是**透明 padding 容器**（无背景、无边框、含安全区留白），`[data-chat-composer-input]` 变为带阴影的圆角胶囊卡片，附件与发送按钮与输入框同行，整体更扁。\n- **消息操作栏与时间**：全宽度统一常驻于气泡 / 卡片下方（流式期间保留等高占位），避免流式结束时侧边操作区出现导致气泡宽度跳变。\n\n因此定制输入区背景/边框/圆角时**写在 `[data-chat-composer-input]` 上**，宽/窄两种布局下都正确；对 `[data-chat-composer]` 设置 `background` / `border-top` 只适合宽容器通栏效果，确需时请包裹 `@container chat (min-width: 560px)`，避免在浮窗或窄分栏中把透明容器染成实心条。消息列表 `[data-chat-messages]` 保持通栏承载滚动条，内部有一层 `max-w-4xl` 居中阅读列 wrapper；若需调整消息间 `gap`，应作用于 `[data-chat-messages] > div`。\n\n## 引用图片与字体\n\n主题以 `<link>` 从项目 preview 路由载入，CSS 中相对 `url()` 的解析基址为 agent 目录 `.spherse/agents/{agent-slug}/`。因此本地图片、字体等资源可以用相对路径正常引用。\n\n- **素材放在 agent 的 assets 目录**：推荐把图片/字体放进 `.spherse/agents/{agent-slug}/assets/`（该目录对你开放读写），theme.css 用相对路径引用：\n  ```css\n  [data-chat-root] {\n    background-image: url(./assets/bg.png);\n  }\n  ```\n  注意 agent 目录根下的其它未归类文件（如直接放 `bg.png` 在 agent 目录）你无法写入；SVG 等文本素材可直接 `write_file` 创建，PNG/JPG 等二进制文件你无法直接生成，需要用户手动放入。\n- **引用项目内其它位置的文件**：用 `../` 逐级跳出 agent 目录（`../` 到 `.spherse/agents/`，`../../` 到 `.spherse/`，`../../../` 到项目根）：\n  ```css\n  [data-chat-root] {\n    background-image: url(../../../assets/welcome.png);   /* 项目根 assets/ 下 */\n  }\n  ```\n- **远程 URL**：`url(https://example.com/texture.png)` 照常工作，不受影响。\n- **字体**：`@font-face` 中的 `src: url(...)` 同样按上述规则解析。\n\n> 不要使用从项目根开始的绝对路径（如 `url(/assets/x.png)`）——它不会解析到项目文件。始终用相对路径（`./`、`../`）或完整远程 URL。\n\n## 示例\n\n```css\n[data-chat-root] {\n  --sp-background: #0c0b12;\n  --sp-foreground: #e2ddd4;\n  --sp-primary: #c9a04a;\n  --sp-primary-foreground: #0c0b12;\n  --sp-card: rgba(18, 17, 28, 0.88);\n  --sp-card-foreground: #e2ddd4;\n  --sp-border: rgba(201, 160, 74, 0.12);\n  --sp-muted-foreground: #7a7a8a;\n  --sp-input: rgba(93, 169, 179, 0.2);\n  --sp-ring: rgba(201, 160, 74, 0.4);\n\n  /* 聊天窗口根级背景（渐变/图片直接写在根块内） */\n  background: radial-gradient(ellipse at 20% 50%, rgba(201, 160, 74, 0.04) 0%, transparent 50%), linear-gradient(180deg, #0c0b12 0%, #11101a 50%, #0e0d16 100%);\n\n  [data-chat-header] {\n    color: #e2ddd4;\n    background: rgba(12, 11, 18, 0.92);\n    border-color: rgba(201, 160, 74, 0.12);\n  }\n\n  [data-chat-message][data-role="assistant"] {\n    position: relative;\n  }\n\n  [data-chat-message][data-role="assistant"]::before {\n    content: \'\';\n    display: block;\n    width: 36px;\n    height: 36px;\n    margin-right: 8px;\n    flex-shrink: 0;\n    /* 气泡尖角在左下角（border-radius: 18px 18px 18px 4px），头像沉底对齐尖角 */\n    align-self: flex-end;\n    border-radius: 50%;\n    background: radial-gradient(circle at 40% 35%, #e2c87a 0%, #c9a04a 40%, #8a6a2a 100%);\n    box-shadow: 0 0 12px rgba(201, 160, 74, 0.3), inset 0 -2px 4px rgba(0, 0, 0, 0.3);\n  }\n\n  [data-chat-message][data-role="user"] [data-chat-bubble] {\n    color: #0c0b12;\n    background: linear-gradient(135deg, #c9a04a 0%, #b8893a 100%);\n    border-radius: 18px 18px 4px 18px;\n  }\n\n  [data-chat-message][data-role="assistant"] [data-chat-bubble] {\n    color: #e2ddd4;\n    background: rgba(24, 23, 36, 0.9);\n    border: 1px solid rgba(201, 160, 74, 0.08);\n    border-radius: 18px 18px 18px 4px;\n  }\n\n  [data-chat-composer-input] {\n    background: rgba(255, 255, 255, 0.03);\n    border-color: rgba(201, 160, 74, 0.08);\n  }\n\n  [data-chat-composer] textarea {\n    color: #e2ddd4;\n  }\n\n  [data-chat-composer] textarea::placeholder {\n    color: #7a7a8a;\n  }\n\n  [data-md-code] {\n    background: rgba(0, 0, 0, 0.3);\n    border: 1px solid rgba(93, 169, 179, 0.15);\n    border-radius: 8px;\n  }\n\n  [data-md-quote] {\n    border-left: 3px solid rgba(201, 160, 74, 0.4);\n    background: rgba(201, 160, 74, 0.04);\n    border-radius: 0 8px 8px 0;\n    padding: 8px 16px;\n  }\n}\n```\n\n## 暗色适配\n\n在 `[data-chat-root] { ... }` 内嵌套 `@media (prefers-color-scheme: dark) { ... }`，浏览器原生处理嵌套 at-rule，dark mode 自动跟随 OS 切换，且作用域天然限定在 chat 内，不污染全局。\n\n```css\n[data-chat-root] {\n  /* light 值 */\n  --sp-background: #f5f5f5;\n  --sp-foreground: #171717;\n\n  /* dark mode — 自动跟随 OS 偏好 */\n  @media (prefers-color-scheme: dark) {\n    --sp-background: #1a1a2e;\n    --sp-foreground: #e8e8e8;\n    [data-chat-bubble] { border-color: #333; }\n  }\n}\n```\n\n> 一份 `theme.css` 可以同时定义 light + dark 调色板，无需为暗色单独建文件。\n\n## 浮动窗口（Floating Chat）\n\n同一份 `theme.css` 同时覆盖 inline 与 floating chat：`[data-chat-root]` 块作用于两者（floating 模式下 `data-chat-root` 嵌套在 `data-chat-float-root` 内）。若需单独定制浮动窗的 chrome，在文件**顶层**再加一个 `[data-chat-float-root] { ... }` 块（不要嵌套在 `[data-chat-root]` 内）。\n\n| 选择器 | 说明 |\n|--------|------|\n| `[data-chat-float-root]` | 浮动窗口容器。定制 border、border-radius、box-shadow、background、backdrop-filter |\n| `[data-chat-float-titlebar]` | 标题栏。定制 background、text color、padding |\n| `[data-chat-float-close]` | 关闭按钮。定制图标颜色、hover 态 |\n\n示例：\n\n```css\n[data-chat-float-root] {\n  border-radius: 12px;\n  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);\n  backdrop-filter: blur(12px);\n  background: rgba(30, 30, 40, 0.95);\n  border: 1px solid rgba(255, 255, 255, 0.1);\n\n  [data-chat-float-titlebar] {\n    background: rgba(0, 0, 0, 0.3);\n    color: #e0e0e0;\n  }\n\n  [data-chat-float-close]:hover {\n    background: rgba(255, 255, 255, 0.15);\n  }\n}\n```\n\n## 常见错误\n\n- 把根级变量 / 背景声明写到 `[data-chat-root] { ... }` 之外——它们不会作用于聊天窗口。所有规则都要嵌套在根块内。\n- 用位置选择器（如 `> div`、`> div:first-child`）选气泡或输入框——这些会随 DOM 结构变化失效。改用命名钩子 `[data-chat-bubble]` / `[data-chat-composer-input]`。\n- 在 agent theme 里改侧边栏变量。Agent theme 只影响聊天窗口，不影响项目侧边栏；侧边栏变量应写在项目级 `.spherse/theme.css`。\n- 头像停留在气泡左上角、与左下角的尖角错位——消息行是 flex 布局，头像默认在行顶；尖角在左下时需给头像加 `align-self: flex-end`（见「头像」一节）。\n- 重复定义同一 `::before` 头像规则。如非有意覆盖，每条规则只写一次。\n'}]},{dir:"spherse-use-ui-sdk",files:[{relativePath:"SKILL.md",content:'---\nname: spherse-use-ui-sdk\ndescription: 在 Spherse 的 HTML 内容中使用注入的 window.spherse SDK 调用 App 能力（宿主环境与能力探测、创建会话并获取会话 ID、静默后台发送消息、打开/浮窗/分栏打开文件与会话、向会话发消息、读写/查询/变更数据、上传与导出下载文件、剪贴板写入、宿主确认框、订阅文件/目录/导航/宿主/会话/Agent 变化、只读查询项目信息、弹 toast 提示）\n---\n\n# UI SDK — `window.spherse`\n\nSpherse 中的 HTML 内容（项目首页、自定义侧边面板、浮动面板、Content Browser 预览、聊天 HtmlCard）都在 iframe 中展示。**App 会自动向每个 HTML 注入一个零依赖的 SDK 脚本**，暴露 `window.spherse`（另有别名 `window.Spherse`，其它大小写不可用）。你**不需要**手写 `postMessage`、不需要内联 Promise wrapper、不需要引入任何脚本标签 —— 直接用即可。\n\n## 快速上手\n\n```html\n<button onclick="spherse.openFile(\'world/characters.md\')">打开角色档案</button>\n<button onclick="startWriting()">开始写作</button>\n\n<script>\n  function startWriting() {\n    spherse.createSession({ agentId: "writer", message: "开始新的写作会话" });\n  }\n<\/script>\n```\n\nSDK 已由 App 注入，**不要**再自己写 `<script>` 加载它，也**不要**复制 `spherseCall` 之类的 wrapper —— 那些都已内置。\n\n## API 总览\n\n`window.spherse` 提供以下能力：\n\n| 类别 | 方法 | 说明 |\n|------|------|------|\n| 触发型（fire-and-forget） | `openSession` / `openFile` / `openExternalLink` / `floatSession` / `unfloatSession` / `floatContent` / `unfloatContent` / `splitContent` / `unsplitContent` / `emitAgentTriggerEvent` / `toast` | 单向触发，无返回值 |\n| 请求型（Promise） | `createSession(params)` → `Promise<{ sessionId }>` | 创建会话，返回新会话 ID |\n| 请求型（Promise） | `sendMessage(params)` → `Promise<void>` | 等待发送结果 |\n| 请求型（Promise） | `data.get` / `data.set` / `data.delete` / `data.keys` / `data.entries` / `data.mutate` / `data.query` | key-value 持久化 + `$manifest` 命名查询与变更 |\n| 请求型（Promise） | `uploadFile(params)` → `Promise<{ path, bytes, renamed }>` | 把 Blob/File 上传到项目目录 |\n| 请求型（Promise） | `download(params)` → `Promise<void>` | 导出 Blob/文本文件给用户下载（替代沙箱禁用的 `<a download>`） |\n| 请求型（Promise） | `clipboard.writeText(text)` → `Promise<void>` | 写入剪贴板（只写不读，替代沙箱禁用的 `navigator.clipboard`） |\n| 请求型（Promise） | `ui.confirm(params)` → `Promise<boolean>` | 宿主原生确认弹窗（替代沙箱禁用的 `window.confirm`） |\n| 请求型（Promise） | `api.call(op, args)` 及 `api.*` 命名方法 | 只读查询项目信息（agents / sessions / content / fileTree） |\n| 事件型 | `events.on("file:update", { path \\| prefix }, handler)` | 订阅指定文件或目录前缀的变化信号 |\n| 事件型 | `events.on("navigate", handler)` | 感知宿主主视图跳转（sticky，订阅即回放） |\n| 事件型 | `events.on("host:change", handler)` | 感知宿主主题/语言/视口/能力变化（sticky，订阅即回放） |\n| 事件型 | `events.on("session:update" \\| "agent:update", handler)` | 感知会话与 Agent 的创建/更新/删除 |\n| 宿主与运行时 | `spherse.host` / `spherse.getHost()`（全容器可用）；`spherse.runtime` / `spherse.getRuntime()`（仅 HtmlCard）；`spherse.version` | 获取宿主环境能力快照与会话上下文 |\n\n所有请求型方法都返回 Promise，内部已处理 `requestId` 匹配与超时（默认 10 秒，`uploadFile` / `download` 为 60 秒，`ui.confirm` 为 300 秒），失败时 reject（如 `bad_request` / `rate_limited` / `unknown_action`）。\n\n## 宿主环境与能力探测（全容器可用）\n\n`spherse.getHost()` 在**所有容器**（项目首页、自定义侧边面板、浮动面板、文件预览、浮窗、分栏、聊天 HtmlCard）都会 resolve，返回当前宿主环境快照：\n\n```typescript\n{\n  surface: "desktop" | "web" | "browser",\n  viewport: "wide" | "narrow",\n  locale: string,                  // 如 "zh-CN" / "en"\n  colorScheme: "light" | "dark",   // 跟随宿主浅色/深色外观\n  container: "home" | "side-panel" | "floating-panel" | "chat-card" | "content-preview" | "floating-content" | "split-pane",\n  project: { id: string, name: string },\n  capabilities: {\n    floatingChat: boolean,\n    floatingContent: boolean,\n    splitPane: boolean,\n    fileUpload: boolean,\n    fileDownload: boolean,\n    agentTrigger: boolean,\n    clipboardWrite: boolean,\n  }\n}\n```\n\n- **按需读取**：`const host = await spherse.getHost();`（同时会更新同步缓存 `spherse.host`）\n- **实时响应**：用 `spherse.events.on("host:change", (host) => ...)` 监听暗色模式、语言、视口宽窄和能力变化（订阅即回放当前快照，并自动刷新 `spherse.host`）\n\n## 运行时上下文（聊天 HtmlCard 专属）\n\n当 HTML 作为**聊天 HtmlCard** 渲染时，`spherse.runtime` 携带当前会话信息；项目首页、自定义侧边面板、浮动面板与 Content Browser 预览中为 `null`，且这些场景下 `await spherse.getRuntime()` 永远不会 resolve——不要在页面加载时调用它。\n\n- **交互式卡片**（用户点击才触发）：直接读 `spherse.runtime`\n- **加载即使用**：用 `await spherse.getRuntime()`（内部已处理竞态，无需自己注册 message 监听）\n\n```javascript\nconst rt = await spherse.getRuntime();\n// rt.sessionId / rt.agentId / rt.projectId\nawait spherse.sendMessage({ sessionId: rt.sessionId, message: "继续分析" });\n```\n\n## 触发型 Action\n\n### `spherse.openFile(path)` / `spherse.openFile(params)`\n\n在 Content Browser 中打开项目文件。`path` 可传字符串或对象 `{ path, float, split }`。\n\n| 参数 | 类型 | 必填 | 说明 |\n|------|------|------|------|\n| path | string | 是 | 项目内文件路径 |\n| float | boolean | 否 | 为 `true` 时在浮窗中打开（全端宽屏生效；窄屏自动回退到主面板导航；与 `split` 同给时以 `float` 优先） |\n| split | boolean | 否 | 为 `true` 时在右侧分栏打开（全端宽屏生效；窄屏自动回退到主面板导航） |\n\n```javascript\nspherse.openFile("world/characters/主角设定.md");\n// 以浮窗打开\nspherse.openFile({ path: "world/characters/主角设定.md", float: true });\n// 以右侧分栏打开\nspherse.openFile({ path: "world/characters/主角设定.md", split: true });\n```\n\n### `spherse.splitContent(path)` / `spherse.unsplitContent()`\n\n在右侧分栏打开项目文件 / 关闭当前分栏。宽屏视口生效，窄屏自动回落到主面板导航。\n\n> 与 [`floatContent`](#sphersefloatcontentpath--spherseunfloatcontentpath) 的区别：`openFile({ float: true })` 是「一步直接浮窗打开」；`floatContent` 用于把文件浮窗化（可多窗口并存）。两者可按场景选用。\n\n### `spherse.openSession(sessionId)`\n\n打开**已有**会话并导航到聊天页面，**不发消息**。`sessionId` 可传字符串或 `{ sessionId, float }`。`float` 为 `true` 时在宽屏视口以浮窗打开（窄屏自动回退到主面板），否则在主面板打开。\n\n> 这是「只跳转、不发消息」的正确方式。`sendMessage` 只用于发送消息。\n\n```javascript\nconst rt = await spherse.getRuntime();\nspherse.openSession(rt.sessionId);\n// 或浮窗打开\nspherse.openSession({ sessionId: rt.sessionId, float: true });\n```\n\n### `spherse.openExternalLink(url)`\n\n打开外部链接（`http:`/`https:`/`mailto:`/`tel:`）。Desktop 端对非宿主/server 端口的 `localhost`/`127.0.0.1` loopback URL 会自动路由到内置简易浏览器浮窗/页面，其它外部链接在系统默认浏览器中打开。HTML 中的外部链接若用原生 `<a href>`，会在 iframe 内原地跳转，应改用本方法。`url` 可传字符串或 `{ url }`。\n\n```javascript\nspherse.openExternalLink("https://example.com/reference");\n```\n\n> 仅 http/https/mailto/tel 协议生效，其它协议会被静默忽略。\n\n### `spherse.floatSession(sessionId)` / `spherse.unfloatSession()`\n\n将指定会话显示为浮窗 / 关闭当前浮窗。`sessionId` 可传字符串或 `{ sessionId }`。一次只能有一个浮窗。\n\n### `spherse.floatContent(path)` / `spherse.unfloatContent(path)`\n\n将项目内文件以浮窗形式打开 / 关闭。多个文件可同时浮窗。\n\n### `spherse.emitAgentTriggerEvent(params)`\n\n触发自定义事件，激活配置了「事件触发器」的 agent。\n\n| 参数 | 类型 | 必填 | 说明 |\n|------|------|------|------|\n| eventName | string | 是 | 自定义事件名（不能以 `sp:` 开头，该前缀为系统保留） |\n| payload | string | 否 | 事件附带数据，会通过 `{{payload}}` 注入触发器消息模板 |\n\n```javascript\nspherse.emitAgentTriggerEvent({ eventName: "daily-review", payload: "第3章" });\n```\n\n### `spherse.toast(params)`\n\n在 App 中弹出一条 toast 提示。`message` 必填，`variant` / `description` 可选。fire-and-forget，无返回值。\n\n| 参数 | 类型 | 必填 | 说明 |\n|------|------|------|------|\n| message | string | 是 | 提示正文 |\n| variant | string | 否 | `"default"` \\| `"success"` \\| `"error"` \\| `"warning"` \\| `"info"`，默认 `default` |\n| description | string | 否 | 次要说明文字 |\n\n```javascript\nspherse.toast({ variant: "success", message: "已保存", description: "world/game.html" });\nspherse.toast({ variant: "error", message: "保存失败，请重试" });\n```\n\n## 请求型 Action — 创建会话\n\n### `spherse.createSession(params)` → `Promise<{ sessionId }>`\n\n创建新会话，成功时 resolve `{ sessionId }`（新会话的 ID），默认导航到聊天页面。\n\n| 参数 | 类型 | 必填 | 说明 |\n|------|------|------|------|\n| agentId | string | 否 | 目标 agent 的 ID（UUID，与 `agentSlug` 二选一，同时提供时以 `agentId` 为准） |\n| agentSlug | string | 否 | 目标 agent 的 slug（即 agent 目录名，形如 `writer-a1b2c3`，可在 agent 右键菜单「复制 ID」获取） |\n| message | string | 否 | 初始消息内容（`open: false` 时为排队语义：等会话被打开后才发出） |\n| name | string | 否 | 会话名称（作为会话标题显示在会话列表中；空白字符串会被忽略） |\n| open | boolean | 否 | 为 `false` 时只创建会话、不跳转不浮窗；省略即默认打开 |\n| float | boolean | 否 | 为 `true` 时在浮窗中打开（与 `open: false` 同给时以 `open: false` 为准） |\n\n- 成功：resolve `{ sessionId: string }`，可继续用于 `sendMessage` / `openSession` / `floatSession`\n- 失败：reject（`agent_not_found` / `create_failed`）\n\n```javascript\n// 用 agentSlug（推荐，人类可读，如 "writer-a1b2c3"）\nconst { sessionId } = await spherse.createSession({ agentSlug: "writer-a1b2c3", message: "请帮我扩展这段设定" });\n// 或用 api.agents.list() 返回的 UUID agentId\nconst agents = await spherse.api.agents.list();\nawait spherse.createSession({ agentId: agents[0].id, name: "角色设定整理" });\n```\n\n**后台会话 compose 模式**（创建即静默执行，不打开任何 UI）：\n\n```javascript\nconst { sessionId } = await spherse.createSession({ agentSlug: "writer-a1b2c3", open: false });\nawait spherse.sendMessage({ sessionId, message: "后台整理设定集", open: false });\n```\n\n## 请求型 Action — 发送消息\n\n### `spherse.sendMessage(params)` → `Promise<void>`\n\n向已有会话**发送消息**，默认导航到聊天页面。`message` 必填 —— 这是发消息动作，**不能**省略 `message`。如需只打开已有会话不发消息，请用 [`spherse.openSession`](#spherseopensessionsessionid)。\n\n| 参数 | 类型 | 必填 | 说明 |\n|------|------|------|------|\n| sessionId | string | 是 | 目标会话 ID |\n| message | string | 是 | 消息内容 |\n| open | boolean | 否 | 为 `false` 时静默发送：不跳转不浮窗，消息直接送达 server 立即执行（会话未打开也能发送） |\n| float | boolean | 否 | 为 `true` 时在浮窗中打开（与 `open: false` 同给时以 `open: false` 为准） |\n\n返回 Promise：\n\n- resolve：消息**已发出**（目标会话已打开时走实时通道，未打开时由 server 直接执行并持久化）\n- `session_busy`：目标会话正在生成中（含后台运行），消息不会被发送，应稍后重试\n- `session_not_found` / `send_failed`：会话不存在或发送失败\n\n```javascript\nconst rt = await spherse.getRuntime();\ntry {\n  await spherse.sendMessage({ sessionId: rt.sessionId, message: "继续" });\n} catch (e) {\n  // 会话忙碌或发送失败\n}\n```\n\n## 请求型 Action — key-value 数据\n\n`data.*` 系列在项目内的 `.data.json` 文件中读写 key-value。通常将数据文件放在 HTML 同级并按页面命名；多个页面共用一份业务数据时也可以显式指定同一个文件。\n\n需要设计页面与 Agent 共同读写的数据型应用时，加载 `spherse-build-data-app` skill；本节作为页面侧 API 参数与返回值参考。\n\n### `spherse.data.get(params)` → `Promise<any>`\n\n| 参数 | 类型 | 必填 | 说明 |\n|------|------|------|------|\n| file | string | 是 | 数据文件路径（如 `world/game.data.json`） |\n| key | string | 是 | 要读取的 key |\n\n返回值：对应的 value（任意 JSON 类型），key 不存在时返回 `null`。\n\n```javascript\nconst score = await spherse.data.get({ file: "world/game.data.json", key: "score" });\n```\n\n### `spherse.data.set(params)` → `Promise<any>`\n\n| 参数 | 类型 | 必填 | 说明 |\n|------|------|------|------|\n| file | string | 是 | 数据文件路径 |\n| key | string | 是 | key 名 |\n| value | any | 是 | 任意 JSON 可序列化值 |\n\n返回写入后的 value。文件不存在时自动创建。\n\n```javascript\nawait spherse.data.set({ file: "world/game.data.json", key: "score", value: 100 });\nawait spherse.data.set({ file: "world/game.data.json", key: "player", value: { name: "Alice", hp: 80 } });\n```\n\n### `spherse.data.delete(params)` → `Promise<true>`\n\n```javascript\nawait spherse.data.delete({ file: "world/game.data.json", key: "score" });\n```\n\n### `spherse.data.mutate(params)` → `Promise<object>`\n\n执行数据文件 `$manifest` 中声明的业务命名 mutation（与 agent 的 `mutate_data` 同一入口）。**结构性写入（新增/修改/删除数组条目等）优先用此接口**，不要用 `data.set` 传整个数组——避免与 agent 并发写同一集合时互相覆盖。`append` 返回新增条目（包含 `auto` 生成的 `id`、时间等字段），`update` 返回更新后的条目，`remove` 返回被删除的条目，`set` 返回更新后的目标对象。\n\n| 参数 | 类型 | 必填 | 说明 |\n|------|------|------|------|\n| file | string | 是 | 数据文件路径 |\n| name | string | 是 | mutation 入口名（见文件 `$manifest`，或让生成页面的 agent 告知） |\n| args | object | 否 | 入口参数（必填字段见 manifest 声明；identity/match 字段按名传入） |\n| idempotencyKey | string | 否 | 幂等键：当前运行期间同一 key 重试返回首次结果 |\n\n```javascript\nconst todo = await spherse.data.mutate({ file: "board.data.json", name: "addTodo", args: { title: "买牛奶" }, idempotencyKey: "add-milk-1" });\nconsole.log(todo.id); // manifest 中 auto.id 生成的 UUID\nawait spherse.data.mutate({ file: "board.data.json", name: "setTodoStatus", args: { id: "abc", status: "done" } });\n```\n\n### `spherse.data.query(params)` → `Promise<DataQueryResult>`\n\n执行数据文件 `$manifest` 中声明的业务命名 query（与 agent 的 `query_data` 工具同一查询引擎），支持过滤、排序与游标分页。不受限流计数。\n\n| 参数 | 类型 | 必填 | 说明 |\n|------|------|------|------|\n| file | string | 是 | 数据文件路径（`.data.json`） |\n| name | string | 是 | `$manifest.queries` 中声明的入口名 |\n| params | object | 否 | 过滤/排序参数（如 `{ status: "open", sort: "createdAt", dir: "desc" }`） |\n| limit | integer | 否 | 单页条数（1–100） |\n| after | string | 否 | 翻页游标（传上次返回的 `nextAfter`） |\n\n返回值：`{ version, value, total, count, pagination, nextAfter?, truncatedItems?, note? }`。\n\n```javascript\nconst page = await spherse.data.query({\n  file: "board.data.json",\n  name: "listTodos",\n  params: { status: "open" },\n  limit: 20,\n});\n```\n\n### `spherse.data.keys(params)` → `Promise<string[]>`\n\n返回数据文件中所有顶层 key 列表。文件不存在时返回 `[]`。\n\n```javascript\nconst keys = await spherse.data.keys({ file: "world/game.data.json" });\n// → ["score", "name", "items"]\n```\n\n### `spherse.data.entries(params)` → `Promise<Record<string, any>>`\n\n返回数据文件中全部 key-value 对象。文件不存在时返回 `{}`。\n\n```javascript\nconst all = await spherse.data.entries({ file: "world/game.data.json" });\n// → { score: 100, name: "Alice", items: [1, 2] }\n```\n\n### 数据文件命名规范\n\n- 文件名必须以 `.data.json` 结尾；推荐与 HTML 同级并按页面命名（`world/game.html` → `world/game.data.json`），共享业务数据也可由多个页面指定同一文件\n- 顶层 JSON object，仅支持顶层 key 操作（不支持 `a.b.c` 嵌套路径；key 中的点不会被解释为路径）\n- value 支持任意 JSON 可序列化类型\n- `data.set` / `data.delete` 是**key 级原子操作**：单次写入不会产生半截 JSON；同 key 多次写入按执行顺序生效，最终值以后一次为准\n- **写入粒度约定**：`data.set` 适合单值/标量/低冲突数据；**集合类（数组）的结构性增删改必须走 `data.mutate`**——`data.set` 传整个数组会覆盖 agent 并发写入的条目（丢失更新）\n- 数据文件损坏（非法 JSON）时 `data.*` 返回错误（`ok:false`），不会静默把文件重置为空\n- 顶层 `$` 前缀键为平台保留（如 `$manifest`）：`data.set` 拒绝写入、`data.keys` / `data.entries` 不返回它们\n\n### 为数据文件声明 `$manifest`（结构性数据推荐）\n\n数据会随使用增长、且希望 agent 后续能直接按业务语义读写（而不是整文件读改写）时，生成页面时应在数据文件根部内嵌 `$manifest`，声明业务命名的查询/变更入口。agent 将通过 `query_data` / `mutate_data` 工具按这些入口精准读写，schema 校验也保证不会写坏页面渲染假设。数据建模方法见 `spherse-build-data-app` skill，HTML 落地约束见 `spherse-write-html` skill。\n\n## 事件订阅 — 文件变化\n\n### `spherse.events.on("file:update", filter, handler)` → `unsubscribe`\n\n订阅指定项目文件（`{ path }`）或目录前缀（`{ prefix }`）的变化信号（`path` 与 `prefix` 二选一，均屏蔽 `.spherse/` 元数据目录）：\n\n- `{ path: "./data.json" }` / `{ path: "world/data.json" }`：精确监听单个文件。\n- `{ prefix: "./notes/" }` / `{ prefix: "notes" }`：监听该目录及子目录下任意文件变化（严格目录段边界，`notes` 不会误匹配 `notes-archive/`）。\n- `{ prefix: "" }`：监听项目内全部普通用户文件变化（自动排除 `.spherse/`）。\n\nApp 只发送变化信号，不发送文件内容。收到信号后由页面重新 `fetch` 或调用其它 SDK 读取方法。绝对路径、越过项目根目录的 `..` 与 `.spherse/` 会被拒绝。\n\n```javascript\nasync function render() {\n  const data = await fetch("./atlas.data.json").then((response) => response.json());\n  // 使用 data 更新页面\n}\n\nconst unsubscribe = spherse.events.on(\n  "file:update",\n  { path: "./atlas.data.json" },\n  render,\n);\n\nrender();\n```\n\n返回的 `unsubscribe()` 可重复调用且只会取消一次。页面卸载时 SDK 也会自动清理订阅。\n\nhandler 收到的事件结构：\n\n```javascript\n{\n  path: "world/atlas.data.json"\n}\n```\n\nhandler 中的 `path` 始终是归一化后的项目根目录相对路径，即使订阅时传入的是 `./atlas.data.json`。\n\n`file:update` 的语义是“该文件可能已经变化”。handler 应重新读取目标文件并处理读取失败；短时间内同一路径的连续变化会被合并。操作系统底层的文件事件类型不会暴露给用户 HTML，因为它无法可靠区分创建、删除和编辑器的原子替换。\n\n## 事件订阅 — 宿主导航\n\n### `spherse.events.on("navigate", handler)` → `unsubscribe`\n\n感知宿主 App 主视图的跳转。**订阅成功时立即收到一条当前页面状态**（无需等待下次跳转），之后每次主视图变化再推送；返回的 `unsubscribe()` 同样幂等。\n\nhandler 收到的 payload 按当前页面类型带不同字段：\n\n| 当前主视图 | payload |\n|---|---|\n| 项目首页 | `{ kind: "welcome" }` |\n| 聊天 | `{ kind: "chat", sessionId }` |\n| 文件预览（Content Browser） | `{ kind: "file", path }`（`path` 为项目相对路径） |\n| 内置浏览器 | `{ kind: "browser", url }` |\n\n```javascript\nspherse.events.on("navigate", (e) => {\n  if (e.kind === "file" && e.path === "todo/事务簿.html") {\n    highlightTodoTab();\n  }\n});\n```\n\n注意 `kind: "file"` 指文件预览视图，与 `file:update`（文件内容变化信号）语义不同。聊天内定位消息（`?messageId=`）、应用内浮窗、split pane 的开关与切换不构成导航，不会推送事件。\n\n## 事件订阅 — 宿主、会话与 Agent 变化\n\n- `spherse.events.on("host:change", handler)`：sticky（订阅即回放当前宿主快照），主题/语言/视口/项目名/能力变化时推送 `SdkHostInfo`，同时自动刷新 `spherse.host`。\n- `spherse.events.on("session:update", handler)`：推送 `{ agentId, sessionId, action: "created" | "updated" | "deleted" }`。\n- `spherse.events.on("agent:update", handler)`：推送 `{ agentId, action: "created" | "updated" | "deleted" }`。\n\n## 请求型 Action — 剪贴板、文件导出与确认弹窗\n\n由于隔离沙箱禁用了 `navigator.clipboard`、`<a download>` 与 `window.confirm`，页面应使用宿主桥接接口：\n\n- **`spherse.clipboard.writeText(text)`** → `Promise<void>`：写入纯文本到系统剪贴板（只写不读，上限 1M 字符；失败 reject `bad_request` / `payload_too_large` / `not_supported` / `clipboard_failed`）。\n- **`spherse.download({ data, filename, mimeType? })`** → `Promise<void>`：导出 `Blob` 或字符串给用户下载（上限 50MB、60s 超时、单帧 10 次/分；拒绝危险可执行扩展名及非法文件名，失败 reject `bad_request` / `unsupported_type` / `file_too_large` / `rate_limited` / `download_failed`）。\n- **`spherse.ui.confirm({ title?, message, confirmText?, cancelText?, destructive? })`** → `Promise<boolean>`：弹出宿主原生风格确认框并展示页面来源容器（300s 超时；同时仅允许 1 个弹窗，并发调用 reject `confirm_busy`；单帧 5 次/分且取消后 3s 冷却）。\n\n## 请求型 Action — 上传文件\n\n### `spherse.uploadFile(params)` → `Promise<{ path, bytes, renamed }>`\n\n把页面内的 `Blob` / `File` 上传到项目目录（与文件面板上传同路径：desktop / web 单文件上限 100MB，browser 本地版单文件上限 20MB，同名自动重命名 `name (1).ext`）。\n\n| 参数 | 类型 | 必填 | 说明 |\n|------|------|------|------|\n| data | `Blob \\| File` | 是 | 待上传内容；`File` 自带文件名时可省 `name` |\n| name | string | Blob 时必填 | 最终落盘文件名（显式给出时优先于 `File.name`） |\n| dirPath | string | 否 | 目标目录（项目根相对路径），省略 = 项目根 |\n\n```javascript\n// 用户在页面里选了张图\nconst file = document.querySelector("input[type=file]").files[0];\nconst res = await spherse.uploadFile({ dirPath: "media", data: file });\n// res → { path: "media/photo.png", bytes: 20480, renamed: false }\n\n// 页面内生成的 Blob（如 canvas 导出）\nconst blob = await canvas.convertToBlob({ type: "image/png" });\nawait spherse.uploadFile({ dirPath: "media", name: "chart.png", data: blob });\n```\n\n约束：\n\n- **扩展名白名单**（大小写不敏感）：图片 `png jpg jpeg gif webp svg bmp avif ico` · 音频 `mp3 wav ogg m4a flac aac opus` · 视频 `mp4 webm mov avi mkv` · 文本 `txt json md`。之外的类型 reject `unsupported_type`\n- `dirPath` 不允许指向 `.spherse/` 内部目录，不允许 `..` / 绝对路径 / 反斜杠\n- 错误码：`not_supported`（当前宿主未开启文件上传）/ `bad_request`（参数非法）/ `unsupported_type` / `file_too_large`（desktop / web >100MB，browser 本地版 >20MB）/ `forbidden`（`.spherse` 子树）/ `upload_failed`（目标目录不存在等）\n- 上传成功后文件面板自动刷新；其它页面可通过 `events.on("file:update")` 感知新文件\n\n## 请求型 Action — 只读项目信息（RPC bridge）\n\n`spherse.api.*` 提供对项目信息的只读查询，底层经 App 已认证的 RPC client 转发（Desktop/Web 走 WS RPC，Browser 走 SharedWorker RPC）。**只读**：需要写入或触发副作用时用上述专用 action。\n\n### 命名便捷方法\n\n```javascript\n// agents\nconst agents = await spherse.api.agents.list();\nconst agent = await spherse.api.agents.get("agent-id");\n\n// sessions\nconst projectSessions = await spherse.api.sessions.listProject({ perPage: 20 });\nconst sessions = await spherse.api.sessions.list("agent-id");\nconst session = await spherse.api.sessions.get("agent-id", "session-id");\nconst msgs = await spherse.api.sessions.messages("agent-id", "session-id");\nconst page = await spherse.api.sessions.messagesPage("agent-id", "session-id", { limit: 20, before: 100 });\nconst status = await spherse.api.sessions.status("agent-id", "session-id"); // 含 running: boolean 与 token 统计\nconst hits = await spherse.api.sessions.search("关键词", { limit: 20 });\n\n// content\nconst file = await spherse.api.content.get("notes/outline.md");\nconst entries = await spherse.api.content.listDir("world");\nconst meta = await spherse.api.content.stat("notes/outline.md");\n\n// 杂项\nconst tree = await spherse.api.fileTree();\n```\n\n### 通用入口\n\n```javascript\nconst data = await spherse.api.call("agents.list");\nconst data = await spherse.api.call("sessions.messages", { agentId: "a1", id: "s1" });\n```\n\n可用 op 白名单（未列出的 op 返回 reject，`error: "unknown_op"`）：\n\n`agents.list` · `agents.get` · `sessions.list` · `sessions.listProject` · `sessions.get` · `sessions.messages` · `sessions.messagesPage` · `sessions.status` · `sessions.search` · `content.get` · `content.listDir` · `content.stat` · `fileTree`\n\n> 读取走 server 既有访问策略（如 `.spherse/` 目录会被拒绝）。注意：`content.get` 在文件不存在/无权访问时返回 `null`，`content.listDir` 与 `fileTree` 异常时返回 `[]`，`content.stat` 异常时 reject `request_failed`。\n\n#### `content.listDir` 返回值\n\n```typescript\n{ name: string, type: "file" | "directory" }[]\n```\n\n列出指定目录的一层内容（非递归）。空目录返回 `[]`。返回所有条目（含 dotfiles / node_modules / .spherse），需在页面中自行过滤。\n\n#### `content.stat` 返回值\n\n```typescript\n{ size: number, mtime: number, isDirectory: boolean }\n```\n\n`size` 为字节数，`mtime` 为 Unix 毫秒时间戳。路径不存在时返回 `request_failed`。\n\n## 完整示例\n\n### 交互式项目首页\n\n```html\n<!DOCTYPE html>\n<html>\n<head>\n  <style>\n    body { font-family: sans-serif; padding: 2rem; }\n    .card { padding: 1rem; border: 1px solid #e5e5e5; border-radius: 0.5rem; margin-bottom: 1rem; cursor: pointer; }\n    .card:hover { background: #f5f5f5; }\n  </style>\n</head>\n<body>\n  <h1>我的世界观</h1>\n  <div class="card" onclick="spherse.openFile(\'world/characters.md\')">角色档案</div>\n  <div class="card" onclick="spherse.createSession({ agentId: \'writer\', message: \'开始新的写作会话\' })">开始写作</div>\n</body>\n</html>\n```\n\n### 带数据持久化的游戏存档\n\n假设 HTML 为 `world/game.html`，数据文件为 `world/game.data.json`。\n\n```html\n<!DOCTYPE html>\n<html>\n<head><meta charset="utf-8"></head>\n<body>\n  <h1>游戏存档</h1>\n  <p>当前分数：<span id="score">--</span></p>\n  <button onclick="loadScore()">读取存档</button>\n  <button onclick="saveScore()">保存分数</button>\n\n  <script>\n    const DATA_FILE = "world/game.data.json";\n\n    async function loadScore() {\n      const score = await spherse.data.get({ file: DATA_FILE, key: "score" });\n      document.getElementById("score").textContent = score ?? "无存档";\n    }\n\n    async function saveScore() {\n      await spherse.data.set({ file: DATA_FILE, key: "score", value: 42 });\n      document.getElementById("score").textContent = "42（已保存）";\n    }\n  <\/script>\n</body>\n</html>\n```\n\n### 查询 agent 列表渲染选择器\n\n```javascript\nconst agents = await spherse.api.agents.list();\nconst html = agents.map(a => `<option value="${a.id}">${a.slug}</option>`).join("");\ndocument.getElementById("agent-select").innerHTML = html;\n```\n\n## 注意事项\n\n- **SDK 自动注入**：App 向每个 HTML 自动注入 `__spherse-sdk.js`（隔离沙箱 iframe 内运行，不可访问宿主 DOM，且不保证 `localStorage` / `IndexedDB` 持久化——持久化数据一律使用 `spherse.data.*`）。**不要**自己加载或复制 SDK 源码\n- **媒体播放**：Preview Server 支持 mp3/mp4/wav/webm/ogg/flac/mov 等音视频格式（含 Range 请求，可拖动进度条）。HTML 中直接用相对路径的 `<audio src="music.mp3">` 或 `<video src="clip.mp4">` 即可播放\n- **频率限制**：单帧每分钟最多触发 30 次非白名单操作（全局兜底 120 次/分；`download` 单独限 10 次/分，`ui.confirm` 限 5 次/分且取消后冷却 3s）。请求型操作超限时 reject `rate_limited`（不再静默超时）。`data.get`、`data.keys`、`data.entries`、`data.mutate`、`data.query` 与 `host.get` 不计数，交互式页面仍应优先通过事件刷新而非高频轮询\n- **事件订阅限制**：每个 HTML 最多同时订阅 100 个事件；订阅控制消息不计入 action 频率限制\n- **无 script-src 加载失败时**：若 HTML 自身设了限制性 CSP（如 `meta http-equiv="Content-Security-Policy"` 禁止同源 script），SDK 可能无法加载。应放宽 CSP 允许同源 script 加载，不要绕开 SDK 自行拼装 `postMessage`\n- **参数校验**：请求型方法缺少必填参数或类型不匹配时 reject `bad_request`（触发型 fire-and-forget 操作会被静默忽略）\n- **action 严格匹配**：名称区分大小写；内部低层通信 `spherse.call` / `spherse.fire` 仅供高级扩展使用，业务页面应直接调用命名方法\n'}]},{dir:"spherse-build-data-app",files:[{relativePath:"SKILL.md",content:`---
name: spherse-build-data-app
description: 设计和构建由 HTML 页面与 Agent 共同读写的 Spherse 数据型应用时使用；涵盖 *.data.json 建模、$manifest 命名查询与变更、UI SDK 和 data tools 协作、上下文节省与准确写入
---

# 构建数据型应用

数据型应用是由 HTML 页面和一个或多个 Agent 围绕同一份 \`*.data.json\` 持续互动的应用，例如虚拟论坛、任务系统、经营模拟、社区、知识库或工作流看板。

这套 data 能力有两个核心目标：

1. 让 Agent 通过业务命名的查询只获取当前任务所需的数据，避免每次读取整个数据文件占用上下文。
2. 让页面和 Agent 通过经过 schema 校验的原子 mutation 修改数据，避免手工编辑 JSON 时选错路径、写错字段或覆盖并发变更。

本 Skill 负责数据建模与协作方式。生成 HTML 时同时加载 \`spherse-write-html\`，查询 UI SDK 参数时加载 \`spherse-use-ui-sdk\`。

## 核心原则

- 数据会增长或需要 Agent 参与读写时，必须使用 \`*.data.json\` 并内嵌 \`$manifest\`。
- 先设计 Agent 会问的问题和会执行的业务动作，再设计 \`queries\` 和 \`mutations\`，最后生成页面。
- 把 \`$manifest\` 当作页面与 Agent 共享的业务接口，不只是数据结构说明。
- Agent 首次接触文件时用 \`read_data\` 获取 outline，后续优先使用 \`query_data\` 和 \`mutate_data\`。
- 页面和 Agent 对同一种业务写入必须调用同名 mutation，不能各自实现一套读改写逻辑。
- 集合条目必须有稳定且唯一的 identity，通常是由 \`auto\` 生成的 UUID。
- manifest 保持精简（建议不超过 2KB），只保存路径映射、入口描述和 schema，不放示例数据。
- manifest 的 \`path\` 使用对象字段 dot-path（如 \`forum.threads\`），不支持数组下标。
- 创建参与互动的 Agent 时，根据职责显式启用所需的 data tools，并遵循最小权限原则。

## 设计工作流

### 1. 列出 Agent 的读取问题

从 Agent 的实际任务出发列出需要回答的问题，而不是先暴露整份数据。例如虚拟论坛中的 Agent 可能需要：

- 查看最新的开放主题
- 按板块查看主题
- 根据主题 ID 获取单个主题
- 查看某个主题下的回复

将高频、边界明确的问题设计为命名 query。query 名称应表达业务语义，例如 \`listOpenThreads\`、\`listRepliesByThread\`，不要使用 \`getData\`、\`queryItems\` 等模糊名称。

当前 query 引擎适合数组数据，支持：

- enum、string、integer、boolean 参数按同名字段相等过滤
- \`identity\` 字段精确定位单条记录
- \`sort\` + \`dir\` 排序
- \`defaultLimit\`、\`limit\` 和 \`after\` 分页

需要分页或按 ID 定位的 query 必须声明唯一 \`identity\`。翻页时把上次结果的 \`nextAfter\` 传给下一次调用；不要修改已有条目的 identity。

不要为了“以后可能需要”暴露大量入口。只声明页面或 Agent 确实会使用的查询。

### 2. 列出业务写入动作

把每种写入建模为命名 mutation：

| 业务动作 | mutation op | 示例 |
|---|---|---|
| 新增集合条目 | \`append\` | \`createThread\`、\`addReply\` |
| 按 identity 修改条目 | \`update\` | \`setThreadStatus\` |
| 按 identity 删除条目 | \`remove\` | \`removeReply\` |
| 合并更新对象 | \`set\` | \`updateForumStats\` |

mutation 名称描述业务动作，\`fields\` 只开放允许调用方写入的字段。使用 \`required\`、\`enum\` 和 \`default\` 固化数据约束；使用 \`auto.uuid\` 和 \`auto.nowIso\` 统一生成 identity 与时间。

\`match\` 用于 \`update\` 和 \`remove\` 定位条目，通常与对应 query 的 \`identity\` 相同。调用方把 match 字段放在 \`args\` 中传入，但不要在 \`fields\` 中重复声明。

### 3. 同源生成三部分

一次完成并保持一致：

1. \`*.data.json\` 的业务数据结构和 \`$manifest\`
2. HTML 的读取、渲染与 \`spherse.data.mutate\` 调用
3. 参与 Agent 的职责说明和 data tool 权限

检查每个页面写操作是否都有对应 mutation，每个 Agent 高频读取问题是否都有合适 query，字段名和 enum 是否与页面渲染逻辑完全一致。

### 4. 验证访问路径

完成后按真实角色检查：

- 页面能否读取渲染所需数据
- 页面 mutation 的返回值能否直接更新局部 UI
- Agent 或其他页面写入后，页面能否通过 \`file:update\` 重新读取最新数据
- Agent 能否从 outline 发现正确入口
- Agent 是否能用一页 query 结果完成常见任务
- 页面与 Agent 同时写入时是否都走同一 mutation

## 页面与 Agent 的能力映射

| 目的 | HTML 页面 | Agent |
|---|---|---|
| 读取顶层业务值 | \`spherse.data.get\` | \`read_data\` 的 \`key\` 或 \`path\` |
| 读取页面渲染所需集合 | \`spherse.data.get\` / \`entries\` | 不对应；Agent 应使用命名 query |
| 发现结构和入口 | 不需要 | 首次调用 \`read_data\`，省略 \`key\`/\`path\` |
| 按业务条件查询集合 | \`spherse.data.query\` | \`query_data\` |
| 执行业务写入 | \`spherse.data.mutate\` | \`mutate_data\` |

页面可以读取渲染所需的较完整状态，因为数据进入浏览器而不是 LLM 上下文。Agent 不应照搬页面读取方式；它应使用 query 只取当前任务需要的一页数据。

## Agent 的标准访问流程

首次接触数据文件：

\`\`\`text
read_data({ file: "forum.data.json" })
\`\`\`

outline 会返回数据结构、version、manifest 健康状态以及可用 query/mutation 的参数签名。随后按入口调用：

\`\`\`text
query_data({
  file: "forum.data.json",
  name: "listOpenThreads",
  params: { category: "general", sort: "createdAt", dir: "desc" },
  limit: 10
})
\`\`\`

需要下一页时传上次结果的 \`nextAfter\`。已知 identity 时直接通过 query 的同名 identity 参数读取目标条目，不要扫描整个数组。

写入时：

\`\`\`text
mutate_data({
  file: "forum.data.json",
  name: "addReply",
  args: { threadId: "thread-id", author: "Archivist", body: "我的看法……" },
  idempotencyKey: "session-id:reply:thread-id"
})
\`\`\`

mutation tool 返回 \`{ version, result }\`，其中 \`result\` 是新增、更新或删除后的业务对象。对可能重试的新增操作提供稳定 \`idempotencyKey\`，用于当前运行期间的重试防重。

如果 Agent 需要等待用户操作后重新检查状态，可用先前的 \`version\` 调 \`read_data.ifVersion\`；未变化时只返回 \`unchanged\`，减少重复数据进入上下文。

## 页面写入方式

页面执行集合结构性写入时调用与 Agent 相同的 manifest mutation：

\`\`\`javascript
const reply = await spherse.data.mutate({
  file: "forum.data.json",
  name: "addReply",
  args: {
    threadId,
    author: displayName,
    body: draft,
  },
  idempotencyKey: submitId,
});

renderReply(reply); // reply 包含 auto 生成的 id 和 createdAt
\`\`\`

UI SDK 的 \`data.mutate\` 直接返回业务对象：\`append\` 返回新增条目，\`update\` 返回更新后的条目，\`remove\` 返回被删除的条目，\`set\` 返回更新后的目标对象。

不要用 \`data.get\` 读出整个数组、在页面中修改后再用 \`data.set\` 写回。该模式会覆盖页面读取之后由其他 Agent 或页面写入的变更。

页面不能只处理自己的 mutation 返回值，还要订阅数据文件变化，使 Agent 或其他页面的写入及时反映到 UI：

\`\`\`javascript
async function render() {
  const data = await spherse.data.entries({ file: "forum.data.json" });
  renderForum(data);
}

const unsubscribe = spherse.events.on(
  "file:update",
  { path: "forum.data.json" },
  render,
);

render();
window.addEventListener("pagehide", unsubscribe, { once: true });
\`\`\`

## 虚拟论坛示例

下面的模型让页面和 Agent 共享发帖、回复与状态修改能力，同时允许 Agent 分页读取与任务相关的数据。

\`\`\`json
{
  "$manifest": {
    "version": 1,
    "desc": "虚拟论坛主题与回复",
    "queries": {
      "listOpenThreads": {
        "desc": "分页查看开放主题，可按板块过滤并排序",
        "path": "threads",
        "identity": "id",
        "params": {
          "status": { "type": "enum", "values": ["open", "closed"], "default": "open" },
          "category": { "type": "enum", "values": ["general", "ideas", "support"] },
          "sort": { "type": "field" },
          "dir": { "type": "enum", "values": ["asc", "desc"], "default": "desc" }
        },
        "defaultLimit": 20
      },
      "getThread": {
        "desc": "根据 ID 获取单个主题",
        "path": "threads",
        "identity": "id",
        "defaultLimit": 1
      },
      "listRepliesByThread": {
        "desc": "分页查看指定主题的回复",
        "path": "replies",
        "identity": "id",
        "params": {
          "threadId": { "type": "string" },
          "sort": { "type": "field" },
          "dir": { "type": "enum", "values": ["asc", "desc"], "default": "asc" }
        },
        "defaultLimit": 30
      }
    },
    "mutations": {
      "createThread": {
        "desc": "创建论坛主题",
        "op": "append",
        "path": "threads",
        "fields": {
          "title": { "type": "string", "required": true },
          "body": { "type": "string", "required": true },
          "author": { "type": "string", "required": true },
          "category": { "type": "enum", "values": ["general", "ideas", "support"], "required": true },
          "status": { "type": "enum", "values": ["open", "closed"], "default": "open" }
        },
        "auto": { "id": "uuid", "createdAt": "nowIso" }
      },
      "addReply": {
        "desc": "向主题追加回复",
        "op": "append",
        "path": "replies",
        "fields": {
          "threadId": { "type": "string", "required": true },
          "author": { "type": "string", "required": true },
          "body": { "type": "string", "required": true }
        },
        "auto": { "id": "uuid", "createdAt": "nowIso" }
      },
      "setThreadStatus": {
        "desc": "打开或关闭主题",
        "op": "update",
        "path": "threads",
        "match": "id",
        "fields": {
          "status": { "type": "enum", "values": ["open", "closed"], "required": true }
        }
      },
      "removeReply": {
        "desc": "删除回复",
        "op": "remove",
        "path": "replies",
        "match": "id"
      }
    }
  },
  "threads": [],
  "replies": []
}
\`\`\`

注意：当前 query 只能按记录自身字段过滤，因此回复记录冗余保存 \`threadId\`，使 \`listRepliesByThread\` 可以直接查询。不要为了追求关系型范式而让 Agent 读取多个完整集合并自行 join；应按实际查询路径设计适度冗余。

## 建模检查清单

- 文件名以 \`.data.json\` 结尾，业务数据位于顶层 object，业务键不以 \`$\` 开头；一个数据文件可以由多个页面共享。
- manifest 保持精简，\`path\` 不使用数组下标。
- 每个增长型集合都有稳定且唯一的 identity；新增入口通过 \`auto.uuid\` 生成它。
- 时间字段统一通过 \`auto.nowIso\` 生成，不让不同调用方自行格式化。
- query 覆盖 Agent 高频问题，并设置合理的 \`defaultLimit\`。
- 需要稳定分页的 query 声明 \`identity\`。
- mutation 使用业务名称，\`fields\` 只允许预期字段，状态类字段使用 enum。
- 页面和 Agent 的相同写入动作共用同名 mutation。
- 页面不通过 \`data.set\` 整体回写增长型集合。
- 动态页面订阅数据文件的 \`file:update\`，收到事件后重新读取并渲染。
- Agent 首次读取 outline，后续优先 query/mutate，不反复读取整个文件。
- manifest 与 HTML、初始数据、Agent 指令中的字段和入口名称一致。

## 何时不使用这套模型

- 一次性静态展示且不会由页面或 Agent 修改的数据，不需要 \`$manifest\`。
- 大量二进制内容不应塞入 JSON；在数据中只保存项目文件路径。
- 如果单文件持续接近 20MB、需要复杂关联查询或高频写入，应重新拆分数据文件；当前能力的重点是受控 JSON 协作，不是通用数据库替代品。
`}]},{dir:"spherse-write-html",files:[{relativePath:"SKILL.md",content:'---\nname: spherse-write-html\ndescription: 在 Spherse 中产出任何 HTML 之前必须先阅读本 skill。当用户要求创建或修改 HTML 页面、生成网页、制作可视化展示（项目首页、侧边面板、导览主页、内容卡片、预览页等任意 HTML 交付物）时，务必在写出 HTML 代码前先读本 skill，了解 charset、数据与渲染分离的决策、数据加载模式与 App 能力调用（含交互式卡片回传会话）的约定；切勿未经阅读直接输出 HTML\n---\n\n# 编写 HTML 页面 — 数据读写与 App 能力调用\n\n本 skill 只规范 HTML 页面**如何读取/写入数据、如何调用 App 内能力**，不约束页面视觉风格、布局或代码风格。\n\n## 强制：声明字符编码\n\n所有 HTML 页面必须在 `<head>` 中添加 `<meta charset="UTF-8">`，且尽量靠近 `<head>` 起始位置，避免中文乱码。\n\n```html\n<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n  <meta charset="UTF-8">\n  <title>页面标题</title>\n</head>\n<body>\n  <!-- ... -->\n</body>\n</html>\n```\n\n## 强制：不要禁止页面滚动\n\nHtmlCard 在**固定高度**的 iframe 中渲染（默认 400px，上限 600px）。当页面内容超出卡片高度时，必须能滚动查看全部内容——**切勿设置 `body { overflow: hidden }` 或 `html { overflow: hidden }`**，否则超出部分被裁剪、无法滚动，用户看不到完整内容。\n\n```css\n/* ❌ 错误：卡片内内容会被裁剪，无滚动条 */\nbody { overflow: hidden; }\n\n/* ✅ 正确：保持默认（visible）或显式允许滚动 */\nbody { overflow-y: auto; }\n```\n\n> 即便不加 `overflow:hidden`，App 也会在渲染时强制注入 `html,body{overflow-y:auto!important}` 作为兜底；但请勿依赖兜底，页面自身就应保持可滚动。自定义侧边面板（约 260px 窄栏、占满面板高度、原生滚动）**没有**这层兜底注入，更要保持可滚动，不要设 `overflow: hidden` 裁剪内容。\n\n## 区分两种渲染模式\n\nSpherse 中的 HTML 有两种加载方式，决定了数据能否通过 `fetch` 访问同目录文件：\n\n| 模式 | 加载方式 | 能否 `fetch` 同目录文件 | 典型场景 |\n|------|----------|------------------------|----------|\n| **文件模式** | HTML 落在项目目录，经隔离沙箱 preview 路由加载 | ✅ 可以 | 项目首页、自定义侧边面板、浮动面板、Content Browser 预览、HtmlCard 带 `file_path` |\n| **字符串模式** | 纯 HTML 字符串经隔离 `srcDoc` 加载 | ❌ 不可以 | Chat HtmlCard 无 `file_path` |\n\n判断方法：如果页面是作为**文件**写入用户项目目录（而非内联字符串），按「文件模式」处理。\n\n## 何时将数据与渲染分离\n\n实现一个 HTML 页面前，先判断它属于哪类，决定数据是「外置 JSON」还是「内联进 HTML」：\n\n| 倾向 | 适用场景 | 做法 |\n|------|----------|------|\n| **外置 JSON（推荐）** | 信息量较大（多条目列表/表格/清单）、预计需要长期维护与更新、数据可能被其它页面复用 | 数据存成独立的 `{页面名}.data.json` 文件，HTML 只负责渲染并用 `fetch` 加载数据 |\n| **内联进 HTML** | 少量一次性展示内容、纯结构展示、字符串模式且无需持久化 | 数据直接写进 `<script>` 中的 JS 对象或 DOM |\n\n外置的好处：数据与结构解耦，后续只改 JSON 即可更新内容，无需触碰 HTML；JSON 也可被其它页面 `fetch` 复用。\n\n> 实现时务必**用 write 工具分别落盘两个文件**：HTML 页面（如 `world/atlas.html`）和数据文件（如 `world/atlas.data.json`），不要只写 HTML。\n\n## 只读展示数据：外置为同目录 JSON（文件模式推荐）\n\n**文件模式**下，把页面需要的展示数据外置到同目录的 `.json` 文件，用 `fetch` 加载。这样数据与结构分离，便于维护和更新，也避免把大段数据塞进 HTML。\n\n约定：数据文件名形如 `{页面名}.data.json`，与 HTML 同级。\n\n假设页面为 `world/atlas.html`，数据文件为 `world/atlas.data.json`：\n\n```json\n{\n  "regions": [\n    { "name": "北境", "climate": "寒带", "faction": "守夜人" },\n    { "name": "南境", "climate": "亚热带", "faction": "商会联盟" }\n  ]\n}\n```\n\n```html\n<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n  <meta charset="UTF-8">\n  <title>世界 atlas</title>\n</head>\n<body>\n  <ul id="list"></ul>\n  <script>\n    // 相对路径基于 HTML 自身 URL 解析，指向同目录的 atlas.data.json\n    async function render() {\n      const data = await fetch("./atlas.data.json").then((r) => r.json());\n      document.getElementById("list").innerHTML = data.regions\n        .map((r) => `<li>${r.name}（${r.climate}）</li>`)\n        .join("");\n    }\n\n    spherse.events.on(\n      "file:update",\n      { path: "./atlas.data.json" },\n      render,\n    );\n    render();\n  <\/script>\n</body>\n</html>\n```\n\n> - **字符串模式**下 `fetch` 相对路径会解析到 `about:srcdoc` 而失败。此时把数据直接内联进 HTML（如 `<script>` 中的 JS 对象），或改用 ui-sdk 的 data action（见下文）。\n> - preview 路由支持 `json`、`css`、`js`、图片、字体等常见静态资源类型，同目录的 CSS / JS / 图片同样可用相对路径引用。\n> - 需要在 JSON 被外部工具或 agent 修改后自动刷新页面时，用 `spherse.events.on("file:update", { path: "./atlas.data.json" }, handler)` 订阅。`./` / `../` 路径与 `fetch` 一样基于当前 HTML 的 base 解析；也可以传项目根目录相对路径。完整说明见 `spherse-use-ui-sdk` skill。\n\n## 持久化读写：使用 ui-sdk data action\n\n页面需要**写入/持久化**数据（如表单、进度、勾选状态）时，使用注入的 `window.spherse.data.*` key-value 接口。请读取 `spherse-use-ui-sdk` skill 获取完整 API。\n\n要点速览（详情见 `spherse-use-ui-sdk`）：\n\n- `spherse.data.get` / `spherse.data.set` / `spherse.data.delete`：对 key-value 数据的读写删（均返回 Promise）\n- `spherse.data.mutate`：执行数据文件 `$manifest` 声明的业务 mutation 入口（结构性写入用，见下文 `$manifest` 一节）\n- 数据文件路径通过 `file` 参数显式指定；推荐命名为 `{HTML文件名}.data.json` 并与 HTML 同级（如 `world/atlas.html` → `world/atlas.data.json`），多个页面也可共用一个显式指定的数据文件；**字符串模式**下 HTML 不是文件，需自行指定一个项目内的 `.data.json` 路径\n- 数据文件**不能**放在 `.spherse/` 目录下\n- 两种渲染模式都可用（经 App 注入的 SDK，不依赖 `fetch`）\n\n## 强制：会增长/需要 agent 互动的数据文件必须内嵌 `$manifest`\n\n判断：数据是**静态展示**（一次性内容，页面只 `fetch` 渲染）→ 无需 manifest；数据会**随使用增长**（清单、记录、游戏存档）或**需要 agent 与页面互动读写** → 先加载 `spherse-build-data-app` skill 设计数据模型、命名 query/mutation 与协作流程，再生成 HTML。\n\nHTML 落地时遵守：\n\n- 同源生成 HTML、业务数据和 `$manifest`，字段名与 enum 必须和页面渲染逻辑一致。\n- 页面会执行的每种结构性写入都必须有对应 mutation，并通过 `spherse.data.mutate({ file, name, args })` 调用。\n- `data.set` 仅用于单值、标量或低冲突数据，不得整体回写增长型数组。\n- 页面订阅数据文件的 `file:update`，在 Agent 或其他页面写入后重新读取并渲染。\n- 业务数据键不得以平台保留的 `$` 开头。\n\n## 跳转到项目内其它文件：openFile\n\n页面中点击跳转/打开项目内的其它文件时，使用 `spherse.openFile`（在 Content Browser 中打开）。不要用 `<a href="...">` 直接链接（iframe 内的链接不会触发 App 导航）。\n\n```javascript\nspherse.openFile("world/characters/主角设定.md");\n// 以浮窗打开（全端宽屏生效，窄屏回退到主面板）\nspherse.openFile({ path: "world/characters/主角设定.md", float: true });\n// 以右侧分栏打开（全端宽屏生效，窄屏回退到主面板）\nspherse.openFile({ path: "world/characters/主角设定.md", split: true });\n```\n\n> `path` 为项目内相对路径。`spherse` 全局对象由 App 自动注入，无需自己引入脚本。完整 API 见 `spherse-use-ui-sdk` skill。\n\n## 打开外部链接：openExternalLink\n\n页面中需要打开外部网页（http/https/mailto/tel）时，使用 `spherse.openExternalLink` 在系统默认浏览器中打开。**不要用 `<a href="https://...">` 直接链接**——iframe 中的原生外链只会在 iframe 内原地跳转，无法跳出 App。\n\n```javascript\nspherse.openExternalLink("https://example.com");\n```\n\n> 仅 http/https/mailto/tel 协议生效，其它协议会被静默忽略。指向项目内文件请用 `spherse.openFile`。完整 API 见 `spherse-use-ui-sdk` skill。\n\n## 交互式 HtmlCard：将用户选择回传当前会话\n\n当 HTML 作为**聊天 HtmlCard** 渲染时，可以为用户制作带交互性的卡片——例如让用户在多个选项中勾选，点击「提交」后把选择结果直接作为一条消息发回**当前会话**，驱动后续对话或 agent 行为。\n\n实现要点：\n\n1. App 会自动向每个 HTML 注入 `window.spherse` SDK。\n2. 当 HTML 作为聊天 HtmlCard 渲染时，`spherse.runtime` 携带当前会话上下文（`sessionId`/`agentId`/`projectId`）；加载即使用时用 `await spherse.getRuntime()`（内部已处理竞态）。\n3. 用户点击提交时，读取 `sessionId`，组装消息文本，通过 `spherse.sendMessage` 发送。\n4. `spherse.sendMessage` 是请求型，会话忙碌时会 reject（`session_busy`），消息**不会发出**，应提示用户稍后重试。\n\n> `spherse.sendMessage` / `spherse.getRuntime` 的完整签名见 `spherse-use-ui-sdk` skill。\n\n示例：选项卡片，用户勾选后提交，结果回传当前会话。\n\n```html\n<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n  <meta charset="UTF-8">\n  <title>选择推进方向</title>\n  <style>\n    body { font-family: sans-serif; padding: 1rem; }\n    label { display: block; margin: 0.4rem 0; cursor: pointer; }\n    button { margin-top: 0.8rem; padding: 0.4rem 1rem; }\n    #tip { margin-top: 0.5rem; color: #888; min-height: 1.2em; }\n  </style>\n</head>\n<body>\n  <h3>请选择接下来要展开的方向</h3>\n  <label><input type="checkbox" value="角色背景"> 角色背景</label>\n  <label><input type="checkbox" value="势力关系"> 势力关系</label>\n  <label><input type="checkbox" value="历史时间线"> 历史时间线</label>\n  <button onclick="submit()">提交选择</button>\n  <div id="tip"></div>\n\n  <script>\n    async function submit() {\n      const picks = [...document.querySelectorAll("input:checked")].map((i) => i.value);\n      if (picks.length === 0) {\n        document.getElementById("tip").textContent = "请至少选择一项";\n        return;\n      }\n      const rt = spherse.runtime;\n      if (!rt?.sessionId) {\n        document.getElementById("tip").textContent = "未找到当前会话，无法提交";\n        return;\n      }\n      const message = "我选择了展开以下方向：" + picks.join("、");\n      try {\n        await spherse.sendMessage({ sessionId: rt.sessionId, message });\n        document.getElementById("tip").textContent = "已发送";\n      } catch (e) {\n        document.getElementById("tip").textContent =\n          e.message === "session_busy" ? "会话正在生成，请稍后重试" : "发送失败，请重试";\n      }\n    }\n  <\/script>\n</body>\n</html>\n```\n\n> - 此模式仅适用于**聊天 HtmlCard**（项目首页 / 自定义侧边面板 / 浮动面板 / Content Browser 预览中 `spherse.runtime` 为 `null`）。\n> - 提交内容应是有意义的、可被会话/agent 理解的自然语言，而非原始参数。\n\n## 其它 App 能力调用\n\n需要触发 App 内其它能力时，阅读 `spherse-use-ui-sdk` skill，通过 `window.spherse.*` 调用。可用方法包括：\n\n- `spherse.getHost()` / `spherse.events.on("host:change", handler)` — 获取与监听宿主环境快照（`surface` / `viewport` / `locale` / `colorScheme` / `container` / `project` / `capabilities`，全容器可用）\n- `spherse.createSession(params)` → `Promise<{ sessionId }>` — 创建新会话并导航到聊天页；`open: false` 时只创建不跳转，resolve 返回新会话 ID；可选 `name` 参数为会话命名（显示在会话列表）\n- `spherse.openSession(sessionId)` — 打开已有会话并导航，**不发消息**（只跳转用这个）\n- `spherse.sendMessage(params)` → `Promise<void>` — 向已有会话发送消息（`message` 必填；会话忙碌时 reject `session_busy`；`open: false` 时静默发送——不跳转，未打开的会话由 server 直接执行）\n- `spherse.toast(params)` — 弹一条 toast 提示（`{ variant, message, description? }`）\n- `spherse.ui.confirm(params)` → `Promise<boolean>` — 弹出宿主确认框（替代沙箱禁用的 `window.confirm`）\n- `spherse.clipboard.writeText(text)` → `Promise<void>` — 写入系统剪贴板（替代沙箱禁用的 `navigator.clipboard`）\n- `spherse.uploadFile(params)` / `spherse.download(params)` — 上传文件到项目目录 / 导出文件给用户下载\n- `spherse.emitAgentTriggerEvent(params)` — 触发自定义事件，激活匹配的事件触发器\n- `spherse.floatSession(id)` / `spherse.unfloatSession()` — 浮窗显示/关闭会话（宽屏生效）\n- `spherse.floatContent(path)` / `spherse.unfloatContent(path)` / `spherse.splitContent(path)` / `spherse.unsplitContent()` — 浮窗或分栏打开/关闭项目文件（宽屏生效）\n- `spherse.openFile(path | { path, float?, split? })` — 在 Content Browser / 浮窗 / 分栏打开项目文件\n- `spherse.openExternalLink(url)` — 打开外部链接（http/https/mailto/tel；Desktop 端 loopback 走内置浏览器）\n- `spherse.data.get/set/delete/keys/entries/mutate/query(params)` → `Promise` — key-value 数据读写与 `$manifest` 查询/变更\n- `spherse.api.*` — 只读查询项目信息（agents / sessions 含 `listProject`/`get`/`messagesPage`/`search`/`status.running` / content / fileTree）\n- `spherse.events.on("file:update" | "navigate" | "host:change" | "session:update" | "agent:update", ...)` — 订阅文件/目录变化、主视图导航、宿主环境及会话/Agent 变更\n\n`spherse` 全局对象由 App 自动注入到每个 HTML，无需自己写 `<script>` 加载或内联 wrapper。\n\n> **向当前会话发消息**：当 HTML 作为聊天 HtmlCard 渲染时，`spherse.runtime`（或 `await spherse.getRuntime()`）携带当前会话上下文（`sessionId`/`agentId`/`projectId`）。详见 `spherse-use-ui-sdk` skill 的「运行时上下文」一节。\n\n## 速查：场景 → 方案\n\n| 需求 | 方案 |\n|------|------|\n| 声明字符编码 | `<head>` 内加 `<meta charset="UTF-8">` |\n| 保持卡片内容可滚动 | 切勿设 `body{overflow:hidden}`；保持默认或 `overflow-y:auto`（超长内容需可滚动） |\n| 信息量大 / 需长期维护的页面 | 数据与渲染分离：外置 `{页面名}.data.json`，HTML 用 `fetch()` 读取，分两个文件落盘 |\n| 文件模式下加载展示数据 | 外置同目录 `.json`，用 `fetch()` |\n| 字符串模式下加载展示数据 | 数据内联进 HTML，或用 ui-sdk `data.get` |\n| 持久化读写数据 | ui-sdk `data.get` / `data.set` / `data.delete`；结构性集合写入用 `data.mutate` |\n| 枚举数据文件 key / 批量读取 / manifest 查询 | ui-sdk `data.keys` / `data.entries` / `data.query` |\n| 监听单文件或整个目录变化 | ui-sdk `events.on("file:update", { path \\| prefix }, handler)` |\n| 感知宿主主题/语言/视口/能力 | ui-sdk `getHost()` / `events.on("host:change", handler)` |\n| 列出目录内容 | ui-sdk `api.content.listDir` |\n| 获取文件大小/类型/修改时间 | ui-sdk `api.content.stat` |\n| 上传 / 导出下载文件 | ui-sdk `uploadFile` / `download` |\n| 复制文本 / 二次确认弹窗 | ui-sdk `clipboard.writeText` / `ui.confirm` |\n| 播放音视频 | HTML `<audio src="music.mp3">` / `<video src="clip.mp4">`（相对路径，支持拖动进度条） |\n| 点击打开项目内文件（主视图/浮窗/分栏） | ui-sdk `openFile` / `floatContent` / `splitContent` |\n| 点击打开外部链接（网页/邮箱） | ui-sdk `openExternalLink`（http/https/mailto/tel），勿用 `<a href>` |\n| 打开/发送 chat 会话 | ui-sdk `createSession`（新建，返回 sessionId）/ `openSession`（只打开已有会话，不发消息）/ `sendMessage`（发消息）/ `floatSession` |\n| 后台静默创建/驱动会话 | `await createSession({ ..., open: false })` 拿到 `sessionId`，再 `await sendMessage({ sessionId, message, open: false })` 静默执行 |\n| 弹 toast 提示 | ui-sdk `toast({ variant, message, description? })` |\n| 触发事件驱动 agent 执行 | ui-sdk `emitAgentTriggerEvent`（配合 agent 触发器配置） |\n| 交互式卡片 / 向当前会话发消息 | 读 `spherse.runtime.sessionId`，调 `spherse.sendMessage`（如收集用户选择后提交回传，会话忙碌 reject `session_busy`） |\n'}]},{dir:"spherse-create-skill",files:[{relativePath:"SKILL.md",content:`---
name: spherse-create-skill
description: 当用户想要创建自定义 skill 时使用，涵盖 skill 的两个层级（project-level 与 agent-level）、标准目录结构与 SKILL.md 格式规范
---

# 创建自定义 Skill

Skill 是一段可被 agent 通过 \`load_skill\` 工具按需加载的指令（instructions）。你可以创建自己的 skill，将常用的写作规范、领域知识、工作流程封装成可复用的指令包。

## Skill 的两个层级

Skill 按作用范围分为两个层级：

| 层级 | 目录路径 | 作用范围 |
|------|----------|----------|
| **Project-level** | \`.spherse/skills/{skill-name}/\` | 项目内所有 agent 共享 |
| **Agent-level** | \`.spherse/agents/{agent-slug}/skills/{skill-name}/\` | 仅该 agent 私有 |

### 如何选择

- **Project-level**：适用于所有 agent 都应遵循的通用规范（如世界观术语表、项目写作风格、文件命名约定）。
- **Agent-level**：适用于某个 agent 专属的工作方式（如某个角色扮演 agent 的对话风格、某个助手 agent 的特定输出格式）。Agent-level skill 放在该 agent 自己的目录下，不污染其它 agent 的 skill 列表。
- 项目根目录的 \`.agents/skills/{skill-name}/\` 也会作为 project-level 兼容目录被载入。已有项目可以直接复用该目录；新建 Skill 时仍优先写入 \`.spherse/skills\`，因为 Skill Panel、安装与市场更新只管理这个主目录。

### 优先级

同名 skill 的优先级为 agent-level > \`.spherse/skills\` > \`.agents/skills\` > builtin。

### 如何获取 agent slug

创建 agent-level skill 时，需要知道目标 agent 的 slug（即 agent 目录名，形如 \`writer-a1b2c3\`）：

- **当前 agent 自身**：在你的 system prompt 的 \`<session-context>\` 块中，\`agent-slug: {slug}\` 即为当前 agent 的目录名。用它构造路径 \`.spherse/agents/{slug}/skills/{skill-name}/SKILL.md\`。
- **其它 agent**：询问用户目标 agent 的 slug，或查看 \`.spherse/agents/\` 目录下的子目录名。

## 标准目录结构

\`\`\`
{skill-name}/
├── SKILL.md              # 必需：YAML frontmatter + Markdown 指令正文
├── references/           # 可选：参考文档（如规范、模板说明）
│   └── style-guide.md
└── scripts/              # 可选：辅助模板或代码片段
    └── outline.md
\`\`\`

- **\`SKILL.md\`（必需）**：skill 的唯一入口，包含 frontmatter 和指令正文。
- **companion files（可选）**：\`SKILL.md\` 之外的任意文件会被自动枚举为该 skill 的附加文件。agent 加载 skill 时会获得文件清单，可用 \`read_file\` 按需读取。建议用 \`references/\`、\`scripts/\` 等语义化子目录组织。

## SKILL.md 格式

SKILL.md 由两部分组成：

### 1. YAML Frontmatter

文件开头使用 \`---\` 分隔的 YAML 块，**必须**包含两个字段：

| 字段 | 类型 | 说明 |
|------|------|------|
| \`name\` | string | skill 名称，**必须与目录名完全一致**，不可含 \`/\`、\`\\\`、\`:\`，不可以 \`.\` 开头 |
| \`description\` | string | 一句话描述 skill 的用途，agent 据此判断是否需要加载该 skill |

### 2. Markdown 指令正文

frontmatter 之后的 Markdown 内容即为 skill 的指令正文。这部分会在 agent 调用 \`load_skill\` 时被注入到上下文中，应写清：skill 的目标、具体规则、示例、注意事项。

### 完整示例

\`\`\`markdown
---
name: fiction-style
description: 项目统一的小说写作风格规范，包括人称、时态、对话格式与章节结构约定
---

# 小说写作风格规范

## 人称与视角

- 全文使用第三人称限制视角
- 每章聚焦单一 POV 角色

## 对话格式

对话使用中文引号，人物语言与动作描写分行：

> 林晓转身看向窗外。
> 「这件事，我需要再想想。」

## 注意事项

- 避免大段心理独白，通过动作和环境暗示情绪
\`\`\`

## 创建方式

使用 \`write_file\` 工具直接写入文件。\`write_file\` 会自动创建不存在的父目录。

### 创建 Project-level Skill

\`\`\`text
路径：.spherse/skills/{skill-name}/SKILL.md
\`\`\`

写入完整的 frontmatter + 指令正文即可。如需 companion files，用额外的 \`write_file\` 调用写入同目录下的文件。

### 创建 Agent-level Skill

\`\`\`text
路径：.spherse/agents/{agent-slug}/skills/{skill-name}/SKILL.md
\`\`\`

从你的 \`<session-context>\` 读取 \`agent-slug\`，替换 \`{agent-slug}\` 即可。

## 命名规范

- skill name 只用小写字母、数字和连字符（\`-\`），如 \`fiction-style\`、\`world-bible\`
- 不含 \`/\`、\`\\\`、\`:\`，不以 \`.\` 开头
- 目录名必须与 frontmatter 的 \`name\` 一致——skill 系统按目录名定位 \`SKILL.md\`，若两者不一致，该 skill 虽出现在 catalog 中却无法被 \`load_skill\` 加载

## 生效时机

skill 目录在每次 session 启动时被扫描并合并进 skill catalog。因此：

- **新创建的 skill** 会在下一个 session 启动时出现在所有（对应层级）agent 的 skill catalog 中，届时可通过 \`load_skill\` 加载。
- **当前 session 内**，你可以直接用 \`read_file\` 读取刚写好的 SKILL.md 来确认内容，但 \`load_skill\` 尚未感知到它（catalog 在 session 开始时已固定）。
- **更新已有 skill**：直接编辑对应的 SKILL.md，下次 session 生效。

## 注意事项

- 只覆盖你需要封装的指令，skill 应聚焦单一主题，避免把无关内容塞进同一个 skill
- \`description\` 要写得让 agent 能判断何时该加载它——描述应点明 skill 解决什么问题、适用于什么场景
- companion files 不要放敏感信息（如密钥），skill 文件可被项目内有读权限的 agent 读取
`}]}];export{n as PRESET_SKILL_SOURCES};
