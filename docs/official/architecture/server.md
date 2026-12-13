# Server 层架构

> 覆盖：Fastify 组合根与生命周期、鉴权模型（always-on token / 认证制 CORS / Host 校验）、RPC 通道（/ws/rpc，业务 API 主通道与唯一的 WebSocket 入口）、REST 资源面与 connection 路由、preview、data 方法与日志。
> core 侧机制见 [core.md](core.md)；chat wire 协议与会话链路见 [chat.md](chat.md)；contract 文件组织与绑定规范见 `packages/server/README.md`。
> desktop 侧的启动与 token 重建链见 [desktop.md](desktop.md)。

## 组合根与生命周期

- `createMultiProjectServer({ auth?, port?, appVersion?, modelSettingsPath?, rpcDebug? })` 创建单实例，返回 `{ fastify, registry, logger, addAllowedHosts, removeAllowedHosts, close }`
- 初始化顺序：logger → appVersion → Fastify（debug 级 + query redact）→ **Host 校验 hook → 认证制 CORS hook** → websocket → multipart（5MB）→ 错误处理器
  - 之后（`ChatSessionHub` 已在 Fastify 实例创建之后、`createAgentHost` 之前构造）：`createAgentHost({ logger })`（core 的 app ctx + `models`，见 [core.md](core.md)）→ 模型配置（`createNodeModelSettingsStore` 读 `modelSettingsPath`，缺省纯内存 → `applyModelSettings` 写入 `models`）→ `createRunConfigFanout` → `ProjectRegistry` → `fanout.onRunConfigChange(已存设置)` → 模型配置端口 `createModelSettingsPort`
    - 宿主级 RPC：`attachAppRpc(host.ctx, …)`（挂宿主级组与通道；模型配置端口等宿主级配置经它的 `config` 下发）→ `assertDisjointMethodNames(宿主级方法表, 项目级方法索引)` → auth hook → 资源面与 connection 路由 → `/ws/rpc`（`rpcDebug` 为真时先注册调试网关）
    - registry 构造时只注入 hub / fanout / 项目级组与通道，不打开项目；项目在 `register` 时才打开并挂载项目级 RPC
  - 装配中途任一步抛错：`rollbackServerStartup`（`shutdown.ts`）依次 `host.dispose` → `chatHub.close` → `fastify.close`（单步失败只记日志），再把原错误抛给调用方
  - onRequest hook 顺序固定 Host → CORS → auth；CORS hook 对 OPTIONS 直接 204 短路
  - hook 注册在根实例（`fastify.register` 封装上下文内不生效）
- **端口**：默认固定 53972、只绑 `127.0.0.1`；`EADDRINUSE` 才回退 OS 随机端口
- desktop 启动链：`app.whenReady` → `migrateLegacySettings()` → `ensureServer()`（传 `auth.accessToken = getServerToken()`、`modelSettingsPath`、app 版本与 `rpcDebug: !app.isPackaged`）→ 重放已注册项目 → 重放动态 host
  - server 重建（regenerate token）后由 `syncAllowedHosts()` 按当前 mobileAccess 状态重放动态 host
- shutdown：tunnel stop → `server.close(options?)`（唯一关停入口，幂等共享 Promise；顺序 `chatHub.close()` → `registry.removeAll()`（allSettled）→ `fastify.close()` → `host.dispose()`，各阶段 `settleWithin` 超时/失败隔离，缺省 10s 与 logger 上报；desktop 只注入超时与日志策略，见 [ADR-0012](../../dev/decisions/0012-chat-hub-lifecycle-ownership.md)）
  - `serverCloseBudgetMs(stageTimeoutMs)`（`shutdown.ts`，随 `@spherse/server` 导出）= 关停阶段数 × 阶段超时，供 desktop 推导关闭看门狗（见 [desktop.md](desktop.md)）

## ProjectRegistry

- 维护 `Map<projectId, ProjectRecord>`；`ProjectRecord = { projectId, handle, rpc }`（冻结）——`handle` 是 `OpenProjectHandle`，`rpc` 是该项目的方法表与通道表
- `register`：`createProject`（`@spherse/core/node`，`runConfig` 取 `fanout.defaults()`）→ `attachProjectRpc(handle, { chatHub, groups, channels, config })` → 项目进 map、对 RPC 可见；必需组未激活则项目打开失败
  - 按 resolved root 去重复用已有 record，pending Promise 去重防并发注册
