---
name: spherse-guide
description: 当用户询问 Spherse 是什么、能做什么、如何开始或如何使用空间、Agent、会话、全局搜索、快捷链接、工具、Skill、MCP、触发器、HTML Workspace、数据应用、主题、图片、移动端与设置时使用；提供准确的产品能力介绍
---

# Spherse 使用指南

Spherse 是一个本地运行、开箱即用的个人 Agent 运行时。一个普通文件夹就是一个空间（Space，底层配置与 API 沿用 `project`），多个拥有独立提示词、工具、Skill、MCP、自动化和会话的 Agent 围绕同一份用户文件协作。Agent 还可以生成 HTML 页面，并通过 UI SDK 把文件、会话和数据能力组合成可交互的 Workspace。

## 核心概念

### 空间

空间就是用户磁盘上的普通文件夹（浏览器本地版存于 OPFS）：

```text
space-root/
├── AGENTS.md
├── 用户文件...
└── .spherse/
    ├── project.yaml
    ├── theme.css
    ├── skills/
    └── agents/
```

- 普通文件是空间主体，可继续使用外部编辑器和版本控制管理。
- `AGENTS.md` 是所有 Agent 共享的空间指令，用户与启用了文件写入工具（`write_file` / `edit_file`）的 Agent 都可以编辑；Agent 不可移动或经复制覆盖它。
- `.spherse` 保存空间 ID（`project.yaml`）、Agent、会话、主题、Skill、MCP、触发器等平台元数据。
- 桌面端可以同时打开多个空间，并从左下角空间切换菜单切换。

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

新建空间会自带一个预设 Agent「小助手」：通用型助手，默认开启除 `run_command` 外的全部工具，可随时在界面中修改或删除。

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

### 空间文件与内容浏览

桌面端 Files 区域支持浏览、新建、编辑、保存、删除文件和目录，也可以复制空间相对路径或将文件打开为多个浮窗。

Content Browser 支持：

- Markdown 与 YAML frontmatter
- HTML 预览和源码切换
- 图片预览
- 普通文本编辑与搜索
- 外部文件变化自动刷新
- 二进制文件交给系统默认应用打开

用户可在 Files 区域配置“AI 读取限制”，禁止 Agent 读取和写入指定空间路径。该策略不限制 `run_command` 启动的子进程。

### 全局搜索

在当前空间内同时搜索会话消息和文件，入口：左下角空间切换菜单 →「搜索」，或按 `⌘P` / `Ctrl P`。

- 聊天结果按消息内容匹配，显示会话标题、匹配片段和时间，点击跳转到会话中的对应消息
- 文件结果按路径模糊匹配，点击在 Content Browser 中打开
- 支持键盘操作：`↑` / `↓` 选择，`Enter` 打开

### 空间基本信息

左下角空间切换菜单 →「设置 → 基本信息」可查看和修改空间名称（1–64 字符，不支持控制字符；桌面端同时展示只读本地路径并支持复制/打开文件夹，改名不会重命名本地文件夹）。启用了 `manage_project_config` 工具的 Agent 也可通过 `read` 读取当前空间名称或通过 `update_name` 修改名称，修改后写入 `.spherse/project.yaml` 并实时同步到界面与导出文件名。

### 空间首页

空间根路由可以展示一个自定义 HTML 页面或图片（`html`、`png`、`webp`、`svg` 等常见格式），适合作为空间首页、导航入口、仪表盘或世界观导览。

配置方式：左下角空间切换菜单 →「设置 → 首页」→ 填写空间内相对路径，或者由启用了 `manage_project_config` 工具的 Agent 在对话中通过 `update_welcome_page` 设置（路径会经过校验，建议先确保目标文件已存在再更新配置）。清空配置可恢复默认；未显式配置时自动尝试空间根目录的 `index.html`。首页文件或 `project.yaml` 配置被修改后会自动刷新；文件缺失或加载失败时回退到默认空状态。

### 自定义侧边面板

