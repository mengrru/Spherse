<div align="center">

# Spherse

中文｜[EN](README.en.md)

**造一个只属于你的世界，让 AI 住在里面。**

Spherse 是一个本地优先、可编程的个人 Agent Space：把数据、多个拥有独立性格与权限的 Agent、自动化触发器和可交互 HTML 小应用放进同一个空间里，随时在网页版或桌面端运行与分享。

[![Try Web App](https://img.shields.io/badge/Try%20Web%20App-spherse.app-171717?style=flat)](https://spherse.app)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

<img src="packages/landing/public/screenshots/screenshots-collage.png" alt="Spherse 应用截图" />

</div>

## 你可以用它搭什么？

Spherse 不预设唯一用途，它为你的创意提供数据、Agent 与界面的运行时底座：

- **沉浸式世界观 Playground**：把脑海里的故事大纲、角色档案、地图与设定结构化落盘；指挥 AI 搭一个故事里的**校园论坛**，再配一个社区管理员 Agent 每天定时发帖，让角色在论坛里自己长出支线剧情，或者随时做人设图鉴与角色扮演。
- **风格统一的私人电子手账 & 生活小 App**：随口让 AI 按你喜欢的审美生成待办、宠物打卡、书影音清单等轻量 HTML 小应用；数据持久化留在你的空间里，AI 可以直接读取这些记录，给你真正懂你的回应。
- **会主动工作的个人助手网络**：用 Cron 定时任务和自定义事件把多个 Agent 串起来——比如接入 MCP Server，每天固定时段在空间里收到一份为你定制的科技日报。
- **完整可分享的 Agent Space**：真正可复用和分发的单位不是一段 Prompt，而是包含 **数据 + Agent + Skill + 自动化 + 主题 + 交互界面** 的整个空间文件夹。

## 立即体验

### 方式一：网页版直接体验（无需安装）

直接访问 **[spherse.app](https://spherse.app)** 即可开启你的第一个空间：

- 完整运行时在本地 Worker + OPFS 中运行，数据依然留在你的设备里
- 支持内置快速开始引导、空间 `.zip` 导入导出与免费体验额度（也可使用自己的 API Key）

### 方式二：桌面客户端（完整本地能力）

如需直接操作本地文件夹、启用 `run_command` 终端工具、挂载本地 `stdio` MCP Server 或通过手机扫码远程连接，可前往 **[官网下载页](https://spherse.mengru.work/download)** 或 **[GitHub Releases](https://github.com/mengrru/Spherse/releases)** 下载桌面版：

- **macOS**：下载对应架构的 `.dmg` 文件并拖入“应用程序”
- **Windows**：下载 `.exe` 安装包并运行
- **Linux**：下载 `.AppImage`（赋予可执行权限后运行）或 `.deb` 安装包

> [!NOTE]
> 当前 macOS 版本尚未使用 Apple Developer 证书签名。首次打开时如果出现“已损坏”或“无法验证开发者”提示，请在终端执行：
>
> ```bash
> xattr -cr /Applications/Spherse.app
> ```

> [!NOTE]
> Ubuntu 23.10 及以上版本默认限制非特权 user namespace，Linux 版首次启动时若报 SUID sandbox 相关错误，请先执行以下命令后重试：
>
> ```bash
> sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
> ```

## 核心能力

### 多个独立 Agent，共享同一个数据空间

围绕一个空间创建多个分工不同的 Agent。它们共享空间文件，但各自拥有独立配置：

- 系统提示词与预载上下文
- 跨会话长期记忆（核心记忆常驻注入，长期记忆按需检索，随时可查看与编辑）
- 细粒度工具与文件访问权限
- 空间级共享 Skill、Agent 私有 Skill 与内置 Skill
- 独立的 MCP Server 连接（桌面端）
- 多个持久化 Session 与独立聊天主题

### HTML + UI SDK：从对话到真正可交互的应用

Spherse 内置安全沙箱隔离的 HTML 预览与宿主能力（首页、自定义侧边栏、浮动面板与聊天内嵌卡片），页面可通过 `window.spherse` UI SDK 调用运行时：

- `data.get` / `data.set` / `data.mutate` / `data.query`：读写空间内结构化 JSON 数据
- 创建 Agent Session、向指定 Session 发送消息、发出自定义事件触发 Agent
- 订阅 `file:update` / `session:update` / `agent:update` / `host:change` 实时联动界面
- 打开空间文件、唤起浮窗或分屏浏览

由此形成完整闭环：

> Agent 生成或更新内容 → HTML 呈现你的界面 → 你在页面里交互 → 页面反过来调用 Agent

### 事件驱动的自动化

Trigger 让 Agent 不必等你打开对话框：

- 使用 Cron 表达式按计划定时运行
- 响应来自用户、HTML 页面或其他 Agent 的自定义事件
- 在新 Session 或指定 Session 中执行并保留运行日志

### 网页版、桌面版与手机扫码访问

- **网页版**：免安装打开即用（基于 DedicatedWorker + OPFS 本地运行）
- **桌面版**：Electron 应用（macOS / Windows / Linux），支持直接读写本地文件、MCP 与外部插件
- **移动远程访问（PWA）**：通过带访问令牌的 Web 客户端与 Cloudflare Tunnel / 自定义域名，在手机上扫码连接你的桌面端

### 本地优先，数据由你掌控

- 空间内容以普通文件保存，Agent 配置使用 Markdown / YAML / JSON，会话与记忆采用分片 JSONL
- AI 文件访问受路径规范化与类别白名单策略约束，文件工具具备并发写保护
- 危险操作（终端命令、创建/修改 Agent 与 Trigger、未信任 MCP 工具等）默认需要人工确认

## 本地开发

环境要求：Node.js 22.19+（见 `.nvmrc`）。

```bash
git clone https://github.com/mengrru/Spherse.git
cd Spherse
npm install
npm run dev:desktop   # 启动桌面端开发模式（含上游 watch）
# 或
npm run dev:browser   # 启动浏览器本地版开发模式
```

常用命令：

```bash
npm run build         # 通过 Turborepo 按 DAG 并行构建所有 package
npm run verify        # lint + 依赖/文档/仓库卫生检查 + build + typecheck + 单测 + i18n 校验
npm run verify:e2e    # verify + Electron E2E
npm run verify:web-e2e # verify + Browser Playwright E2E
npm run dist          # 构建当前平台的桌面安装包
```

### 仓库结构

项目采用 npm workspaces（由 Turborepo 编排）外加独立 Go 云端服务：

| 模块 | 职责 |
| --- | --- |
| `@spherse/storage` | 零依赖跨平台存储契约与驱动（`FsPort`、OPFS 单队列驱动、`NodeFsPort`） |
| `@spherse/core` | Agent 运行时核心（Cordis 4.x fiber + 事件、JSONL 会话/记忆存储、工具与能力插件；根入口 browser-safe） |
| `@spherse/contracts` | 跨进程/跨端边界 TypeBox wire 协议与 parser |
| `@spherse/rpc` | browser-safe RPC 运行时、两级方法组基座、bus 通道与 `ChatSessionHub` |
| `@spherse/presets` | 内置 Skill、模板与预置快速开始内容 |
| `@spherse/sdk` | 注入内嵌 HTML iframe 的 UI SDK（`window.spherse`）与预览协议纯逻辑 |
| `@spherse/i18n` | 国际化基础设施与三语翻译资源 |
| `@spherse/server` | Fastify API 层（`/ws/rpc` 主通道 + 预览/上传/下载资源面与鉴权） |
| `@spherse/app` | Desktop / Browser / Web 三壳共享的 React Renderer 与五维 Feature Gate |
| `@spherse/desktop` | Electron 桌面壳（main / preload / IPC / 更新与托盘） |
| `@spherse/browser` | 浏览器本地版壳（DedicatedWorker 完整运行时 + Web Locks 单实例 + OPFS + 独立 HTML 沙箱） |
| `@spherse/web` | 移动端 Web/PWA 远程连接壳 |
| `@spherse/landing` | 项目官网与介绍页（[spherse.mengru.work](https://spherse.mengru.work)） |
| `services/cloud` | 独立 Go 平台控制面与 LLM 代理网关（Supabase Auth BFF、微积分账本、流式代理） |

详细架构与数据约定见 [`docs/official/`](docs/official/)，开发规范见 [`AGENTS.md`](AGENTS.md)。

## 技术栈

Electron · React · TypeScript · Fastify · Cordis · Go · pi-agent-core · pi-ai · MCP · Zustand · TanStack Query · Tailwind CSS

## License

[MIT](LICENSE)
