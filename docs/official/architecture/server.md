# Server 层架构

> 覆盖：Fastify 组合根与生命周期、鉴权模型（always-on token / 认证制 CORS / Host 校验）、RPC 通道（/ws/rpc，业务 API 主通道与唯一的 WebSocket 入口）、REST 资源面与 connection 路由、preview、data 方法与日志。
> core 侧机制见 [core.md](core.md)；chat wire 协议与会话链路见 [chat.md](chat.md)；contract 文件组织与绑定规范见 `packages/server/README.md`。
> desktop 侧的启动与 token 重建链见 [desktop.md](desktop.md)。

## 组合根与生命周期

- `createMultiProjectServer({ auth?, port?, appVersion?, modelSettingsPath?, rpcDebug? })` 创建单实例，返回 `{ fastify, registry, logger, addAllowedHosts, removeAllowedHosts, close }`
- 初始化顺序：logger → appVersion → Fastify（debug 级 + query redact）→ **Host 校验 hook → 认证制 CORS hook** → websocket → multipart（5MB）→ 错误处理器
  - 之后：ChatSessionHub → `createAgentHost({ logger })`（core 的 app ctx + `models`，见 [core.md](core.md)）→ ModelSettingsStore（load `modelSettingsPath`，缺省纯内存）→ `applyModelSettings` 写入 `models` → ProjectRegistry（以 store 中的 defaultModel/sampling/thinkingLevel 构造）→ auth hook → 资源面与 connection 路由 → rpc WS handler
  - 装配中途任一步抛错：`rollbackServerStartup`（`shutdown.ts`）依次 `host.dispose` → `chatHub.close` → `fastify.close`（单步失败只记日志），再把原错误抛给调用方
  - onRequest hook 顺序固定 Host → CORS → auth；CORS hook 对 OPTIONS 直接 204 短路
  - hook 注册在根实例（`fastify.register` 封装上下文内不生效）
- **端口**：默认固定 53972、只绑 `127.0.0.1`；`EADDRINUSE` 才回退 OS 随机端口
- desktop 启动链：`app.whenReady` → `migrateLegacySettings()` → `ensureServer()`（传 `auth.accessToken = getServerToken()`、`modelSettingsPath`、app 版本与 `rpcDebug: !app.isPackaged`）→ 重放已注册项目 → 重放动态 host
  - server 重建（regenerate token）后由 `syncAllowedHosts()` 按当前 mobileAccess 状态重放动态 host
- shutdown：tunnel stop → `server.close(options?)`（唯一关停入口，幂等共享 Promise；顺序 `chatHub.close()` → `registry.removeAll()`（allSettled）→ `fastify.close()` → `host.dispose()`，各阶段 `settleWithin` 超时/失败隔离，缺省 10s 与 logger 上报；desktop 只注入超时与日志策略，见 [ADR-0012](../../dev/decisions/0012-chat-hub-lifecycle-ownership.md)）
  - `serverCloseBudgetMs(stageTimeoutMs)`（`shutdown.ts`，随 `@spherse/server` 导出）= 关停阶段数 × 阶段超时，供 desktop 推导关闭看门狗（见 [desktop.md](desktop.md)）

## ProjectRegistry

- 维护 `Map<projectId, ProjectContext>`；ctx 为 `Object.freeze` + getter——`runtime`、`projectId`，转发 `projectManager` / `sessionRuntime` / `triggerManager`
- `register` 按 resolved root 去重复用已有 ctx，pending Promise 去重防并发注册
- `remove` 顺序：先从 map 摘除（新请求 404）→ 通知 `onRuntimeRemoved`（hub 收口 channel）→ `await runtime.shutdown()`；removal barrier 让同 root 的并发 `register` 等待旧 runtime 关闭后才新建（避免同目录双开 SQLite）
- projectId 冲突（复制目录）时改写副本的 `project.yaml`（log warn，不中断；重新生成 8 位 nanoid）
- `setDefaultModel` / `setSampling` 向所有已注册项目 fan-out
- models 注入链：`createAgentHost().models`（`ModelsHandle`，进程级唯一）→ registry（`getSupportedProviders` / `getImageSupportedProviders` 转发）→ 每项目 `createProject`（`@spherse/core/node`）；所有权在 server 组合根，运行期不 re-provide