- `remove` 顺序：先从 map 摘除（新请求 404）→ `closeProject(handle, chatHub)`（hub 以 `handle.sessions` 收口该项目的 channel → `handle.fiber.dispose()` 级联关闭项目级组）；removal barrier 让同 root 的并发 `register` 等待旧项目关闭后才新建（避免同目录双开 SQLite）
- projectId 冲突（复制目录）时改写副本的 `project.yaml`（log warn，不中断；重新生成 8 位 nanoid）
- `records()` 是 runConfig 扇出与 `connection.capabilities` 读取各项目句柄 / 方法表的入口
- models 注入链：`createAgentHost().models`（`ModelsHandle`，进程级唯一）是全进程唯一的 models 实例——宿主级组 `rpc-settings-global` 与每项目的 `createProject` 都经 `inject` 取同一个服务；所有权在 server 组合根，运行期不 re-provide

## 模型配置

决策见 [ADR-0015](../../dev/decisions/0015-settings-partitioned-persistence.md)。

- 归一化、store、端口与 runConfig 扇出只有一份实现，在 `@spherse/rpc/model-settings`（与 browser 本地版共用）；server 只提供 Node 文件适配器 `createNodeModelSettingsStore({ filePath?, logger? })`（`src/model-settings.ts`，随 `@spherse/server` 导出）
  - 适配器同步读写 `modelSettingsPath` 指向的 JSON（tmp+rename 原子写）；文件不存在（`ENOENT`）静默回退默认值，读文件 / 解析 / 归一化失败才回退默认值并记 warn；未传 `filePath` = 纯内存 store（测试用）
- store：`get()` / `sanitize()` 同步读内存；`applyUpdate(request)` 异步且串行——先 `await save(next)` 成功才更新内存，写失败保留旧值并只拒绝该次调用
- **write-only key 语义**：`sanitize()` 只返回 per-provider `configured` 布尔，API key 永不出 server；PUT 时 `apiKey` 缺省 = 不变、空串 = 清除、非空 = 设置；非 secret 字段全量替换（incoming 即真相），`customProviders` 字段缺省 = 保持
- **启动副作用** `applyModelSettings(models, settings)`：调 `host.models.configure({ providerKeys, customProviders, image })` 原地更新 `models` 服务（文本与图片 provider key、自定义 provider、图片默认模型）；server 不写 `process.env`
- PUT 链（`createModelSettingsPort` 的 `apply`，端口经配置交给宿主级组 `rpc-settings-global`）：store 落盘 → `models.configure` → `fanout.onRunConfigChange` → 返回 sanitized 视图
  - fanout（`createRunConfigFanout`）：`defaultModel` 为空不下发（已打开项目的旧默认保留）；`sampling` / `thinkingLevel` 无条件下发到各项目的 `sessions`；本次值记为后续新开项目 `runConfig` 的缺省
  - 启动时组合根先调一次 `fanout.onRunConfigChange(已存设置)`，已存模型配置才成为新开项目 `runConfig` 的缺省（`__tests__/create-server.test.ts` 有用例钉住，删掉这次调用即变红）
- 多客户端变更事件广播二期再做：运行时 fan-out 即时，已打开的其他客户端表单下次打开取新值

## 鉴权模型

安全模型的由来见 [ADR-0010](../../dev/decisions/0010-server-auth-model.md)。

- 安全模型 = **loopback 绑定 + always-on access token + Host 校验**
- **always-on token**：desktop 端 `getServerToken()` 恒有值（迁移链：`serverToken` 顶层 key → 顶层 `mobileAccess.token` → 生成并持久化；旧 `settings.mobileAccess.token` 的提升由启动迁移 `migrateLegacySettings()` 先触发），auth hook 恒注册；仅 server 包独立使用（如测试）可不传 auth
  - 公开路径仅 `/health` 与 `/api/connection/info`
  - token 呈现：HTTP `Authorization: Bearer` → query `token` → preview 路径凭据（首选项目级只读 Scoped Preview Ticket `/preview/__ticket/<ticket>/...`，另暂留兼容旧 `/preview/__auth/<token>/...`，决策见 [ADR-0023](../../dev/decisions/0023-html-iframe-sandbox-isolation.md)）；WS 只接受主 token 的 query `token`；比较用 `timingSafeEqual`；`verifyPresentedToken` 是主 token 校验单一来源，Scoped Preview Ticket 仅允许匹配项目的 `GET`/`HEAD` 预览路由，拒绝访问其他 `/api/*` 与 `/ws/rpc`
  - 裸调本地 API（脚本/curl）从 desktop settings 文件读 `serverToken`
