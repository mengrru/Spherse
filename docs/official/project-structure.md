# 项目目录索引

> 覆盖：全仓库 2–3 级目录骨架（workspace packages、独立服务、根脚本、文档与 CI）。
> 包内编码规范见对应 `README.md`，跨包契约见 [architecture/index.md](architecture/index.md)。
> 仅在新增/移动/删除 package、service、根脚本或包内顶层模块目录时更新；`.agents/` 与 `.opencode/` 不记录于此。

```
spherse/
├── packages/
│   ├── storage/                      # @spherse/storage — 零依赖存储契约（FsPort）与后端驱动（./opfs、./node）
│   │   ├── README.md                 # 包级守则与 OPFS / Node 后端约束
│   │   └── src/
│   │       ├── opfs/                 # /opfs 子路径：OpfsDriver 单队列驱动与 OpfsFsPort
│   │       ├── node/                 # /node 子路径：NodeFsPort（Node.js 文件系统后端）
│   │       └── __tests__/            # 导出快照、FsPort 契约（Node + OPFS）与 DedicatedWorker 并发压测
│   ├── core/                         # @spherse/core — Agent 运行时核心（browser-safe 根入口 + /node 子路径）
│   │   ├── README.md                 # 包级守则与新增能力步骤
│   │   └── src/
│   │       ├── host/                 # 装配层：createAgentHost / openProject / platform-storage / presets
│   │       ├── services/             # 核心聚合服务（models / project / access / agents / sessions / session）
│   │       ├── bridge/               # pi-agent-core 桥接与事件/增量管线
│   │       ├── plugins/              # 内置 browser-safe 能力插件（TOOL_PLUGINS + SERVICE_PLUGINS）
│   │       ├── store/                # 存储端口与共享 JSONL 实现（session / memory / config / zip）
│   │       ├── node/                 # /node 子路径：createProject、sqlite 迁移器、run_command、外部插件加载与 OS 路径
│   │       ├── utils/                # 路径安全、写互斥、frontmatter、图片魔数、fflate zip
│   │       └── __tests__/            # Vitest（node + browser 双 project）
│   ├── presets/                      # @spherse/presets — 内置模板、预置 agent 与 builtin skill
│   │   ├── README.md                 # sync 产物与维护守则
│   │   ├── presets.json              # 预置 skill 与 agent 清单
│   │   ├── templates/                # agent / theme / AGENTS.md / quickstart 模板源文件
│   │   ├── skills/                   # 7 个内置只读 skill 源（SKILL.md）
│   │   ├── scripts/                  # sync-templates.mjs（构建期生成 TS 常量）
│   │   ├── src/
│   │   │   └── generated/            # 构建时生成（不入版本库）
│   │   └── __tests__/                # sync 脚本单测
│   ├── i18n/                         # @spherse/i18n — 国际化基础设施与三语 catalog
│   │   ├── README.md                 # 翻译基准与逐条注释规范
│   │   ├── scripts/                  # check-i18n.mjs（三语 key 与插值校验）
│   │   └── src/
│   │       ├── locales/              # zh-CN（基准）/ zh-TW / en
│   │       └── __tests__/            # 翻译与格式化单测
│   ├── sdk/                          # @spherse/sdk — 注入 HTML iframe 的 window.spherse 运行时
│   │   ├── scripts/                  # esbuild IIFE 构建脚本
│   │   └── src/
│   │       ├── runtime/              # SDK 宿主通信、action/data/event 运行时实现
│   │       └── __tests__/            # SDK 协议与注入单测
│   ├── contracts/                    # @spherse/contracts — 跨进程 HTTP/WS/RPC/IPC TypeBox schema、parser 与类型
│   │   ├── README.md                 # 契约导出与边界校验守则
│   │   └── src/
│   │       ├── rpc-methods.ts        # 全量 RPC 方法 params/result schema 单一来源
│   │       └── __tests__/            # schema 与 parser 单测
│   ├── sync/                         # @spherse/sync — browser-safe 空间云同步引擎（三方比对 / 冲突副本 / 合并器 / 云客户端）
│   │   ├── README.md                 # 包边界、状态隔离与安全不变量守则
│   │   └── src/
│   │       ├── testing/              # ./testing 子路径：MemoryFsPort、MemorySyncStateStore 与 FakeCloudSyncServer
│   │       └── __tests__/            # 路径分类、YAML 保活、合并器、状态机与乱序压测
│   ├── rpc/                          # @spherse/rpc — browser-safe JSON-RPC 2.0 + bus + chat hub 运行时
│   │   ├── README.md                 # 入口分层、方法组与两级派发守则
│   │   └── src/
│   │       ├── client/               # RpcClient 与 transport 抽象
│   │       ├── host/                 # RpcDispatcher 与连接处理
│   │       ├── registry/             # 两级方法/通道挂载与可选组校验
│   │       ├── methods/              # 18 个基座方法组（12 项目级 + 6 宿主级）
│   │       ├── bus/                  # agent / session / trigger / fs-watch / sync 通道组件
│   │       ├── chat/                 # ChatSessionHub、replay 与 wire projector
│   │       ├── model-settings/       # 模型配置 store、port 与 runConfig 扇出
│   │       ├── marketplace/          # skill / project / prompt 市场 HTTP 客户端
│   │       └── __tests__/            # 基座组契约、导出快照与方法表一致性测试
│   ├── server/                       # @spherse/server — Fastify API 层（/ws/rpc + REST 资源面）
│   │   ├── README.md                 # 域组织、鉴权边界与测试守则
│   │   └── src/
│   │       ├── rpc/                  # /ws/rpc 装配、/api/rpc-debug 与 server 专属组/通道
│   │       ├── routes/               # REST 资源面（preview / download / upload / attachments）与 connection/info
│   │       ├── middlewares/          # auth / cors / host-guard 请求边界防护
│   │       ├── lib/                  # 无依赖工具（debug-sink）
│   │       └── __tests__/            # 路由契约、写门面与组合根测试
│   ├── app/                          # @spherse/app — 共享 React renderer（桌面/Web/Browser 三壳复用）
│   │   ├── README.md                 # 前端架构、状态分层、样式与测试必读守则
│   │   └── src/
│   │       ├── features/             # 28 个自治业务域（清单见 docs/official/architecture/frontend.md）
│   │       ├── pages/                # 薄路由 adapter（Onboarding / Project / Chat / Content / Browser）
│   │       ├── layouts/              # ProjectScope、运行时桥与 project-lifecycle 清理编排
│   │       ├── stores/               # 全局与跨 feature Zustand store
│   │       ├── queries/              # TanStack Query key 与失效策略
│   │       ├── context/              # HostBridge / Project 等只读 DI Context
│   │       ├── ui-sdk/               # HTML 卡片宿主桥、限流、handlers 与事件桥
│   │       ├── hooks/                # 跨 feature 共享 hooks（视口、指针、主题、侧栏）
│   │       ├── components/           # 通用基础 UI 与 shadcn primitives
│   │       ├── lib/                  # RPC/API 客户端、feature-registry、HTML 沙箱与工具
│   │       └── test/                 # Testing Library 渲染与 mock 共享夹具
│   ├── desktop/                      # @spherse/desktop — Electron 桌面壳与最终组合根
│   │   ├── electron.vite.config.ts   # electron-vite 配置（renderer root 为 packages/desktop/src）
│   │   ├── electron-builder.yml      # macOS / Windows 打包与自动更新配置
│   │   ├── electron/                 # 主进程：窗口守卫、IPC、settings、server 启停、托盘与更新
│   │   ├── src/                      # 桌面 renderer 入口与 Electron HostBridge 工厂
│   │   ├── build/                    # 打包图标与签名资源
│   │   ├── resources/                # 运行时静态资源
│   │   └── e2e/                      # Electron Playwright E2E 与打包 smoke 测试
│   ├── browser/                      # @spherse/browser — 浏览器本地版壳（DedicatedWorker + OPFS + SW）
│   │   ├── public/                   # PWA manifest 与静态资源
│   │   ├── src/
│   │   │   ├── worker/               # DedicatedWorker 内 BrowserRpcApp、OPFS 注册表与专属 RPC 组
│   │   │   ├── client/               # Worker RPC transport、SW 预览桥、单实例锁与生命周期协调器
│   │   │   ├── sandbox/              # HTML 卡片隔离宿主与 OPFS 预览路由
│   │   │   ├── sw/                   # Service Worker 入口导航 Network-First、虚拟资源面与预览拦截
│   │   │   ├── auth/                 # 云端 OAuth 登录与会话集成
│   │   │   └── __tests__/            # Vitest（node + browser 双 project）
│   │   └── e2e/                      # Browser Playwright E2E
│   ├── web/                          # @spherse/web — 移动端 PWA 壳（远程连接桌面 server）
│   │   ├── public/                   # PWA manifest 与 sw-update-handler.js
│   │   └── src/
│   │       ├── pages/                # 扫码/手动/深链连接与断开引导页
│   │       ├── test/                 # jsdom 类型声明（jest-dom.d.ts）
│   │       └── __tests__/            # Vitest 连接、版本守卫与 SW 更新单测
│   └── landing/                      # @spherse/landing — Cloudflare Pages 项目介绍页（about.spherse.app）
│       ├── README.md                 # 文案分层（UI chrome vs 三语长文）与开发命令
│       ├── public/                   # 静态资源与图标
│       └── src/
│           ├── components/           # 介绍页各区块组件与文档渲染器
│           ├── content/              # 三语 Markdown 长文（非 @spherse/i18n）
│           ├── data/                 # 站点数据与发布下载元数据
│           ├── i18n/                 # 独立 landing UI catalog（复用 @spherse/i18n 类型与 locale 工具）
│           └── lib/                  # release manifest 解析与下载链接探测
├── services/
│   └── cloud/                        # 独立 Go 平台控制面与 LLM 代理网关（非 npm workspace）
│       ├── cmd/                      # 可执行入口（cloud API server）
│       ├── internal/                 # config / db / supabase / session / credits / llm / blobstore / sync / httpapi / crypto / reqlog
│       ├── cloudflare/               # Cloudflare Containers 部署配置与 README
│       ├── openapi.yaml              # 跨语言 HTTP API 契约
│       ├── Dockerfile                # Go 1.26 生产镜像构建
│       ├── go.mod                    # Go 模块声明
│       └── go.sum                    # Go 依赖校验和
├── scripts/
│   ├── build-changelog.mjs           # 发版 CI 用：拉取 GitHub releases 生成更新日志
│   ├── check-bundle-size.mjs         # 构建后各端首屏与 Worker 包体预算检查
│   ├── check-deps.mjs                # 全仓依赖卫生、版本一致与 DAG 拓扑序校验
│   ├── check-docs.mjs                # 文档链接、目录树、单一来源计数与写作预算校验
│   └── check-repo-hygiene.mjs        # 阻断命中仓库 .gitignore 的文件被 git 跟踪
├── docs/
│   ├── official/                     # 与代码同步的正式架构、数据、测试与术语文档
│   │   ├── README.md                 # 按任务路由索引与写作规范
│   │   ├── architecture/             # 11 篇按域拆分的架构契约文档
│   │   ├── data-conventions.md       # 数据文件格式、存储位置与市场/卡片/媒体协议
│   │   ├── testing.md                # 测试分层、选型规则与验证链
│   │   ├── glossary.md               # 跨包核心术语表
│   │   └── project-structure.md      # 本文件
│   └── dev/                          # 历史过程记录（默认由 .ignore 屏蔽）与活文档 backlog / ADR
│       ├── backlog.md                # 活待办清单（完成即删）
│       ├── decisions/                # 架构决策记录（ADR）
│       ├── features/                 # 特性设计与计划归档
│       ├── infra/                    # 基础设施设计与计划归档
│       ├── bugfix/                   # 缺陷分析归档
│       └── investigation/            # 调研报告归档
├── .github/
│   ├── workflows/                    # PR CI、E2E、Cloud CI、Pages/Browser/Cloud 部署与发版流水线
│   └── dependabot.yml                # GitHub Actions 依赖定期更新配置
├── .husky/                           # pre-commit 钩子（执行 npm run lint）
├── .ignore                           # 默认屏蔽 docs/dev 历史噪音（放行 backlog.md 与 decisions/）
├── AGENTS.md                         # Coding Agent 与开发者总入口、命令速查与红线
├── package.json                      # 根 workspace 清单与构建/校验脚本
├── turbo.json                        # Turborepo v2 根任务编排与缓存策略
└── eslint.config.js                  # ESLint 9 flat config（含 cordis / 样式 / 边界规则）
```
