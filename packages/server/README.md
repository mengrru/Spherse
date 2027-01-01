# @spherse/server

Fastify API 层，为 Spherse 桌面应用提供多项目 HTTP + WebSocket 服务。在 Electron main process 中以固定默认端口 `53972` 绑定 `127.0.0.1` 启动（`EADDRINUSE` 时回退 OS 随机端口）。HTTP / WS 边界的 schema 与 parser 定义在独立包 `@spherse/contracts`，server 与 renderer 共同依赖。

## RPC 通道（业务 API 主通道）

`/ws/rpc`：server 唯一的 WebSocket 入口——单一 WS 连接上的 JSON-RPC 2.0 + 事件通道（envelope 契约在 `@spherse/contracts`），装配链与通道语义见 [architecture/server.md](../../docs/official/architecture/server.md) 的 WebSocket 节。

- 方法组分两级挂载（机制与放置判据见 [rpc README](../rpc/README.md)）：宿主级组在组合根经 `attachAppRpc` 挂到 `createAgentHost().ctx`——`@spherse/rpc/methods` 的 5 个基座组（connection / chat / settings-global / skills-marketplace / marketplace）；项目级组在 `ProjectRegistry.register` 经 `attachProjectRpc` 挂到 `handle.ctx`——`@spherse/rpc/methods` 的 11 个基座组（含 `skills-marketplace-install` 与可选的 mcp / memory / triggers / data）+ 本包 `rpc/skills-install-group.ts`（`skills.install`）与 `rpc/images-export-group.ts`（`images.export`）
- 平台专属机制（Node 本地 zip 路径、图片导出与 debug sink）不进基座：写成宿主专属组 / 通道，依赖经组配置注入；组与通道清单在 `rpc/groups.ts`
- 契约测试不 mock 被测方法：`__tests__/test-core.ts` 的 `openTestProject` 打开真实 core 项目并挂上 server 的项目级组；单组用例用 `@spherse/rpc/testing` 的 `mountGroup`
- 业务面 REST 路由已删除（业务 API 全部经 RPC，不新增 REST 业务路由）；保留的路由只有资源面（preview/download/upload/attachments）与连接信息（`GET /api/connection/info`），继续按下方 Route 绑定规范维护

## Routes & Contracts 规范

### 文件组织

`@spherse/contracts` 的 `src/` 按业务域拆分 schema，供 RPC 方法组（`@spherse/rpc/methods`、本包 `rpc/` 的宿主专属组）与本包 `routes/` 的资源面路由共同消费；新增域时在 contracts `src/index.ts` 追加 import / spread / type re-export。schema 定义规范（命名、`Type.Optional`、`Type.Unknown` 约束等）见 [`packages/contracts/README.md`](../contracts/README.md)。

`src/` 目录按域而非按层组织：`rpc/`——业务 API 主通道：`groups.ts` 汇总本包挂载的组与通道（宿主专属组 `skills-install-group.ts`、`images-export-group.ts` 与宿主专属通道 `debug-channel.ts`，其余组与通道均来自 `@spherse/rpc`），`dispatch-inputs.ts` 把 registry 与两级方法表汇成 dispatcher 输入，`ws-rpc.ts` 装配连接层，`debug-gateway.ts` 是 `/api/rpc-debug` HTTP 直调入口（仅 `CreateServerOptions.rpcDebug === true` 时注册，desktop 传 `!app.isPackaged`）；chat 七件套（hub/channel/replay/projector 等）、模型配置的 store / 端口与市场拉取客户端实现在 `@spherse/rpc`，本包不设 `chat/` 目录——组合根 `index.ts` 直接创建 `ChatSessionHub`（hub 生命周期仍由 `MultiProjectServer.close()` 统一驱动，见 [ADR-0012](../../docs/dev/decisions/0012-chat-hub-lifecycle-ownership.md)），`model-settings.ts` 是模型配置的 Node 文件适配器，`marketplace.ts` / `prompt-marketplace.ts` 是 `@spherse/rpc/marketplace` 的 Node 薄包装（注入 `User-Agent` 与 env URL 覆盖）；唯一按角色分组的例外是 `middlewares/`（auth/cors/host-guard 三件套——Fastify onRequest 请求边界防护，仅由 `index.ts` 装配点引用）。不设 `services/`、`ws/` 等其余通用层目录：跨域共享的有状态编排留顶层（`registry.ts`、`preview-tickets.ts`、`model-settings.ts`、`shutdown.ts`、`marketplace.ts`、`prompt-marketplace.ts`），无依赖纯工具进 `lib/`（`debug-sink.ts`），单文件域不开目录、长胖再升级为域目录。

### Route 绑定规范

适用于资源面与 connection 路由。每个 JSON route **必须**通过 contract schema 绑定边界，按以下优先级选择机制：

1. **Fastify `schema` option（首选）** —— 同时驱动 fast-json-stringify（出站）和 Ajv（入站 body）校验：

   ```ts
   fastify.get("/api/connection/info", {
     schema: {
       response: { 200: schemas.connectionInfoResponse },
     },
   }, async () => ({ ... }));
   ```

   - 所有含 body 的 route 绑定 `schema.body` + `schema.response`
   - 所有 JSON GET route 绑定 `schema.response`（包括看似"简单"的列表/对象）
   - Fastify 的 `Body` 泛型仍需手写（Fastify 的 TS 类型不读 `schema.body`），且必须与 contract 的 `Static<>` 类型一致

