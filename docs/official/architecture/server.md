# Server 层架构

> 覆盖：Fastify 组合根与生命周期、鉴权模型（always-on token / 认证制 CORS / Host 校验）、RPC 通道（`/ws/rpc`）、REST 资源面、preview/download、data 方法与日志。
> core 侧机制见 [core.md](core.md)；chat wire 协议见 [chat.md](chat.md)；contract 绑定规范见 `packages/server/README.md`；desktop 启动链见 [desktop.md](desktop.md)。

## 组合根与生命周期

- `createMultiProjectServer({ auth?, port?, appVersion?, modelSettingsPath?, rpcDebug? })` 创建单实例，返回 `{ fastify, registry, logger, addAllowedHosts, removeAllowedHosts, close }`
- **初始化顺序**：logger → appVersion → Fastify（debug 级 + query redact）→ Host hook → CORS hook → websocket → multipart（5MB）→ errorHandler → `ChatSessionHub`
  - 装配核心：`createAgentHost` → `createNodeModelSettingsStore` + `applyModelSettings` → `createRunConfigFanout` → `ProjectRegistry` → `fanout.onRunConfigChange` → `createModelSettingsPort`
  - 挂载通道：`attachAppRpc` → `assertDisjointMethodNames` → auth hook → 资源面与 connection 路由 → `/ws/rpc`（`rpcDebug: true` 时先挂 `/api/rpc-debug`）
  - 启动中途抛错：`rollbackServerStartup`（`shutdown.ts`）依次 `host.dispose` → `chatHub.close` → `fastify.close`（单步失败仅记日志）并重抛原错
  - onRequest 钩子注册在根实例，顺序固定 Host → CORS（OPTIONS 直接 204）→ auth
- **端口**：默认固定 `53972` 仅绑 `127.0.0.1`，`EADDRINUSE` 回退 OS 随机端口
- **desktop 启动链**：`app.whenReady` → `migrateLegacySettings()` → `ensureServer()` → 重放项目与动态 host
  - `ensureServer()` 内部组装 `getServerToken()`、`modelSettingsPath`、`appVersion` 与 `rpcDebug: !app.isPackaged` 传给 `createMultiProjectServer`
  - regenerate token 重建 server 后，由 `syncAllowedHosts()` 按当前 `mobileAccess` 状态重放动态 host
- **关停链**：tunnel stop → `server.close(options?)`（幂等共享 Promise，唯一关停入口，见 [ADR-0012](../../dev/decisions/0012-chat-hub-lifecycle-ownership.md)）
  - 顺序：`previewTickets.clear()` → `chatHub.close()` → `registry.removeAll()`（allSettled）→ `fastify.close()` → `host.dispose()`，各阶段由 `settleWithin`（默认 10s）隔离
  - `serverCloseBudgetMs(stageTimeoutMs)`（`shutdown.ts` 导出）= 阶段数 × 阶段超时，供 desktop 推导看门狗（见 [desktop.md](desktop.md)）

## ProjectRegistry 与模型配置

- `ProjectRegistry` 维护 `Map<projectId, ProjectRecord>`（冻结 `{ projectId, handle, rpc }`）：
  - `register`：`createProject`（`runConfig` 取 `fanout.defaults()`）→ `attachProjectRpc` → 写入 map；按 resolved root 去重、pending Promise 防并发；`projectId` 冲突时重生成 8 位 nanoid 并写回 `project.yaml`
  - `remove`：先摘除 map（新请求 404）→ `closeProject(handle, chatHub)`（hub 收口 + `handle.fiber.dispose()`）；removal barrier 让同 root 并发 `register` 等待旧项目完全关闭后再建
  - `records()` 供 runConfig 扇出与 `connection.capabilities` 读活表；`createAgentHost().models` 为进程唯一实例，运行期不 re-provide