空间左侧面板（Agent/session 列表、文件树与 Skill 面板区域）可以被一个空间内 HTML 页面整体替换（透明 iframe 渲染，约 260px 窄栏），适合作为常驻导航、快捷操作或状态面板。仅支持 `html` / `htm`，不支持图片。

配置方式：左下角空间切换菜单 →「设置 → 侧边面板」→ 填写空间内相对路径，或者由启用了 `manage_project_config` 工具的 Agent 在对话中通过 `update_side_panel` 设置（路径会经过校验，传 `null` 清除，建议先确保 HTML 文件已存在再更新配置）。配置后默认显示自定义面板，可通过左下角空间切换菜单中的「显示默认/自定义侧边面板」切换，每个空间独立记忆。配置清除或文件不可达时自动回落默认面板；面板 HTML 与 `project.yaml` 变更后自动刷新。

生成面板 HTML 前加载 `spherse-write-html`：面板为窄栏且背景透明（不设不透明 `body` 背景可透出应用侧边栏背景色；透明或暗色适配页面建议在 `:root` 声明 `color-scheme: light dark` 并随 `spherse.events.on("host:change")` 同步 `data-theme` 与对应 `color-scheme`，避免与宿主外观不一致被浏览器强涂不透明底色），SDK 全量可用但没有会话上下文——`spherse.runtime` 恒为 `null`，不要 `await spherse.getRuntime()`（永远不会 resolve）。

### 浮动面板

空间级全屏浮动 HTML 接入点，单个空间最多可配置 **20** 个浮动面板（仅支持 `html` / `htm`，不支持图片），平时无外框、背景透明悬浮在工作区之上，适合常驻状态条、小挂件、快捷工具或装饰元素。

- 配置方式：左下角空间切换菜单 →「设置 → 浮动面板」→ 添加、显示/隐藏、编辑名称与路径、重置位置或删除；也可以由启用了 `manage_project_config` 工具的 Agent 通过 `add_floating_panel` / `update_floating_panel` / `remove_floating_panel` 管理（建议先确保目标 HTML 文件已存在再添加），并可通过 `floating_panel_default_size`（`{ width, height }`，宽 `120–2400`、高 `80–1800`）与 `floating_panel_default_position`（`{ anchor: "top-left" | "top-right" | "bottom-left" | "bottom-right", offsetX?, offsetY? }`，边距 `0–4000` 默认 `20`）指定面板初始默认尺寸与停靠角落（未手动拖拽/缩放或点击「重置位置」时生效）。
- 外框唤出与交互：桌面端鼠标悬停约 250ms 在面板外缘自动浮出极简外框（可拖动位置、拉边缩放大小、刷新、隐藏或右键打开菜单），移出自动收起；移动端轻触面板唤出外框，点击面板外空白处收起。位置与尺寸按本机记忆，隐藏态会卸载面板释放资源。
- 编写浮动面板 HTML 前加载 `spherse-write-html`：不设不透明 `body` 背景即可透明悬浮；宿主 `<html>` 会按当前外观设置 `color-scheme: light | dark`，透明或暗色适配的面板 HTML 应在 `:root` 声明 `color-scheme: light dark` 并监听 `spherse.events.on("host:change")` 同步 `data-theme` 与对应 `color-scheme`（`light` / `dark`），确保浅色、暗色及手动切换外观下均保持透明且不闪白。SDK 全量可用且 `spherse.getHost().container === "floating-panel"`；同样没有会话上下文（`spherse.runtime` 恒为 `null`，不要 `await spherse.getRuntime()`）。

### 工具与审批

常见工具类别：

