<div align="center">

# Spherse

中文｜[EN](README.en.md)

**打造一个只属于你的世界。**

Spherse 是一个本地优先、可编程的个人空间：把你的文件、多个拥有独立性格与权限的 Agent、定时与事件自动化，以及可交互的 HTML 界面放进同一个文件夹里，随时在网页版或桌面端运行与分享。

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

直接访问 **[spherse.app](https://spherse.app)** 即可开启你的第一个空间：完整运行时和数据都在浏览器里，支持导入导出，可使用自己的 API Key。

### 方式二：桌面客户端

如需完整本地执行环境，可前往 **[官网下载页](https://spherse.mengru.work/download)** 或 **[GitHub Releases](https://github.com/mengrru/Spherse/releases)** 下载桌面版：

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

- **多 Agent 共享空间**：围绕同一空间文件协作，每个 Agent 拥有独立的系统提示词、工具与文件权限、跨会话长期记忆、Skill、MCP 连接与聊天主题。
- **HTML + UI SDK 交互闭环**：直接运行空间内沙箱隔离的 HTML（首页、侧边栏、浮窗与内嵌卡片），页面可通过 UI SDK 读写空间数据并调用 Agent，形成「Agent 更新内容 → HTML 呈现界面 → 用户交互 → 再次驱动 Agent」的闭环。
- **事件驱动自动化**：通过 Cron 定时任务和自定义事件让 Agent 主动运行，由用户、页面或其他 Agent 串联触发。
- **整空间可分享**：数据、Agent、Skill、自动化、主题与界面随空间文件夹一同分发，导入或打开后即可直接运行和扩展。
- **本地优先与安全边界**：文件与会话日志本地持久化，AI 访问受路径策略约束，敏感操作默认需要人工确认。
- **多端协同**：网页版打开即用，桌面版提供完整本地能力，并支持手机端通过 Web 客户端扫码远程访问桌面端。

## 本地开发

项目结构、启动命令、测试规范与架构说明见 [`AGENTS.md`](AGENTS.md) 与 [`docs/official/`](docs/official/)。

## 技术栈

Electron · React · TypeScript · Fastify · Cordis · Go · pi-agent-core · pi-ai · MCP · Zustand · TanStack Query · Tailwind CSS

## License

[MIT](LICENSE)