- **模型配置**（见 [ADR-0015](../../dev/decisions/0015-settings-partitioned-persistence.md)）：归一化、store、端口与 fanout 均在 `@spherse/rpc/model-settings`，server 只提供 Node 文件适配器 `createNodeModelSettingsStore`
  - 适配器 tmp+rename 原子写 JSON（`ENOENT` 静默回退默认，解析/归一化失败记 warn；无 `filePath` 为纯内存 store）
  - `get()`/`sanitize()` 同步读内存；`applyUpdate()` 串行先落盘成功再改内存
  - **write-only key**：`sanitize()` 只返回 `configured` 布尔；PUT 时 `apiKey` 缺省保持、空串清除、非空设置；非 secret 字段全量替换，`customProviders` 缺省保持
  - PUT 链（`createModelSettingsPort.apply`）：落盘 → `models.configure`（不写 `process.env`）→ `fanout.onRunConfigChange` → 返回 sanitized 视图
  - fanout：始终向已打开项目下发 `defaultModel || undefined`（清空时清除项目级默认）及 `sampling`/`thinkingLevel`；启动时先调一次 `fanout.onRunConfigChange` 设新开项目默认值（`__tests__/create-server.test.ts` 钉住）

## 鉴权模型

安全模型由 [ADR-0010](../../dev/decisions/0010-server-auth-model.md) 确立 = **loopback 绑定 + always-on access token + Host 校验**。

- **always-on token**：desktop 端 `getServerToken()` 恒有值（读取链：`serverToken` → `mobileAccess.token` → 生成持久化），auth hook 恒注册；仅独立测试可省略 auth
  - 公开路径仅 `/health` 与 `/api/connection/info`；脚本裸调本地 API 从 desktop settings 读 `serverToken`
  - 凭据呈现优先级：HTTP `Authorization: Bearer` → query `token` → preview 路径凭据（`/preview/__ticket/<ticket>/...`）
    - 隔离决策见 [ADR-0023](../../dev/decisions/0023-html-iframe-sandbox-isolation.md)
  - WS 仅接受主 token query `token`；`verifyPresentedToken` 经 `timingSafeEqual` 校验主 token；Scoped Preview Ticket 仅允许对应项目的 `GET`/`HEAD` 预览，拒绝其他 `/api/*` 与 `/ws/rpc`
- **认证制 CORS**（`middlewares/cors.ts`）：OPTIONS 反射放行 204；有效主 token 设 `ACAO: <Origin>` + `Vary: Origin`；有效 Preview Ticket（或无 auth 预览）设 `ACAO: *` 支撑 Opaque iframe；永不设 credentials
- **Host 校验**（`middlewares/host-guard.ts`）：静态 `localhost`/`127.0.0.1`/`[::1]` + 动态集（tunnel `publicUrl` / manual `publicDomain`），缺失或不可解析一律拒绝；覆盖 WS upgrade（WS 不做 Origin 校验）
- quick 模式经 Cloudflare tunnel 暴露 loopback；token 轮换重建 server 实例

## 路由与 contracts

业务 API 全走 `/ws/rpc`；Fastify 只承载资源面、`connection` REST（供 `packages/web` 握手与版本协商）与调试入口：

- **资源面**：preview / download / upload / attachments，由浏览器原生加载器直取（desktop 走 Fastify，browser 走 SW 虚拟路由，见 `docs/dev/infra/2026-11-22-browser-resource-plane/design.md`）
- **调试入口** `POST /api/rpc-debug`（`rpc/debug-gateway.ts`）：仅 `rpcDebug === true` 时注册（desktop 传 `!app.isPackaged`），复用同一 dispatcher 与鉴权
- `routes/index.ts` 聚合注册；项目级路由 `/api/projects/:projectId/...` 由 preHandler 注入 `req.project`（miss 404），全局路由不经过它

