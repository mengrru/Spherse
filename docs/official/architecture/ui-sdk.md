# UI SDK

> 覆盖：`@spherse/sdk` 注入运行时、host 侧 action / event 桥、运行时上下文注入与 HtmlCard 渲染机制。
> preview 路由与 SDK 保留文件名短路见 [server.md](server.md)；面向 LLM 的 `window.spherse` API 手册以 `packages/presets/skills/spherse-use-ui-sdk/SKILL.md` 为权威，本文只讲机制。

## 全局图与 `@spherse/sdk`

SDK 由两半组成，仅经 `postMessage` 耦合：`@spherse/sdk`（注入 iframe 暴露 `window.spherse.*`）与 `packages/app/src/ui-sdk/`（`UiSdkBridge` 挂 `ProjectRuntimeBridges`）。

- esbuild 单文件 IIFE（`dist/browser.js`，target es2019、不压缩便于调试）；`dist/source.js` 导出 `SDK_SOURCE`
- 四个子入口：`.`（`SDK_FILENAME` / `SDK_MARK` / `SDK_VERSION`、`injectHeadScript`、`export type` 全量 `SpherseSdk`）、`./preview`（双端共享预览 MIME/Range/ETag/响应头纯逻辑）、`./source`、`./browser`
- 保留文件名 `__spherse-sdk.js`、幂等标记 `data-spherse-sdk`、双载守卫与别名 `window.Spherse`
- 入站来源守卫：SDK 内部 4 处 `message` 监听（response / runtime / event / fetch-proxy）统一校验 `event.source === window.parent`
- 调用模式：`call(action, params)` 携 `requestId` 请求-响应（默认 10s 超时，`uploadFile` 与 `download` 为 60s，`ui.confirm` 为 300s）；`fire(action, params)` 单向触发
- `window.spherse` API 面：
  - 触发型：`openFile`（`float`/`split`）、`openExternalLink`、`openSession`、`floatSession`/`unfloatSession`、`floatContent`/`unfloatContent`、`splitContent`/`unsplitContent`、`emitAgentTriggerEvent`、`toast`
  - 请求型：`createSession`、`sendMessage`、`uploadFile`、`clipboard.writeText`、`download`、`ui.confirm`
  - 数据与只读桥：`data.read/get/set/delete/keys/entries/mutate/query`；`api.call(op, args)` 及 agents / sessions / content / fileTree 快捷方法
  - 事件与上下文：`events.on("file:update", { path } | { prefix }, fn)` 与无 filter 的 `navigate`/`host:change`/`session:update`/`agent:update`（前两者 sticky）；`runtime`/`getRuntime()`、`host`/`getHost()`、`version`

## 注入路径

- **preview 注入**：HTML 响应注入 `<script src="__spherse-sdk.js">`，该文件名在任意目录层级先于访问策略短路返回 `SDK_SOURCE`（含 `__ticket/:ticket/` 前缀）
- **renderer 内联注入**：`HtmlCard` `srcDoc` 与 Browser Opaque 降级经 `ensureSdk()` 内联 `SDK_SOURCE`，并静态内联 `data-spherse-runtime` / `data-spherse-fetch-proxy`；`injectHeadScript` 用函数 replacer 保幂等
- `srcDoc` 注入顺序：
  - `buildFileSrcDoc` / `buildInlineSrcDoc`：`ensureCharset → ensureScrollable → ensureSdk → injectRuntimeScript → injectBase`（`<base href>` 置于 `<head>` 最前）
  - `buildOpaqueFallbackSrcDoc`：`ensureCharset → ensureScrollable → ensureSdk → injectRuntimeScript → injectFetchProxyConfig`（不调用 `injectBase`）

## host 侧 action 桥

- **入站单点路由**（`use-sdk-message-router.ts`）：`UiSdkBridge` 挂载唯一 `message` 监听，集中校验 `iframe-registry.ts`（`projectId`/`baseDir`/`container`/`sandboxOrigin`/`runtime`）与 `isAllowedSdkOrigin`
  - 校验通过后按 `type` 分发到 action / event / preview-fetch 处理器