- **认证制 CORS**（`src/middlewares/cors.ts`）：preflight 反射放行（204）；actual response 对有效主 token 设 `ACAO: <req Origin>` + `Vary: Origin`，对有效 Scoped Preview Ticket（或无 auth 模式的预览路由）设 `ACAO: *` 以支撑 Opaque iframe（`Origin: null`）的 `fetch` / 字体 / 媒体加载；永不设置 credentials
- **Host 校验**（`src/middlewares/host-guard.ts`）：静态集合 `localhost` / `127.0.0.1` / `[::1]`（任意端口）+ 动态集合（tunnel `publicUrl`、manual `publicDomain` 的 hostname，经 `URL` 解析），缺失或不可解析一律拒绝；覆盖 WS upgrade
- WS 不做 Origin 校验：身份防线是 token，rebinding 由 Host 校验拦截
- quick 模式经 Cloudflare tunnel 把 loopback 端口穿隧道；token 轮换（regenerate）重建 server 实例

## 路由

业务 API 全部经 `/ws/rpc` 方法组（见下文 WebSocket 节）；Fastify 只保留两类路由：

- **资源面**（长期保留）：preview / download / upload / attachments / images——URL 型资源消费，浏览器原生加载器直取，不进 RPC envelope；桌面走 Fastify、browser 版走 SW 虚拟路由，语义对齐见 `docs/dev/infra/2026-11-22-browser-resource-plane/design.md`
- **connection**：连接信息、项目列表与项目 info。`packages/web` 壳仍经 REST 读取这三个端点（连接页 `restoreProjects` 与版本协商），待 web 壳切 RPC 后再删
- 调试入口 `POST /api/rpc-debug`（`rpc/debug-gateway.ts`）：HTTP 直调任意 RPC 方法，走同一 dispatcher 与鉴权
  - 仅当 `CreateServerOptions.rpcDebug === true` 时注册（缺省关闭）；desktop 传 `!app.isPackaged`，所以只有未打包运行才开启

`routes/index.ts` 聚合注册；项目级路由统一 `/api/projects/:projectId/...`，全局 preHandler 从 registry 解析并注入 `req.project`（`ProjectRecord`，miss 抛 404）；路由经 `req.project.handle.project` 取项目服务；全局路由不带 projectId、不经过该 preHandler（鉴权仍由 auth onRequest hook 覆盖）：