## 模型配置（ModelSettingsStore）

决策见 [ADR-0015](../../dev/decisions/0015-settings-partitioned-persistence.md)。

- `src/model-settings.ts` 的 `ModelSettingsStore` 是模型配置唯一持久化点：`ModelSettings`（models.text/image + customProviders，含真实 apiKey）落 `modelSettingsPath` 指向的 JSON（tmp+rename 原子写），缺省路径 = 纯内存（测试用）
- **write-only key 语义**：`sanitize()` 只返回 per-provider `configured` 布尔，API key 永不出 server；PUT 时 `apiKey` 缺省 = 不变、空串 = 清除、非空 = 设置；非 secret 字段全量替换（incoming 即真相），`customProviders` 字段缺省 = 保持
- **启动与 PUT 共用副作用链** `applyModelSettings(models, settings)`：调 `host.models.configure({ providerKeys, customProviders, image })` 原地更新 `models` 服务（文本与图片 provider key、自定义 provider、图片默认模型）；server 不写 `process.env`
- PUT 链：持久化 → `models.configure` → `if (defaultModel)` 才 `registry.setDefaultModel()`（清空后旧默认保留至重启的守卫）→ `setSampling` / `setThinkingLevel` 无条件 fan-out → 返回 sanitized 视图
- 多客户端变更事件广播二期再做：运行时 fan-out 即时，已打开的其他客户端表单下次打开取新值

## 鉴权模型

安全模型的由来见 [ADR-0010](../../dev/decisions/0010-server-auth-model.md)。

- 安全模型 = **loopback 绑定 + always-on access token + Host 校验**
- **always-on token**：desktop 端 `getServerToken()` 恒有值（迁移链：`serverToken` 顶层 key → 顶层 `mobileAccess.token` → 生成并持久化；旧 `settings.mobileAccess.token` 的提升由启动迁移 `migrateLegacySettings()` 先触发），auth hook 恒注册；仅 server 包独立使用（如测试）可不传 auth
  - 公开路径仅 `/health` 与 `/api/connection/info`
  - token 呈现：HTTP `Authorization: Bearer` → query `token` → preview 路径 token（`/preview/__auth/<token>/...`，为 iframe/img 等无法带 header 的场景设计）；WS 只接受 query `token`；比较用 `timingSafeEqual`；`verifyPresentedToken` 是 auth hook 与 CORS hook 的单一校验来源
  - 裸调本地 API（脚本/curl）从 desktop settings 文件读 `serverToken`
- **认证制 CORS**（`src/middlewares/cors.ts`）：preflight 反射放行（204）；actual response 仅当请求携带有效 token 才设 `ACAO: <req Origin>` + `Vary: Origin`；永不设置 credentials
- **Host 校验**（`src/middlewares/host-guard.ts`）：静态集合 `localhost` / `127.0.0.1` / `[::1]`（任意端口）+ 动态集合（tunnel `publicUrl`、manual `publicDomain` 的 hostname，经 `URL` 解析），缺失或不可解析一律拒绝；覆盖 WS upgrade
- WS 不做 Origin 校验：身份防线是 token，rebinding 由 Host 校验拦截
- quick 模式经 Cloudflare tunnel 把 loopback 端口穿隧道；token 轮换（regenerate）重建 server 实例

## 路由

业务 API 全部经 `/ws/rpc` 方法组（见下文 WebSocket 节）；Fastify 只保留两类路由：

- **资源面**（长期保留）：preview / download / upload / attachments / images——URL 型资源消费，浏览器原生加载器直取，不进 RPC envelope；桌面走 Fastify、browser 版走 SW 虚拟路由，语义对齐见 `docs/dev/infra/2026-11-22-browser-resource-plane/design.md`
- **connection**：连接信息、项目列表与项目 info。`packages/web` 壳仍经 REST 读取这三个端点（连接页 `restoreProjects` 与版本协商），待 web 壳切 RPC 后再删
- 调试入口 `POST /api/rpc-debug`（`rpc/debug-gateway.ts`）：HTTP 直调任意 RPC 方法，走同一 dispatcher 与鉴权
  - 仅当 `CreateServerOptions.rpcDebug === true` 时注册（缺省关闭）；desktop 传 `!app.isPackaged`，所以只有未打包运行才开启