2. **`parseContract()` in handler（用于 pi-agent 复杂嵌套对象）** —— 当响应含 `Type.Unknown()` 字段且不希望被 fast-json-stringify 序列化时丢字段/报错，改在 handler 内手动 parse：

   ```ts
   fastify.post<{ Params: { projectId: string; "*": string } }>(
     "/api/projects/:projectId/upload/*",
     async (req) => {
       // ...multipart 落盘
       return parseContract(schemas.uploadResponse, { path, bytes, renamed });
     },
   );
   ```

   当前使用机制 2 的 route：upload（响应）。其余 route 一律用机制 1。

3. **WebSocket（`/ws/rpc`）** —— 不走 Fastify schema：入站帧由 `@spherse/rpc` 的 `RpcConnectionHandler` 经 contract parser 校验，非法帧 debug 日志丢弃；chat scope 事件的 payload 契约（`websocket.ts`）由契约测试钉住：

    ```ts
    import { parseRpcClientFrame } from "@spherse/contracts";
    const frame = parseRpcClientFrame(rawJson);  // 抛 Error 即边界非法
    ```

### 错误处理规范

route handler **统一通过 throw 表达错误**，不手写 `reply.code(xxx).send({ error })`。全局 `setErrorHandler`（`index.ts`）按 error 类型自动映射 HTTP 状态码，保证响应体始终为 `{ error: string }`。客户端需要区分同一状态码下的不同语义时，`HttpError` 可带 `code`（`notFound(message, code)` / `badRequest(message, code)` → `{ error, code }`），code 常量属 wire 词汇，定义在 `@spherse/contracts`（如 `CONTENT_ERROR_CODES`、`UPLOAD_ERROR_CODES`）。

错误来源：server `errors.ts` 的 `HttpError`（自带状态码）、`@spherse/core` 的语义错误（`NotFoundError`/`ValidationError`/`AccessDeniedError`）、Fastify schema 校验失败、兜底 500。具体映射见 `index.ts` 的 `setErrorHandler`。

```ts
// ✅ 正确：throw 表达错误，全局 handler 映射状态码
async () => {
  const info = registry.getInfo(projectId);
  if (!info) throw notFound("Unknown project");
  return info;
},

// ❌ 错误：手写 reply.code().send()
async (req, reply) => {
  const info = registry.getInfo(projectId);
  if (!info) return reply.code(404).send({ error: "Unknown project" });
  return info;
},
```

**`response` schema 只声明 2xx**：非 2xx 响应由全局 error handler 统一生成（格式固定为 `{ error: string }`），不受 route 的 `schema.response` 约束，因此 route 内无需声明错误状态的 response schema。

```ts
// ✅ response 只声明成功状态码
schema: {
  body: schemas.triggerCreateRequest,
  response: { 200: schemas.triggerEntry },
}

// ❌ 不要声明错误状态码
schema: {
  body: schemas.triggerCreateRequest,
  response: {
    200: schemas.triggerEntry,
    400: schemas.errorResponse,  // 多余，全局 handler 已处理
    404: schemas.errorResponse,  // 多余
  },
}
```

**新增错误类型**：core 的语义错误（NotFound/Validation/AccessDenied）覆盖了绝大多数场景。若需要新的 HTTP 语义（如 409 Conflict），在 server `errors.ts` 添加 `HttpError` 工厂函数，不要在 core 引入 HTTP 概念。

### 二进制 / 非 JSON route（豁免）

以下 route 不绑 schema，返回类型由 `reply.type(...)` 决定：

- `routes/preview.ts` 的 GET 预览路由 —— 返回 html/image/font 等二进制或静态资源，给 iframe/img 用（`POST /api/projects/:projectId/preview-ticket` 属 JSON route，绑定机制 1 `schemas.previewTicketResponse`）
- `routes/download.ts` —— `application/octet-stream` 附件流

### Renderer 消费规范（`@spherse/app`）

renderer 的业务 RPC 调用统一经 `packages/app/src/lib/rpc/typed.ts`（封装 `@spherse/rpc` `createTypedRpcClient`，按 `rpcMethodSchemas` 自动做 `parseContract` 返回值校验，不手写方法适配器）；资源面请求（`getPreviewUrl`、`downloadFile`、`uploadFile`、`uploadAttachment`/`uploadAttachedImage`，含 browser 本地版的 `content.upload` / `attachments.upload`）收口在 `packages/app/src/lib/rpc/resource-client.ts` 并同样经 `parseApiResponse` / `TypedRpcClient` 校验。返回类型用 contract 的 `Static<>` 派生类型（经 `app/src/lib/types.ts` re-export 加 app 友好别名）；`packages/app/src/lib/api.ts` 只保留通用件（`createAuthedFetch`、`buildWsUrl`）。

## 子入口

```
@spherse/server           # → dist/index.js  (createMultiProjectServer、ProjectRegistry、createNodeModelSettingsStore、serverCloseBudgetMs、DEFAULT_SERVER_PORT；类型 MultiProjectServer / CreateServerOptions / ServerCloseOptions)
@spherse/contracts        # 独立包 → schemas、parser、类型（server 与 renderer 共同依赖）
```

## 开发

```bash
npm run dev --workspace=packages/server    # tsc --watch
npm test --workspace=packages/server      # vitest（含 RPC 契约测试）
npm run lint --workspace=packages/server  # eslint
```

新增 / 修改 schema 的契约测试要求见 [`packages/contracts/README.md`](../contracts/README.md)。
