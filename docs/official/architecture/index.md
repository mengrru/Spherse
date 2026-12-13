# 架构总览

> 覆盖：Spherse 全局架构、package 边界与依赖方向、组合根链。
> 本文件回答「系统由什么组成、谁装配谁」；各域机制进入同目录对应文件，按任务路由查 [`../README.md`](../README.md)。
> 各 package 的目录级细节见 [`../project-structure.md`](../project-structure.md)。

## 系统简述

Spherse 是本地运行的个人 Agent 运行时：多个拥有独立系统提示词、工具权限、Skill、MCP 与自动化能力的 Agent 围绕同一用户数据空间工作，并通过 HTML 与 UI SDK 构建可交互的 Agent Workspace。基于 Electron + React + Fastify，Agent 运行时为 pi-agent-core，LLM Provider 为 pi-ai。

## Package 边界

| Package | 职责 |
|---|---|
| `core` | 纯 TS 核心逻辑（cordis fiber + 事件的 Agent 运行时）：项目数据、agent、session、skill、tool、运行时；根入口 browser-safe，Node 专属能力经 `/node` 子路径；零 Electron / Fastify 依赖 |
| `contracts` | 跨进程边界 wire 协议：HTTP / WS 的 typebox schema + parser，server 与 renderer 共同依赖 |
| `rpc` | RPC 协议运行时（依赖 contracts 与 core）：client / transport、连接处理与两级派发、browser-safe 方法组基座（带 `inject` 的对象组件）、bus 通道组件、模型配置 store / 端口、marketplace HTTP 客户端与 chat hub；整包 browser-safe，被 server / browser / app 消费 |
| `presets` | 预置模板与静态内容，构建期经 sync 脚本生成可导入常量（builtin skill 源码、预置 agent；提示词模板已迁往 spherse-assets 提示词模板市场，经 OSS 下发） |
| `i18n` | locale catalog 与翻译纯函数（`.`）+ React 绑定（`./react`） |
| `server` | Fastify API 层：`/ws/rpc` 业务主通道（挂载 `@spherse/rpc` 的方法组、模型配置与 hub）+ REST 资源面（preview/download/upload/attachments/images；业务面 REST 路由已删除）、ProjectRegistry 与鉴权/host 防护 |
| `sdk` | 被注入 iframe 的浏览器运行时（`window.spherse`），esbuild 单文件 IIFE |
| `app` | 共享 React renderer：路由、feature UI、查询缓存、UI SDK host 桥 |
| `desktop` | Electron 桌面壳：main / preload / 生命周期，最终组合根所在 |
| `web` | 移动端 PWA 壳：`WebHostBridge`，经公网地址连接桌面 server（quick 模式 tunnel 或 manual 自填域名） |
| `browser` | 浏览器本地版壳：`BrowserHostBridge`，无 server 进程——经 Web Locks 单实例门禁在 DedicatedWorker 内跑完整 runtime，全部项目/会话/记忆统一经 OPFS 存储（JSONL + `createSyncAccessHandle` 原地追加），资源面走 SW 虚拟路由（`/dev/browser/` 部署经 `SPHERSE_BROWSER_BASE` 参数化） |
| `landing` | GitHub Pages 项目介绍页（复用 `@spherse/i18n` 的类型与 locale 工具，自建 catalog） |

### 独立云端服务（`services/`，非 npm workspace）

| Service | 职责 |
|---|---|
| `services/cloud` | 独立 Go 平台控制面与网关（独立 `go.mod` 与 CI，决策见 [ADR-0021](../../dev/decisions/0021-go-cloud-platform-supabase-bff.md)）：提供 Supabase Auth GitHub OAuth BFF（`__Host-` 生产会话 Cookie + ES256/RS256 JWKS 本地验签 + Postgres `cloud` schema 服务端 Session）、短期受限 LLM Proxy Bearer Token（`POST /v1/auth/llm-token`）、微积分账本与并发防透支预扣（`GET /v1/credits/balance`）及 OpenAI 兼容流式 LLM 代理（`POST /v1/llm/chat/completions`，当前接入 DeepSeek `deepseek-flash`）；跨语言契约经 `services/cloud/openapi.yaml` 与 `@spherse/contracts` 对齐 |

依赖方向单向收窄：

```
desktop / web / browser（壳）
   └→ app（renderer）→ contracts / rpc / core
desktop → server → rpc → contracts / core；browser 的 DedicatedWorker 直接装配 rpc
叶子库被上层按需引用：presets → core 与 app；sdk → app 与 server；i18n → app、desktop、web 与 landing。
```

## 前端三壳复用

renderer 单份代码经 `HostBridge` 抽象在 `desktop`、`web`、`browser` 三个 `Surface` 上复用：`desktop` 提供 `ElectronHostBridge`（IPC 全能力），`web` 提供 `WebHostBridge`（HTTP/WS 远端连接），`browser` 提供 `BrowserHostBridge`（DedicatedWorker 本地运行时）；功能可见性统一由四维 `feature-registry`（`surface × viewport × pointer × runtimeCapabilities`）裁决。机制见 [frontend.md](frontend.md) 与 [ADR-0020](../../dev/decisions/0020-unified-surface-feature-gate.md)。

## 组合根链

```
desktop main
  → migrateLegacySettings()（幂等拆旧 settings + 应用 theme）
  → ensureServer({ modelSettingsPath, auth: { accessToken: getServerToken() } })
  → createMultiProjectServer({ rpcDebug: !app.isPackaged })
      → createAgentHost()（core app ctx + models 服务）
      → 模型配置（@spherse/rpc/model-settings：store → applyModelSettings → fanout）
      → ProjectRegistry
          → register(root)：createProject（/node：Node storage + 内置插件 + 外部插件 → openProject）
                        → attachProjectRpc（项目级方法组挂到 handle.ctx）
      → attachAppRpc（宿主级方法组挂到 host.ctx）→ assertDisjointMethodNames
```

- models 服务与模型配置所有权在 server（desktop 只注入 `modelSettingsPath` 与 token）；见 [ADR-0015](../../dev/decisions/0015-settings-partitioned-persistence.md)
- 方法组分两级挂载（项目级随项目打开、宿主级随宿主启动），由来见 [ADR-0018](../../dev/decisions/0018-rpc-method-group-components.md)；派发与通道见 [server.md](server.md)
- browser 壳是另一个组合根：DedicatedWorker 内一个 `createAgentHost()`，每个项目经 `openProject` 以 OPFS storage（默认 JSONL store）装配同一套组件，RPC 同样经 `attachAppRpc` / `attachProjectRpc` 两级挂载（装配链见 [desktop.md](desktop.md)）
- web 壳不是组合根：它经 HTTP / WS 连接桌面 server，本地只持有连接信息与 locale 偏好