`routes/index.ts` 聚合注册；项目级路由统一 `/api/projects/:projectId/...`，全局 preHandler 从 registry 解析并注入 `req.projectCtx`（miss 抛 404）；全局路由不带 projectId、不经过该 preHandler（鉴权仍由 auth onRequest hook 覆盖）：

| 域 | 端点概要 |
|---|---|
| connection | 全局：连接信息、项目列表；项目级：项目 info |
| preview | 预览文件服务（见下节） |
| download | 任意类型文件下载（见下节） |
| images / attachments | 生成图片导出；附件上传（png/jpeg/webp，5MB）与删除 |
| upload | 通用文件上传（multipart → 目标目录，per-route 100MB 限流，同名大小写不敏感自动重命名，落盘走 `project` 写门面的 `writeBinaryFile`） |

**错误映射**（全局 errorHandler）：

- core 错误：`NotFoundError`→404、`ValidationError`→400、`AccessDeniedError`→403、`ConflictError`→409
- Fastify schema 校验失败→400；兜底 500；未知路由 404

## contracts 机制

契约进代码的由来见 [ADR-0007](../../dev/decisions/0007-contracts-in-code.md)。

- `@spherse/contracts` 独立包导出：聚合 `schemas`、`parseContract` / `parseApiResponse`、全部 `Static<>` 类型、chat 事件与 RPC frame 的 parser（server 与 renderer 共同依赖，定位与规则见 [contracts README](../../../packages/contracts/README.md)）
- 两种绑定机制（选用规则见 server README）：Fastify `schema` option（驱动 fast-json-stringify + Ajv）与 handler 内 `parseContract`（含 pi 复杂嵌套对象的响应）
- renderer 的 `parseApiResponse` 是同一 `parseContract` 在客户端的别名——server route、WS 边界、API client 复用同一套 schema

## WebSocket

- `/ws/rpc` 是 server 唯一的 WebSocket 入口：单一 WS 连接上的 JSON-RPC 2.0 + 事件通道（业务 API 主通道）
  - 装配（`rpc/ws-rpc.ts`）：`registerRpcMethodGroups(appHost, [buildMethodRegistry()])` → `RpcContext{resolveProject, registry, modelSettings, authRequired, appVersion, hub, bus}` → 每连接 `new RpcDispatcher + RpcConnectionHandler`（连接实现与 dispatcher 来自 `@spherse/rpc/host`；`appHost` 即 `createAgentHost().ctx`，方法组经 `HostServiceKey.rpcMethods` 注册）
  - 方法组：`@spherse/rpc/methods` 的九组共享基座（sessions/agents/triggers/content/settings/debug/chat/connection/bus——browser-safe，与 browser 版 SharedWorker 共用）+ server 本地两组（skills/marketplace，Node 专属：service env 覆盖、zip 下载流；放置判据见 `packages/rpc/README.md`）
  - 事件订阅：同连接上 `chat:{p}:{a}:{s}`（replayable，hub attach）与 `bus:{p}:{channel}`（live-only）scope；断线重连经 snapshot/replay 握手
    - chat scope 的 event payload 即 [chat.md](chat.md) 的 server → client 事件，由 `@spherse/rpc/chat` 的 `ChatSessionHub` 发布（hub 实例在 `index.ts` 创建，连接处理器与 sessions 方法组共享）
    - bus scope 的事件源是 `bus/bus-channels.ts` 的 `attachBusChannel`：`trigger` / `agent` / `session` / `fs-watch` / `debug` 五个通道按 `(projectId, channel)` 接到项目 ctx 的 `triggerManager` / `projectManager` 变更事件、`fs-watcher` 与 debug 订阅表；attach 失败（未知项目、watcher 获取失败）以 `AppNotFound` 错误结果应答，退订与连接关闭释放全部订阅
  - `modelSettings` 为 `RpcModelSettings` 端口（`rpc/model-settings-port.ts`）：sanitize → ModelSettingsStore；apply → 持久化 + `models.configure` + registry fan-out
  - provider 目录：`settings.supportedProviders` / `settings.imageProviders` 经 `RpcRegistry` 转发到 `models.getSupportedProviders()` / `getImageSupportedProviders()`