| 域 | 端点概要 |
|---|---|
| connection | 全局：连接信息（`/api/connection/info`，供 `packages/web` 握手与版本协商） |
| preview / download | 预览文件服务 / 任意类型流式下载（见下节） |
| attachments | 附件上传（图片 png/jpeg/webp ≤5 MiB；`kind="file"` 通用文件 ≤100 MiB；删除走 RPC `attachments.delete`） |
| upload | 通用上传（per-route 100MB，超限 `UPLOAD_ERROR_CODES.FILE_TOO_LARGE`，经 `project` 写门面 `assertUploadDir`/`uploadFile` 拒 `.spherse` 并互斥重命名） |

- **错误映射**：`NotFoundError`→404、`ValidationError`→400、`AccessDeniedError`→403、`ConflictError`→409、schema 校验→400、未知路由→404、兜底→500
- **contracts 机制**（[ADR-0007](../../dev/decisions/0007-contracts-in-code.md)）：`@spherse/contracts` 导出 `schemas`、`parseContract`/`parseApiResponse`、全部 `Static<>` 类型与 WS/RPC parser
  - 规则见 [contracts README](../../../packages/contracts/README.md)；server 选 Fastify `schema` 或 `parseContract`，renderer 业务 RPC 走 `TypedRpcClient`、资源面走 `parseApiResponse`

## WebSocket（`/ws/rpc`）

`/ws/rpc` 是唯一 WebSocket 入口，单连接承载 JSON-RPC 2.0 与事件通道。

- **装配**（`rpc/ws-rpc.ts`）：`createRpcCore` 汇总宿主级方法表、项目级索引、`resolveProject` 与 `RpcBusSource`；每连接实例 `RpcDispatcher` + `RpcConnectionHandler`（`@spherse/rpc/host`），`/api/rpc-debug` 复用同一输入
- **两级方法表**（写法见 [rpc README](../../../packages/rpc/README.md)，见 [ADR-0018](../../dev/decisions/0018-rpc-method-group-components.md)）：
  - 宿主级基座组 6 个（启动时 `attachAppRpc` 挂 `host.ctx`）：`rpc-connection`、`rpc-chat`、`rpc-settings-global`、`rpc-skills-marketplace`、`rpc-marketplace`、`rpc-sync-app`（按需挂载）
  - 项目级基座组 12 个（打开项目时 `attachProjectRpc` 挂 `handle.ctx`），另加本包 `rpc-skills-install` 与 `rpc-images-export`：
    - 8 必需：`rpc-sessions` / `rpc-agents` / `rpc-content` / `rpc-settings-project` / `rpc-debug` / `rpc-skills` / `rpc-skills-marketplace-install` / `rpc-sync-project`（按需挂载）
    - 4 可选：`rpc-memory` / `rpc-triggers` / `rpc-data` / `rpc-mcp`
  - 可选组随能力插件装卸自动注册/摘除（缺席回 -32601）；启动时 `assertDisjointMethodNames` 断言两级无同名
- **方法契约图**：`rpcMethodSchemas`（`@spherse/contracts`）共 105 个方法——基座 97（项目级 76 + 宿主级 21）、server 专属 2（`skills.install`、`images.export`）、browser 专属 6（`attachments.upload`、`content.upload`、`browser.*` ×4）
  - 全部组单源引用 `rpcMethodSchemas[name].params`，由 `packages/rpc/src/__tests__/method-schema-map.test.ts` 钉住
- **派发顺序**（`RpcDispatcher`）：`beforeCall` → 若在项目级索引内，先校验参数（-32602）再解析项目（未命中 100）后调项目方法表；否则查宿主级表（未命中 -32601）再校验参数并调用
  - 参数校验先将 `undefined` 归一为 `{}` 再做纯 `Value.Check`（零克隆透传 `Blob`/`File`，不剥字段不补默认）
- **连接与能力查询**：socket 关闭/出错或收到客户端 `close` 帧即 `onClose()` 释放订阅并忽略后续帧；`connection.capabilities` 读两级活表返回可用方法名
- **模型配置 RPC**（`rpc-settings-global`）：`settings.getModels`、`settings.updateModels`、`settings.syncCloudAuth`、`settings.supportedProviders`、`settings.imageProviders`
  - `getModels` 合并云供应商态，`syncCloudAuth` 同步云登录并设/清 `spherse/deepseek-flash` 默认模型