| 目的 | 工具 |
|---|---|
| 文件读取 | `read_file`、`list_files`、`search_content` |
| 文件修改 | `write_file`、`edit_file`、`move_file`、`copy_file` |
| 结构化数据 | `read_data`、`query_data`、`mutate_data` |
| 交互与展示 | `ask_user`、`render_card`、`generate_image` |
| 联网搜索与抓取 | `web_search`、`image_search`、`fetch_url`（需在设置中配置 DeepSeek API Key，请求发送给 DeepSeek 并按次计费；未配置时对模型不可见） |
| 文档 OCR | `ocr_document`（识别 PDF / Word / PPT / 图片文字，需配置 DeepSeek API Key，文件内容发送给 DeepSeek 并按页计费；未配置时对模型不可见） |
| 空间协作 | `load_skill`、`emit_trigger_event` |
| 记忆 | `memory_save`、`memory_recall`、`memory_delete`、`memory_core_append`、`memory_core_replace`（在 Agent 右键菜单「记忆」中开启后自动获得，无需在工具列表勾选） |
| 高级操作 | `run_command`、`manage_agent`、`manage_trigger`、`manage_project_config`（Agent 配置界面中三个 `manage_*` 合并为单一「管理空间」选项，勾选即同时启用） |

`run_command` 以及 `manage_agent` / `manage_trigger` 的写操作通常需要用户审批。`run_command` 以当前系统用户权限执行，没有 OS 级沙箱，文件访问限制也不约束其子进程；只应批准可信命令。YOLO 模式会跳过逐次审批，应谨慎启用。

### Skill

Skill 是 Agent 按需加载的工作说明或领域知识。system prompt 只注入 Skill 名称和描述，Agent 需要时通过 `load_skill` 读取正文，从而避免持续占用上下文。

Skill 分三层：

```text
agent-level > .spherse/skills > .agents/skills > builtin
```

- builtin：随 Spherse 发布，升级应用时更新
- 空间级（`project`）：主目录 `.spherse/skills/{name}/SKILL.md`，兼容载入 `.agents/skills/{name}/SKILL.md`
- agent-level：`.spherse/agents/{agent-slug}/skills/{name}/SKILL.md`

桌面端 Skills 区域可以浏览、创建和编辑空间 Skill，也可以从 ZIP 安装。创建自定义 Skill 时加载 `spherse-create-skill`。

当前专项内建 Skill：

- `spherse-create-ui-theme`：空间 UI 主题
- `spherse-create-agent-chat-theme`：Agent 聊天主题
- `spherse-use-ui-sdk`：HTML 中使用 `window.spherse`
- `spherse-build-data-app`：页面与 Agent 共同参与的数据应用
- `spherse-write-html`：生成 Spherse HTML 页面
- `spherse-create-skill`：创建自定义 Skill

### MCP 连接器

桌面端可从 Agent 右键菜单打开“连接器（MCP）”，为该 Agent 配置：

- stdio
- Streamable HTTP
- SSE

MCP 在首次向会话发送消息时懒连接，多个会话共享该 Agent 的连接。Server 提供的工具、instructions、resources 和 prompts 会合并到 Agent 能力中。单个 Server 连接失败不会阻断其他 Server。

MCP Server 可能执行本地程序或接收敏感 headers/env，只配置可信服务。配置保存在 Agent 的 `mcp.json`，LLM 文件工具不能读取它。

### 触发器与自动化

桌面端可从 Agent 右键菜单进入“触发器”，创建：

- 时间触发器：按 cron 周期执行
- 事件触发器：响应 HTML UI SDK 或 Agent 发出的自定义事件

触发器支持立即运行、启停、日志、完成通知，以及三种会话策略：复用专用会话、每次新建会话、发送到指定现有会话。

自动化在桌面端与应用内浏览器本地版运行时内执行（应用/标签页关闭后停止）。用户自定义事件名不能使用平台保留的 `sp:` 前缀。

### 记忆

每个 Agent 拥有跨会话的持久记忆（在 Agent 右键菜单「记忆」中开启），分两层：

- **核心记忆**：常驻注入的稳定事实（用户身份、偏好、长期约定），Agent 用 `memory_core_append` 追加、`memory_core_replace` 修剪；用户也可在记忆对话框中直接编辑
- **长期记忆**：条目化事实，Agent 用 `memory_save` 保存、`memory_recall` 关键词检索（支持中文）、`memory_delete` 清理错误条目