- **debug 日志流**：`createServerLogger` 用 pino multistream——pretty transport 之外，debug bus stream 把每行日志包成 debug 通道事件广播
  - Debug Tools 的 Streaming Log 无独立连接，即订阅 `/ws/rpc` 的 bus `debug` scope（`bus:__global__:debug`）
- **fs-watcher**：按项目引用计数的共享 `fs.watch`（recursive），多订阅者共享 1 个 OS watcher，listeners 归零才 close
  - 过滤决策基于 core `categorizePath` 的 watched-category 集合：userFiles / rootIndex / changelog / projectConfig / projectTheme / agentTheme / skills
  - `node_modules` / `.git` 任意路径段降噪

## preview 路由

- 服务 31 种扩展名（html/css/js/json、图片、字体、音视频），白名单外 403
- 非响应体的白名单文件（含 css/js/json 等非 HTML 文件）都走 Range 分支：206 + `Accept-Ranges: bytes`、ETag + `If-None-Match` 304
- **SDK 短路**：任意目录层级下文件名为 `__spherse-sdk.js` 的请求先于访问策略直接返回 `SDK_SOURCE`——保证注入的 `<script src>` 永远可达（见 [ui-sdk.md](ui-sdk.md)）
- HTML 响应注入 SDK `<script>` 标签（幂等标记）
- 访问策略走 `serverAccessPolicy.assertRead`；`__auth/:token/` 前缀与鉴权模型配合

## download 路由

- `GET /api/projects/:projectId/download/*`：不支持预览文件（Content Browser 占位卡）的下载通道，`application/octet-stream` + `Content-Disposition: attachment`（RFC 5987 `filename*` 编码非 ASCII 文件名）+ `Content-Length`，`createReadStream` 流式
- **无扩展名白名单**（与 preview 的关键差异）：preview 是「内联展示」边界（浏览器直接渲染响应，须限定类型）；download 强制 attachment + octet-stream，浏览器只落盘不解释执行，风险与桌面「用默认应用打开」同级
- 访问控制：同一 `serverAccessPolicy.assertRead`（穿越防护 + 类别白名单，未扩大可读集合），另显式拒绝路径中含 `.git` / `node_modules` 段（反斜杠归一化 + 段名小写比较——大小写不敏感文件系统上 `.GIT` 仍命中；这两类被 `categorizePath` 兜底为 userFiles 而放行）
- 鉴权走全局 `/api/` auth hook（renderer 经 apiClient Bearer fetch，不新增 `__auth` 路径 token 形态）；无 JSON schema（二进制流响应）

## data 方法

- RPC `data.read` / `data.mutate` / `data.rawSet` / `data.rawDelete`（content 方法组）委派 `runtime.dataStore`（`data` 插件提供的服务）
- 与 agent 的 `read_data` / `mutate_data` 工具共享同一 DataStore 实例与 FileWriteMutex——SDK 写入与 LLM 写入在同一把锁上串行
- mutate 带 `origin: "sdk"` 与可选 `idempotencyKey`；乐观并发用 `ifVersion`

## 访问策略白名单（server 端）

- **read**：userFiles / rootIndex / changelog / projectTheme / generatedImages / attachments / skills / agentTheme / agentSkills / agentAssets
- **write**：userFiles / rootIndex / changelog / projectTheme / attachments / skills / agentSkills
- 全部经 core `serverAccessPolicy`（见 [security.md](security.md)）；该策略不消费插件注册的 `PathRule`，插件私有路径对 server 路由不可读写，开放需经 `project` 写门面

## 日志

- `createServerLogger`：pino debug 级，multistream 输出 pretty transport 与 debug bus stream
- Fastify req serializer 把 query 重写为 `?<redacted>`（token 不落日志）；preview 响应有专项 onResponse info 日志