| 域 | 端点概要 |
|---|---|
| connection | 全局：连接信息、项目列表；项目级：项目 info |
| preview | 预览文件服务（见下节） |
| download | 任意类型文件下载（见下节） |
| images / attachments | 生成图片导出；附件上传（png/jpeg/webp，5MB）与删除 |
| upload | 通用文件上传（multipart → 目标目录，per-route 100MB 限流，超限带 `UPLOAD_ERROR_CODES.FILE_TOO_LARGE`，落盘经 `project` 写门面 `assertUploadDir` / `uploadFile`：大小写不敏感拒绝 `.spherse` 子树、同目录互斥与自动重命名） |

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
  - 装配（`rpc/ws-rpc.ts`）：`createRpcCore(registry, appRpc, projectMethods, hub)` 汇总一组输入——宿主级方法表、项目级方法索引、`resolveProject`、`RpcBusSource`；每连接 `new RpcDispatcher({ ...dispatch, logger })` + `new RpcConnectionHandler(socket, dispatcher, { hub, resolveProject, bus, logger })`（两者均来自 `@spherse/rpc/host`）；`/api/rpc-debug` 用同一组输入
  - **两级方法表**：方法组是带 `inject` 的对象组件，注册表是挂载函数持有的普通对象（RPC 层不 provide 服务；写法与放置判据见 [rpc README](../../../packages/rpc/README.md)，由来见 [ADR-0018](../../dev/decisions/0018-rpc-method-group-components.md)）
    - 宿主级组直接挂在 `createAgentHost().ctx` 上，启动时经 `attachAppRpc` 挂载：`@spherse/rpc/methods` 的 5 个基座组（`rpc-connection` / `rpc-chat` / `rpc-settings-global` / `rpc-skills-marketplace` / `rpc-marketplace`，后者承载 `marketplace.*`，无 `projectId`，零项目可用）
    - 项目级组直接挂在 `handle.ctx` 上，打开项目时经 `attachProjectRpc` 挂载：`@spherse/rpc/methods` 的 10 个基座组（`rpc-sessions` / `rpc-agents` / `rpc-content` / `rpc-settings-project` / `rpc-debug` / `rpc-skills` / `rpc-skills-marketplace-install` 与可选的 `rpc-memory` / `rpc-triggers` / `rpc-data`）+ 本包 `rpc-skills-install`（仅 `skills.install`，Node 本地 zip 路径专属）
    - 可选组随能力插件装卸自动注册 / 摘除，缺席时调用得 -32601；启动时 `assertDisjointMethodNames` 断言两级没有同名方法
    - 契约图 `rpcMethodSchemas`（`@spherse/contracts`）共 86 个方法：基座 79（项目级 62 + 宿主级 17）、server 专属 1（`skills.install`）、browser 专属 6（`attachments.*` 2 个 + `content.upload` 1 个 + `browser.*` 3 个）；全部方法组的 `params` schema 直接单源引用 `rpcMethodSchemas[name].params`，划分与引用同一由 `packages/rpc/src/__tests__/method-schema-map.test.ts` 钉住
  - **派发顺序**（`RpcDispatcher`）：`beforeCall(frame)`（收到当前 call 帧；server 不设）→ 方法名在项目级索引里：校验参数（-32602）→ 解析项目（未命中 100）→ 项目的方法表；否则查宿主级表（未命中 -32601）→ 校验参数 → `handler(params, conn)`；参数校验统一先将 `undefined` 归一为 `{}` 再做纯 `Value.Check`（零克隆透传 `Blob`/`File`、无隐式转换与字段剥离、不补默认值）
  - 连接收口：socket 关闭或出错即 `handler.onClose()`；客户端也可发 `close` 帧主动声明连接即将关闭——handler 释放订阅并忽略该连接之后的帧，不回包
  - `connection.capabilities`（`rpc-connection`）：参数 `{}`，返回 `{ app: string[], projects: [{ projectId, methods: string[] }] }`，读两级活表
  - 事件订阅：同连接上 `chat:{p}:{a}:{s}`（replayable，hub attach）与 `bus:{p}:{channel}`（live-only）scope；断线重连经 snapshot/replay 握手
    - chat scope 的 event payload 即 [chat.md](chat.md) 的 server → client 事件，由 `@spherse/rpc/chat` 的 `ChatSessionHub` 发布；连接的 `sub` 与 `sessions.sendMessage` 都以 `handle.sessions` 为 hub 句柄（见 [chat.md](chat.md)）
    - bus scope 经 `createRpcBusSource` 路由到通道表：`agent` / `session` / `trigger` / `fs-watch` 均由 `@spherse/rpc/bus` 的共享通道组件提供（直接订阅项目 ctx 的 `agent/*`、`session/updated`、`fs/changed` 事件；`trigger` 是可选通道）；`debug`（宿主级，`rpc/debug-channel.ts`）是本包唯一的宿主专属通道
      - 未知项目以 `AppNotFound` 错误结果应答，不支持的通道 -32000；退订与连接关闭释放全部订阅，`detach` 幂等
      - `debug` 只在 `GLOBAL_BUS_PROJECT_ID`（`"__global__"`，`@spherse/contracts` 导出）下可订阅
    - 模型配置端口 `createModelSettingsPort`（`@spherse/rpc/model-settings`）经配置交给 `rpc-settings-global`：`settings.getModels` → `sanitize()`（合并运行时云供应商配置态）；`settings.updateModels` → `apply()`；`settings.syncCloudAuth` → `syncCloudAuth()`（同步云登录态并自动设/清 `spherse/deepseek-flash` 默认模型，未启用云供应商时 no-op）；`settings.supportedProviders` / `settings.imageProviders` 由该组直接读 `models`
- **debug 日志流**：`createServerLogger` 用 pino multistream——pretty transport 之外，debug bus stream 把每行日志包成 debug 通道事件广播
  - Debug Tools 的 Streaming Log 无独立连接，即订阅 `/ws/rpc` 的 bus `debug` scope（`bus:__global__:debug`）