- **事件订阅**：同连接支持 `chat:{p}:{a}:{s}`（replayable，经 `ChatSessionHub` 以 `handle.sessions` 寻址）与 `bus:{p}:{channel}`（live-only）
  - 共享 bus 通道（`@spherse/rpc/bus`）：`agent`、`session`、`trigger`（可选）、`fs-watch`、`sync`（按需挂载）；本包宿主专属 `debug` 通道仅在 `GLOBAL_BUS_PROJECT_ID`（`"__global__"`）下可订阅
  - 未知项目回 `AppNotFound`，不支持通道回 -32000；退订与断连幂等 `detach`；Debug Streaming Log 直接订阅 `bus:__global__:debug`
- **fs-watch 通道**（`busFsWatchChannel`，见 [ADR-0019](../../dev/decisions/0019-unified-fs-watch-events.md)）：订阅项目 `fs/changed`（懒启停 `fsPort.watch`，失败映为 `RpcAppError(100)`）
  - 路径 `\` 归一 `/`；仅转发 watched 类别（`userFiles`/`rootIndex`/`projectConfig`/`projectTheme`/`agentTheme`/`skills`），过滤 `node_modules`/`.git`/`*.spdata.tmp`，事件 `add`/`unlink` 映射为 `rename`

## preview、download 与 data

- **Preview Ticket**：`POST /api/projects/:projectId/preview-ticket`（须主 token 鉴权，拒绝 Preview Ticket）由 `PreviewTicketManager`（单项目上限 16、4h TTL、`timingSafeEqual`）签发；关项目吊销、关 server 清空
- **预览路由**：`GET`/`HEAD /api/projects/:projectId/preview/__ticket/:ticket/*`（主路径）与 `/preview/*`，协议纯逻辑统一复用 `@spherse/sdk/preview`
  - 31 种扩展名白名单（外 403；`.spherse/attachments/` 仅放行 `png`/`jpg`/`jpeg`/`webp`），`assertRead` + 目录 404
  - HTML ≤10 MiB（超限 413），非 HTML 走 Range 206 + `200` `Content-Length` + ETag 304，`HEAD` 跳过流式读取直接回响应头
  - 响应头：全量（含 304）附 `X-Content-Type-Options: nosniff`；HTML 附 `CSP: sandbox allow-scripts allow-forms` 并幂等注入 SDK；SVG 附 `CSP: sandbox`
  - 任意层级 `__spherse-sdk.js` 先于访问策略直接返回 `SDK_SOURCE`（见 [ui-sdk.md](ui-sdk.md)）
- **download 路由**：`GET /api/projects/:projectId/download/*`（无扩展名白名单，`application/octet-stream` + `X-Content-Type-Options: nosniff` + RFC 5987 `attachment` + `createReadStream`）
  - 走 `serverAccessPolicy.assertRead` 并额外大小写不敏感拒绝 `.git` / `node_modules` 路径段；走全局 `/api/` auth hook
- **data 方法**：可选组 `rpc-data` 暴露 `data.read`/`query`/`mutate`/`rawSet`/`rawDelete`，与 LLM 工具共享同一 `DataStore` 与 `FileWriteMutex`（`origin: "sdk"`、可选 `idempotencyKey`、`ifVersion` 乐观并发）

## 访问策略白名单（server 端）与日志

- **read**：`userFiles` / `rootIndex` / `projectTheme` / `generatedImages` / `attachments` / `skills` / `agentTheme` / `agentSkills` / `agentAssets`
- **write**：`userFiles` / `rootIndex` / `projectTheme` / `attachments` / `skills` / `agentSkills`（不消费插件 `PathRule`）
- **日志**：`createServerLogger` 用 pino debug 级 multistream（pretty + debug bus）；req serializer 与 preview `onResponse` 经 `redactPreviewUrl` 脱敏 query 与 `/__ticket/[^/?]+`
