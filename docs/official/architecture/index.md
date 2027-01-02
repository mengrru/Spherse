# 架构总览

> 覆盖：Spherse 全局架构、package 与 `services/cloud` 边界、依赖方向、组合根链。
> 本文件回答「系统由什么组成、谁装配谁」；各域机制见同目录文档，按任务路由查 [`../README.md`](../README.md)。
> 目录级骨架见 [`../project-structure.md`](../project-structure.md)。

## 系统简述

Spherse 是本地运行的个人 Agent 运行时：多个拥有独立系统提示词、工具权限、Skill、MCP 与自动化能力的 Agent 围绕同一用户数据空间工作，并通过 HTML 与 UI SDK 构建可交互的 Agent Workspace。基于 Electron + React + Fastify，Agent 运行时为 pi-agent-core，LLM Provider 为 pi-ai。

## Package 边界

| Package | 职责 |
|---|---|
| `storage` | 零依赖存储契约与后端驱动（DAG 最底层）：根入口（`.`）与 `./opfs`（单队列 `OpfsDriver` / `OpfsFsPort`）为 browser-safe，`./node` 提供 Node.js `NodeFsPort`（[ADR-0024](../../dev/decisions/0024-storage-package-opfs-gateway.md)） |
| `core` | 纯 TS 核心逻辑（cordis fiber + 事件的 Agent 运行时）：项目数据、agent、session、skill、tool 与运行时；根入口 browser-safe，Node 专属经 `/node`；零 Electron / Fastify 依赖 |
| `contracts` | 跨进程边界 wire 协议（依赖 `core`）：HTTP / WS / RPC 的 TypeBox schema 与 parser，server 与 renderer 共用 |
| `sync` | browser-safe 空间云同步引擎（依赖 `storage` / `core` / `contracts`）：路径白名单、`project.yaml` 本地 `id` 保活、三方比对与冲突副本、结构化文件合并器、防回声与云同步 HTTP 客户端 |
| `rpc` | browser-safe RPC 协议运行时（依赖 `contracts` / `core`）：client / transport、两级派发、方法组基座、bus 通道、模型配置 store / 端口、marketplace 客户端与 chat hub |
| `presets` | 预置模板与静态内容，构建期经 sync 脚本生成 builtin skill 源码与预置 agent 常量 |
| `i18n` | locale catalog 与翻译纯函数（`.`）+ React 绑定（`./react`） |
| `server` | Fastify API 层：`/ws/rpc` 业务主通道（挂载 `@spherse/rpc` 方法组、模型配置与 hub）+ REST 资源面（preview / download / upload / attachments / images）、`ProjectRegistry` 与鉴权/Host 防护 |
| `sdk` | 被注入 iframe 的浏览器运行时（`window.spherse`，esbuild IIFE）与双端共享预览协议纯逻辑（`./preview`） |
| `app` | 共享 React renderer：路由、feature UI、查询缓存与 UI SDK 宿主桥 |
| `desktop` | Electron 桌面壳：main / preload / 生命周期，最终组合根所在 |
| `web` | 移动端 PWA 壳：经 `createWebHostBridge` 通过公网地址连接桌面 server（quick tunnel 或 manual 域名） |
| `browser` | 浏览器本地版壳：经 `createBrowserHostBridge` + Web Locks 单实例门禁在 DedicatedWorker 内跑完整 runtime，OPFS JSONL 存储 + SW 虚拟资源面（`SPHERSE_BROWSER_BASE` 参数化） |
| `landing` | Cloudflare Pages 项目介绍页（`about.spherse.app`，复用 `@spherse/i18n` 的类型与 locale 工具，自建 UI catalog） |

### 独立云端服务（`services/`，非 npm workspace）

| Service | 职责 |
|---|---|
| `services/cloud` | 独立 Go 平台控制面与 LLM 代理网关（独立 `go.mod` 与 CI，见 [ADR-0021](../../dev/decisions/0021-go-cloud-platform-supabase-bff.md)）：Supabase Auth GitHub OAuth BFF（`__Host-` Cookie + JWKS 本地验签 + Postgres `cloud` schema Session）、短期受限 Bearer Token（`POST /v1/auth/llm-token`）、微积分账本与防透支预扣（`GET /v1/credits/balance`）、OpenAI 兼容流式代理（`POST /v1/llm/chat/completions`）、空间云同步控制面（`/v1/spaces/**` CAS 提交/增量变更与 S3v4 R2 预签名）；跨语言契约在 `services/cloud/openapi.yaml` |

依赖方向单向收窄：

```
desktop / web / browser（壳）
   └→ app（renderer）→ contracts / rpc / core
desktop → server / core / contracts；server → rpc → contracts → core → storage；sync → contracts / core / storage
browser（DedicatedWorker）直接装配 rpc、core 与 storage/opfs；core/node 经 storage/node 装配 NodeFsPort
叶子库按需引用：storage → core、browser（测试含 server）；presets → core、app、browser；sdk → app、server、browser；i18n → app、desktop、browser、web、landing。
```

## 前端三壳复用

renderer 单份代码经 `HostBridge` 抽象在 `desktop`、`web`、`browser` 三个 `Surface` 上复用：`desktop` 经 `createElectronHostBridge`（IPC 全能力）、`web` 经 `createWebHostBridge`（HTTP/WS 远端连接）、`browser` 经 `createBrowserHostBridge`（DedicatedWorker 本地运行时）提供实现；功能可见性由五维 `feature-registry`（`surface × viewport × pointer × channels × runtimeCapabilities`）统一裁决。机制见 [frontend.md](frontend.md) 与 [ADR-0020](../../dev/decisions/0020-unified-surface-feature-gate.md)。

## 组合根链

```
desktop main
  → migrateLegacySettings()（幂等拆旧 settings + 应用 theme）
  → ensureServer()（内部组装 token / modelSettingsPath / appVersion / rpcDebug）
      → createMultiProjectServer(...)
          → createAgentHost()（core app ctx + models 服务）
          → 模型配置（@spherse/rpc/model-settings：store → applyModelSettings → fanout）
          → ProjectRegistry
              → register(root)：createProject（/node：Node storage + 内置与外部插件 → openProject）
                            → attachProjectRpc（项目级方法组挂到 handle.ctx）
          → attachAppRpc（宿主级方法组挂到 host.ctx）→ assertDisjointMethodNames
```

- `models` 服务与模型配置所有权在 server（desktop 仅注入 `modelSettingsPath` 与 token），见 [ADR-0015](../../dev/decisions/0015-settings-partitioned-persistence.md)
- 方法组分两级挂载（项目级随项目打开、宿主级随宿主启动），由来见 [ADR-0018](../../dev/decisions/0018-rpc-method-group-components.md)；派发与通道见 [server.md](server.md)
- browser 壳是独立组合根：DedicatedWorker 内运行 `createAgentHost()`，每项目经 `openProject` 以 OPFS + JSONL 装配内置插件（过滤 `mcp`，不含 `run_command` 与外部插件），并两级挂载 RPC（见 [desktop.md](desktop.md)）
- web 壳不是组合根：经 HTTP / WS 连接桌面 server，本地只持有连接信息与偏好