- **fs-watch 通道**（`@spherse/rpc/bus` 的 `busFsWatchChannel`，与 browser 本地版共用，见 [ADR-0019](../../dev/decisions/0019-unified-fs-watch-events.md)）：订阅项目 ctx 的 `fs/changed`（由 core `ProjectService` 按订阅者引用计数懒启停 `fsPort.watch`，0→1 启动、1→0 或项目关闭停止），退订或项目关闭自动释放；底层不支持或启动失败映为 `RpcAppError(100)`
  - 路径 `\` 归一为 `/`；过滤决策基于 core `categorizePath` 的 watched-category 集合：userFiles / rootIndex / projectConfig / projectTheme / agentTheme / skills
  - 过滤含 `node_modules` / `.git` 任意路径段与 `DataStore` 原子临时文件（`*.spdata.tmp`）；事件词汇映射 `add` / `unlink` → `rename`，`change` 保持 `change`

## preview 路由

- `POST /api/projects/:projectId/preview-ticket`（绑定 `schemas.previewTicketResponse`，须主 `Authorization: Bearer` 鉴权）：经 `PreviewTicketManager`（`src/preview-tickets.ts`，单项目上限 16、默认 4h TTL、`timingSafeEqual`）签发 `{ ticket, expiresAt }`；`ProjectRegistry.remove` 回调吊销该项目全部 ticket，server 关停清空
- 预览读取路由：`GET /api/projects/:projectId/preview/__ticket/:ticket/*`（主路径）、`GET /api/projects/:projectId/preview/*` 与过渡兼容 `GET /api/projects/:projectId/preview/__auth/:token/*`
- 服务 31 种扩展名（html/css/js/json、图片、字体、音视频），白名单外 403；访问策略走 `serverAccessPolicy.assertRead`
- 非 HTML 的白名单文件（含 css/js/json）走 Range 分支：206 + `Accept-Ranges: bytes`、ETag + `If-None-Match` 304
- **安全响应头**：全部响应附 `X-Content-Type-Options: nosniff`；HTML 响应附 `Content-Security-Policy: sandbox allow-scripts allow-forms` 并注入幂等 SDK `<script>`；SVG 响应附 `Content-Security-Policy: sandbox`
- **SDK 短路**：任意目录层级下文件名为 `__spherse-sdk.js` 的请求先于访问策略直接返回 `SDK_SOURCE`——保证注入的 `<script src>` 永远可达（见 [ui-sdk.md](ui-sdk.md)）

## download 路由

- `GET /api/projects/:projectId/download/*`：不支持预览文件（Content Browser 占位卡）的下载通道，`application/octet-stream` + `Content-Disposition: attachment`（RFC 5987 `filename*` 编码非 ASCII 文件名）+ `Content-Length`，`createReadStream` 流式
- **无扩展名白名单**（与 preview 的关键差异）：preview 是「内联展示」边界（浏览器直接渲染响应，须限定类型）；download 强制 attachment + octet-stream，浏览器只落盘不解释执行，风险与桌面「用默认应用打开」同级
- 访问控制：同一 `serverAccessPolicy.assertRead`（穿越防护 + 类别白名单，未扩大可读集合），另显式拒绝路径中含 `.git` / `node_modules` 段（反斜杠归一化 + 段名小写比较——大小写不敏感文件系统上 `.GIT` 仍命中；这两类被 `categorizePath` 兜底为 userFiles 而放行）
- 鉴权走全局 `/api/` auth hook（renderer 经 apiClient Bearer fetch，不新增 `__auth` 路径 token 形态）；无 JSON schema（二进制流响应）

## data 方法

- RPC `data.read` / `data.query` / `data.mutate` / `data.rawSet` / `data.rawDelete` 由可选组 `rpc-data` 提供，委派 `data` 服务（`data` 插件 provide）；插件缺席时该组不注册，调用得 -32601
- 与 agent 的 `read_data` / `mutate_data` 工具共享同一 DataStore 实例与 FileWriteMutex——SDK 写入与 LLM 写入在同一把锁上串行
- mutate 带 `origin: "sdk"` 与可选 `idempotencyKey`；乐观并发用 `ifVersion`

## 访问策略白名单（server 端）

- **read**：userFiles / rootIndex / projectTheme / generatedImages / attachments / skills / agentTheme / agentSkills / agentAssets
- **write**：userFiles / rootIndex / projectTheme / attachments / skills / agentSkills
- 全部经 core `serverAccessPolicy`（见 [security.md](security.md)）；该策略不消费插件注册的 `PathRule`，插件私有路径对 server 路由不可读写，开放需经 `project` 写门面

## 日志

- `createServerLogger`：pino debug 级，multistream 输出 pretty transport 与 debug bus stream
- Fastify req serializer 与 preview `onResponse` 统一经 `redactPreviewUrl`（`preview-tickets.ts`）把 query 重写为 `?<redacted>` 并将路径中的 `/__(?:auth|ticket)/[^/?]+` 脱敏为 `<redacted>`（凭据与票据不落日志）