记忆是 Agent 私有的，保存在该 Agent 自己目录的 `memory/` 下；记忆内容是数据而非指令。

### 快捷链接

每个 Agent 可以配置一组快捷链接（空间内文件路径），显示为聊天窗口顶部的按钮，一键打开常用文件：

- 配置入口：Agent 配置界面「个性化」标签页，选择空间内文件；也可以让启用了 `manage_agent` 的 Agent 在对话中通过 `quick_links` 参数修改（全量替换，空数组清除）
- 按钮文本显示文件名（不含扩展名），悬浮显示完整路径
- 桌面端点击打开文件浮窗，移动端从聊天窗口顶部滑出文件面板

### HTML Workspace 与 UI SDK

HTML 可作为空间首页、自定义侧边面板、浮动面板、Content Browser 页面或聊天 HtmlCard。Spherse 会自动注入 `window.spherse`，页面不需要加载 SDK 脚本，也不应手写 `postMessage` wrapper。

HTML 可以：

- 感知宿主主题、语言、视口、所在容器与运行期能力（`getHost` / `host:change`）
- 在主视图、浮窗或分栏打开空间文件与会话
- 创建会话、向会话发送消息并查询运行状态
- 弹 toast、调用宿主确认框、写入剪贴板、上传与导出下载文件
- 触发 Agent 自动化事件
- 读取只读的空间、Agent、会话（含搜索与分页）和文件信息
- 读写并按 `$manifest` 查询/变更 `*.data.json`
- 订阅文件/目录、导航、宿主、会话与 Agent 变化

只有聊天 HtmlCard 能通过 `spherse.runtime` / `getRuntime()` 获得当前 `projectId`、`agentId` 和 `sessionId`；空间首页、自定义侧边面板、浮动面板和普通文件预览没有会话上下文。

生成或修改 HTML 前加载 `spherse-write-html`，查询 SDK 细节时加载 `spherse-use-ui-sdk`。

### 数据应用

页面和 Agent 可以围绕同一个 `*.data.json` 协作。推荐为增长型数据内嵌 `$manifest`，声明业务命名的 query 和 mutation：

- 页面用 `spherse.data.mutate`
- Agent 用 `query_data` / `mutate_data`
- 两者共享同一 mutation 和原子写入通道

这样可以避免 Agent 每次读取整个 JSON 浪费上下文，也能通过字段校验、自动 ID/时间和 item 级 mutation 提升写入准确性。构建论坛、任务板、模拟经营等数据型应用时加载 `spherse-build-data-app`。

### 主题

三类外观设置：

- 应用外观：设置中选择浅色、深色或跟随系统
- 空间主题：`.spherse/theme.css`，作用于整个空间工作区
- Agent 聊天主题：`.spherse/agents/{slug}/theme.css`，作用于该 Agent 的主聊天和浮动聊天

空间主题和 Agent 主题支持热重载。创建主题时使用对应内建 Skill，不要猜测 CSS token 或 `data-*` 选择器。

### 图片附件与图片生成

两种能力不要混淆：

- 聊天图片附件：用户上传图片作为模型输入，是否能理解取决于所选文本模型是否支持视觉输入。
- `generate_image`：Agent 调用图片 Provider 创建新图片，需要在设置中配置图片模型和 API Key。

生成图片会保存到 `.spherse/generated-images/` 并显示为聊天卡片，桌面端可将其导出到空间目录。

### 联网工具与文档 OCR

`web_search`（网页文本搜索）、`image_search`（以文搜图 / 以图搜图，结果以缩略图网格卡片展示）、`fetch_url`（抓取公开网页正文 Markdown）与 `ocr_document`（识别空间内 PDF / Word / PPT / 图片文字）均通过 DeepSeek 工具 API 实现，与 Agent 使用哪个文本模型无关，只要在设置中配置 DeepSeek API Key 即可在桌面端、Web 端和浏览器本地版使用。未配置 Key 时这些工具不会出现在模型可用工具中。已有空间的 Agent 需在配置界面勾选「联网搜索与抓取」或「文档 OCR 识别」。