- **`usePreviewFetchHandler`**：挂同一路由处理 Browser Opaque 降级的 `spherse:preview-fetch`，以 `entry.baseDir` 为权威基准读取 OPFS（单帧 32 并发，超限 429）
- **限流模型**（`ui-sdk/rate-limit.ts`，在 action dispatch 前执行）：
  - 通用限流：单帧 30 次/60s + 全局 120 次/60s；只读白名单 `{ data.read, data.get, data.keys, data.entries, data.query, api.call, host.get, runtime.get }` 免计（`data.set/delete/mutate` 计入通用配额）
  - 专用限流：`downloadFile`（10 次/60s，全局 30 次/60s）与 `ui.confirm`（5 次/60s + 3s 取消冷却）独立跳过通用桶不双扣；超限回 `rate_limited`、未知回 `unknown_action`、非法回 `bad_request`
- `registry` 为 `Map<action, handler>`（import 副作用注册，barrel 在 `ui-sdk/index.ts`）；`ActionContext` 经 `QueryClientContext` 读取运行期能力并拼入 `featureEnv`（无 Provider 传 `null`）

| 族 | action 与语义 |
|---|---|
| 导航 | `openFile`（`float`/`split`，窄屏或关闭时回落主视图）、`openExternalLink`（协议白名单，非宿主 loopback 在 browser feature 开时宽屏浮窗/窄屏跳 BrowserPage）、`floatContent`/`unfloatContent`、`splitContent`/`unsplitContent` |
| 会话 | `createSession`、`sendMessage`、`openSession`、`floatSession`/`unfloatSession` |
| 数据 | `data.read / get / set / delete / keys / entries / mutate / query`（见下节） |
| 文件与系统 | `uploadFile`（见下节）、`clipboard.writeText`（1MB 上限）、`download`（wire `downloadFile`，经 `saveBlob` 下载，50MB 上限，安全文件名 + 危险扩展名黑名单） |
| 宿主与交互 | `host.get`、`runtime.get`（卡片返回会话上下文，非卡片立即返回 `null`）、`ui.confirm`（串行独占 `SdkConfirmDialog`，300s 超时）、`showToast`、`api.call`、`emitAgentTriggerEvent` |

- 请求-响应：`respond` 仅在 ctx 含 `requestId` 与 `source` 时回 `spherse:response`；触发型 action 为 no-op

## api.call、uploadFile 与 data

- **`api.call` 只读白名单（13 个 op）**：`agents.list`/`get`、`sessions.list`/`listProject`/`get`/`messages`/`messagesPage`/`search`/`status`（含 `running`）、`content.get`/`listDir`/`stat`、`fileTree`
  - 以 `Object.hasOwn(ALLOWLIST, op)` 校验防原型链污染；错误码 `bad_request`/`unknown_op`/`request_failed`；写/管理变更一律走专用 action
- **`uploadFile`**：结构化克隆 `Blob`/`File` 经 `client.uploadFile` 落盘（desktop/web HTTP 100MB、`encodePathSegments`；browser RPC `content.upload` 20MB），成功后刷新文件树
  - 门控与约束：`file-upload` 门控；扩展名白名单（图/音/视/txt·json·md）；`name` reject 语义且优先于 `File.name`；`dirPath` 禁越界并拒 `.spherse`
  - 错误码：`not_supported` / `bad_request` / `unsupported_type` / `file_too_large` / `forbidden` / `upload_failed`
- **`data` 与 `$manifest`**：`file` 须以 `.data.json` 结尾且禁穿越段；大小写不敏感拒 `.spherse`（core `plugins/data/path-guard.ts` 仅豁免 `.spherse/data/cards/`，host `handlers/data.ts` 拒绝全部 `.spherse`）
  - `$` 前缀保留键双层拒绝（host 拒 `read/get/set/delete`，core 剔 `$` 键且 `read`/`writeRaw` 抛 `ForbiddenKeyError`）
  - 版本与乐观锁：`data.read` 返回含 `version`（sha256）快照并支持 `ifVersion` 条件读；`set`/`delete`/`mutate` 支持可选 `ifVersion` 与 `withVersion: true`（默认返回不变）
  - 细分错误码：host 透传 `version_conflict`（含 `currentVersion`）、`validation_failed`、`unknown_entry`/`manifest_stale`、`file_corrupted`/`forbidden_key`、`access_denied`/`bad_request`（不透原始异常）；SDK 构造 `SpherseSdkError`
  - `$manifest` 声明业务 queries / mutations（auto 字段、幂等 key 与 `ifVersion` 乐观锁）；页面 `data.query`/`mutate`（`origin: "sdk"`）与 agent 工具共用同一 `DataStore` 与 `FileWriteMutex`