### 移动端 Web

桌面端「设置 → 移动端」可启用远程访问：Quick 模式通过 Cloudflare Quick Tunnel 提供地址和二维码，Manual 模式自行配置反向代理和公开域名。手机端可远程聊天、浏览 Agent、会话、文件和 HTML。

Web 端不是独立运行时（桌面应用必须保持运行），可远程聊天、浏览与编辑空间文件、管理 Agent/触发器/MCP/记忆及交互式 HTML；不提供本地空间目录打开、关闭空间、本地文件外开、应用更新与桌面调试等桌面专属能力。URL、token 和二维码都是访问凭据，不应公开分享。

### 设置与调试

全局设置包括文本模型与 Provider API Key（含自定义 OpenAI-compatible Provider）、temperature/top-p、图片模型、语言外观、移动端访问和版本更新。

Debug Tools（开发模式直接可用，生产版从设置开启）提供 DevTools、renderer reload、流式日志、Turn Context 下载等。调试导出可能包含 system prompt、会话和空间内容，应视为敏感数据。

## 按目标推荐路径

| 用户目标 | 推荐路径 |
|---|---|
| 让 Agent 阅读和维护现有资料 | 打开资料目录 → 创建 Agent → 配置 Prompt、文件工具和上下文文件 → 新建会话 |
| 建立不同职责的协作团队 | 创建多个 Agent → 分别配置职责、工具和 Skill → 让它们围绕同一空间文件工作 |
| 固化重复工作方法 | 创建空间级（`project-level`）或 agent-level Skill → 为相关 Agent 启用 `load_skill` |
| 让 Agent 记住用户偏好或长期约定 | Agent 右键菜单 →「记忆」→ 开启 → 让它在会话中保存与检索记忆 |
| 接入外部系统或工具 | 从 Agent 右键菜单配置可信 MCP Server |
| 定时执行或响应页面事件 | 创建时间/事件触发器 → 选择会话策略 → 查看运行日志 |
| 创建空间首页或交互卡片 | 加载 `spherse-write-html` 和 `spherse-use-ui-sdk` |
| 创建论坛、看板、游戏等数据应用 | 加载 `spherse-build-data-app`，设计 manifest 后同源生成数据、页面和 Agent |
| 定制空间或聊天外观 | 加载对应主题 Skill，写入空间或 Agent 的 `theme.css` |
| 一键打开常用文件 | Agent 配置界面「个性化」→ 添加快捷链接 → 聊天窗口顶部点击按钮打开 |
| 找回某段对话或文件 | 左下角空间切换菜单 →「搜索」或按 `⌘P` → 点击结果跳转到对应消息或文件 |
| 在手机上继续聊天 | 桌面端启用移动访问 → 扫码连接 → 保持桌面应用运行 |

## 常见问题

### 为什么 Agent 不能使用某个工具？

检查 Agent profile 是否显式启用了该工具。工具存在于 Spherse 不代表每个 Agent 自动拥有它；文件工具还受空间 AI 访问限制约束。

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

只有聊天 HtmlCard 有 runtime context。空间首页、自定义侧边面板和 Content Browser 中的 HTML 没有当前 `sessionId` 或 `agentId`。

### 为什么数据文件发生覆盖？

不要把增长型数组整体通过 `data.set` 写回。页面和 Agent 应共享 `$manifest` mutation，分别使用 `spherse.data.mutate` 和 `mutate_data`；对依赖先前读取状态的读改写操作，可携带 `ifVersion` 乐观锁（页面通过 `spherse.data.read` / `data.query` 或 `withVersion: true` 拿到版本），遇 `version_conflict` 时重读合并后重试。

### Spherse 会把空间上传到云端吗？

空间和运行时元数据以本地文件为主。与模型 Provider、MCP Server、外部链接或移动端 tunnel 交互时，相关数据会发送到用户配置的外部服务；应根据服务条款和数据敏感性选择配置。