## event 桥（host → iframe）

- iframe 经 `spherse:event-subscribe`/`unsubscribe` 订阅（每 iframe 上限 100，SDK 在 `pagehide` 批量退订）；host 校验同一 `iframe-registry.ts` 与 `entry.sandboxOrigin`
- **`file:update`**：SDK `resolveEventPath` 基于 `document.baseURI`（降级读 `__SPHERSE_FETCH_PROXY__.baseDir`）解析相对路径并防越界，SDK 与 host 双层大小写不敏感屏蔽 `.spherse`
  - host 经 300ms 按 path 防抖后定向推送；支持互斥 `{ path }` 或段边界归一化 `{ prefix }`（`""` 表项目根非 `.spherse` 全部变更），投递前清理已关窗口
- **`navigate`（renderer 本地，sticky，拒 filter）**：`deriveNavigateEvent(pathname, search)` 派生 `welcome`/`chat`/`file`/`browser`（瞬态路由返回 null），去重广播；浮窗/分窗不触发，切项目 `clear()`
- **`host:change`（renderer 本地，sticky，拒 filter）**：监听 `settings-store.theme` + `matchMedia`（`colorScheme`）、`locale`、`viewport`、`runtimeCapabilities` 与 `app-store` 项目名
  - 按 `container` 派生并深度去重推送，附单调 `revision` 防 `getHost()` 乱序
- **`session:update` / `agent:update`（转发 bus，非 sticky，拒 filter）**：经 `@spherse/contracts` 校验后仅转发 `{ sessionId, agentId, action }` / `{ agentId, action }`

## 运行时上下文与 HtmlCard 渲染

隔离架构决策见 [ADR-0023](../../dev/decisions/0023-html-iframe-sandbox-isolation.md)。

- `ChatAgentProvider`（`features/chat/chat-agent-context.tsx`）提供 `{ sessionId, agentId }`，`HtmlCardRenderer` 注入 `{ sessionId, agentId, projectId }`
  - 注入方式为静态内联 `data-spherse-runtime` + `onLoad` 补发 `spherse:runtime` + `iframe-registry` 登记供 `runtime.get` 拉取（非卡片容器 `getRuntime()` 立即 resolve `null`）
  - SDK 启动序：response → runtime → event → fetch-proxy → 同步读 `__SPHERSE__`；仅 `HtmlCard` 注入会话上下文，`SandboxedHtmlFrame` 不注入
- **Desktop / Web**：`HtmlCard` 与 `SandboxedHtmlFrame` 一律 `sandbox="allow-scripts allow-forms"`（Opaque Origin），相对资源走 Scoped Preview Ticket + CORS `*`
- **Browser**：
  - 独立 Sandbox Origin 就绪时：`HtmlCard` 经 `previewSandbox.registerCard()` 映射 `/__host/:hostId/api/projects/:projectId/preview/__card/:cardId`（卸载 `dispose()`）
    - `SandboxedHtmlFrame` 指向文件 URL；两者均用 `sandbox="allow-scripts allow-same-origin allow-forms"`（与宿主严格跨源）
  - 降级时经 `buildOpaqueFallbackSrcDoc()` 重写资产为安全 `blob:`/`data:` URL + `fetch-proxy`，走 Opaque `srcDoc`
- `file_path` 为图片时直接渲染 `<img>`；同 `file_path` 卡片由 `computeSupersededToolCallIds` 仅保留末张展开（手动展开置 `userTouched` 不收回）

## 会话 action 语义

- **`createSession`**：按 `agentId`/`agentSlug` 解析，resolve `{ sessionId }`（失败 `agent_not_found`/`create_failed`）；`open: false` 不跳转
- **`sendMessage`**：目标 streaming 中回 `session_busy`；已附着走 `chat.send`，否则走 RPC `sessions.sendMessage` 静默发送；`open: false` 优先于 `float`
- **`float` 降级**：由 `feature-registry` 按 `viewport: "wide"` 门控，窄屏（`<768px`）自动降级跳转主面板页面
