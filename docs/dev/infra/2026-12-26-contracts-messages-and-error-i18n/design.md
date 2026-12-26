# 设计文档：边界 Message 契约精确化与错误码/Core 文案 i18n 化

日期：2026-12-26
范围：2 个独立串联 PR（**PR-1** `@spherse/contracts` Message 骨架 Schema 去 `Type.Unknown()` → **PR-2** Chat 错误码与分类器统一 + 错误/Core 文案 i18n 化）

---

## 1. 背景与目标

在 Chat 事实流收敛（PR-B #278）之后，跨层边界仍残留两类正交债务（对应 `docs/dev/backlog.md` 3 条长期技术债）：

1. **边界契约 `Type.Unknown()` 过宽**：`packages/contracts/src/websocket.ts`（3 处：`agentMessage` / `assistantMessage` / `toolResultMessage`）、`sessions.ts`（2 处：`sessionMessagesResponse` / `sessionMessagesPageResponse.entries[].message`）与 `debug.ts`（1 处：`turnContextSnapshot.messages`）共 6 处均用 `Type.Unknown()` 或 `Type.Unsafe<...>(Type.Unknown())` 承接消息对象，运行时对结构完全不做校验。
2. **错误码与用户可见文案未收口**：
   - `packages/rpc/src/chat/classify-run-error.ts` 与 `packages/app/src/features/chat/model/classify-error.ts` 并行维护两套错误分类正则，且都将程序性错误（如非网络类 `TypeError`、`ValidationError`）兜底为 `Transient`（诱导用户重试）；
   - `RuntimeClosedError` / `ChannelClosedError` / `SessionBusy` / `NotFoundError` 缺少语义化 `ErrorEventCode`，且 `connection.ts:223`（`attachment.ready.catch`）与 `chat-group.ts` → `session-link-rpc.ts` 的 RPC 报错链路均未传递 `ErrorEventCode`，直接把英文异常文案透给 UI；
   - `@spherse/core` 内存在 3 处面向用户的硬编码语言：`catalog.ts` / `zhipu-images.ts` 硬编码 `"智谱"`，`generate-image.ts` 在 `details.errorMessage` 中混杂中文文案与非标准 code 字符串且错误态缺失 `cardType: "image"`，`plugins/trigger/template.ts` 的 `{{weekday}}` 硬编码 `"zh-CN"`。

### 非目标与不变量
- **零持久化格式破坏**：已落盘的会话 JSONL 中旧版 `AgentMessage`（含历史 SQLite 迁移留存的 `bashExecution`/`custom`/`branchSummary`/`compactionSummary` 4 类 legacy role）与旧版 `ImageCardDetails`（可能缺 `cardType` 与 `errorCode`）必须 100% 继续通过读取与渲染。
- **保留语义上本就开放的 `Type.Unknown()`**：用户自定义 KV（`data.ts`）、通用 RPC 信封载荷（`rpc.ts`）、工具参数/部分结果（`toolArgs` / `partialResult` / `control/requested.args` / `debug.ts` `parameters` & `events[].data`）与二进制上传（`rpc-methods.ts` `file`）语义上本就是开放载荷，本次不动。
- **不让 `@spherse/core` 依赖 `@spherse/i18n`**：Core 仅输出稳定英文默认/结构化 `errorCode` + `errorParams`，或通过 `localeOf(ctx)` 读取宿主注入的 locale 回调；三语翻译统一留在 `@spherse/i18n` 与 `@spherse/app`。
- **保持 `@spherse/contracts` 纯数据契约定位**：启发式错误文本分类纯函数放 `@spherse/rpc` 根入口（browser-safe，app 已直接依赖），不扩张 `@spherse/contracts` 职责边界。

---

## 2. PR-1 设计：`@spherse/contracts` Message 骨架 Schema

### 2.1 关键 TypeBox / Fastify 约束：`additionalProperties: Type.Unknown()`
`parseContract` 内部走 `Value.Parse`（包含 `Value.Clean`），Fastify 响应序列化走 `fast-json-stringify`——两者对于**未显式声明 `{ additionalProperties: Type.Unknown() }`** 的 `Type.Object(...)` 都会直接剥离未声明字段（连 `additionalProperties: true` 也会被 `Value.Clean` 剥离）。

因此 `packages/contracts/src/messages.ts` 中**每一个**内容块与消息 `Type.Object(...)` **必须**显式传入 `{ additionalProperties: Type.Unknown() }`，确保 `_attachments`、`usage.cost`、`thinkingSignature`、`redacted`、`thoughtSignature`、`argumentsError`、`sections`、`toolsAdded`/`toolsRemoved`、`nestedCalls`、`durationMs` 等全部 pi-ai / Spherse 扩展字段在往返解析与 Fastify 序列化后完整保留。

### 2.2 新增 `packages/contracts/src/messages.ts`
- **内容块（Content Blocks，均带 `{ additionalProperties: Type.Unknown() }`）**：
  - `textContentSchema`: `{ type: "text", text: string }`
  - `imageContentSchema`: `{ type: "image", data: string, mimeType: string }`
  - `thinkingContentSchema`: `{ type: "thinking", thinking: string }`
  - `toolCallContentSchema`: `{ type: "toolCall", id: string, name: string, arguments?: Record<string, unknown> }`
  - `assistantContentBlockSchema`: `Type.Union([textContentSchema, thinkingContentSchema, toolCallContentSchema])`
  - `userOrToolContentBlockSchema`: `Type.Union([textContentSchema, imageContentSchema])`
- **规范消息 + 历史迁移角色兼容（均带 `{ additionalProperties: Type.Unknown() }`）**：
  - `userMessageSchema`: `{ role: "user", content: string | userOrToolContentBlockSchema[], timestamp?: number, _attachments?: unknown[] }`
  - `assistantMessageSchema`: `{ role: "assistant", content: assistantContentBlockSchema[], api?: string, provider?: string, model?: string, stopReason?: string, errorMessage?: string, timestamp?: number }`
  - `toolResultMessageSchema`: `{ role: "toolResult", toolCallId: string, toolName: string, content: userOrToolContentBlockSchema[], details?: unknown, isError?: boolean, timestamp?: number }`
  - `systemMessageSchema`: `{ role: "system", content: string | textContentSchema[], timestamp?: number }`
  - `legacyAgentMessageSchema`: `{ role: "bashExecution" | "custom" | "branchSummary" | "compactionSummary", timestamp?: number }`（兼容 `sqlite-migrator.ts` 白名单历史落盘角色，同时仍严格拒绝未知 `role` 与畸形 `user`/`assistant`/`toolResult`/`system` 消息）
  - `agentMessageSchema`: `Type.Union([userMessageSchema, assistantMessageSchema, toolResultMessageSchema, systemMessageSchema, legacyAgentMessageSchema])`
- **3 个契约文件接线（共 6 处）**：
  - `packages/contracts/src/websocket.ts`：用 `Type.Unsafe<AgentMessage>(agentMessageSchema)`、`Type.Unsafe<AssistantMessage>(assistantMessageSchema)`、`Type.Unsafe<ToolResultMessage>(toolResultMessageSchema)` 替换原 3 处 `Type.Unsafe<...>(Type.Unknown())`——经 `@sinclair/typebox@0.34` 验证，`Type.Unsafe(schema)` 保留内层 `Kind`，`Value.Check` / `Value.Parse` / `TypeCompiler` / Fastify 均执行真实骨架校验，同时保持 `ChatSessionEvent` 对接 `@spherse/core` 类型的零破坏；
  - `packages/contracts/src/sessions.ts`：`sessionMessagesResponse` 改为 `Type.Array(agentMessageSchema)`，`sessionMessagesPageResponse.entries[].message` 改为 `agentMessageSchema`（直接派生 `AgentMessageContract`，清理过时的 opaque JSON JSDoc 注释）；
  - `packages/contracts/src/debug.ts`：`turnContextSnapshot.messages` 改为 `Type.Array(agentMessageSchema)`；
  - `packages/contracts/src/index.ts`：按「导出面镜像契约面」规则全量导出 `messages.ts` 的 `schemas` 与派生类型。

### 2.3 测试与受影响夹具
- 新增 `packages/contracts/src/__tests__/messages.test.ts`：
  - 正向样本 + `parseContract` / `parseChatServerEvent` / `parseChatSessionEvent` + Fastify 往返保留扩展字段（`_attachments`、`usage.cost`、`thinkingSignature`、`sections`、`nestedCalls`）；
  - 负向样本（缺 `role`、未知 `role`、缺 `content`、非数组 `assistant.content`、缺 `toolCallId`/`toolName`、非法 content block）；
  - 编译期 assignability 测试：校验 `UserMessage`、`AssistantMessage`、`ToolResultMessage`、`Extract<Message, { role: "system" }>`、`AgentMessage` 均可赋值给对应 contract 静态类型。
- 修正 4 处不满足骨架 schema 的存量测试夹具：`packages/contracts/src/__tests__/api-contracts.test.ts:145`、`packages/app/src/features/chat/model/history-entries.test.ts`、`packages/app/src/features/chat/runtime/history-loader.test.ts`、`packages/app/src/features/chat/model/persisted-entries.test.ts`。
- 同步更新 `packages/contracts/README.md` 与 `docs/dev/backlog.md`。

---

## 3. PR-2 设计：Chat 错误码统一 + 分类器收口 + Core/Server 文案 i18n 化

### 3.1 `ErrorEventCode` 扩充与单一分类器（`@spherse/contracts` + `@spherse/rpc` + `@spherse/app`）
- **`@spherse/contracts`（`websocket.ts`）**：扩充 `ErrorEventCode`：
  - 既有：`ModelNotConfigured`、`Auth`、`InsufficientCredits`、`Permanent`、`Transient`
  - 新增：`RuntimeClosed = "RUNTIME_CLOSED"`、`SessionNotFound = "SESSION_NOT_FOUND"`、`SessionBusy = "SESSION_BUSY"`
- **`@spherse/rpc`（根入口导出 `classifyChatErrorMessage`，与 `classifyRunError` 共享单一规则源）**：
  - 新增 `packages/rpc/src/chat/classify-error-message.ts` 并从 `packages/rpc/src/index.ts` 导出 `classifyChatErrorMessage(message: string): ErrorEventCode`（同步 `packages/rpc/src/__tests__/exports.test.ts` 与 `packages/rpc/README.md`）：
    1. `InsufficientCredits`（402 / quota exhausted / insufficient credits）
    2. `ModelNotConfigured`（`model is not configured` / `no model configured`）
    3. `Auth`（401 / 403 / invalid api key / no api key / provider is not configured）
    4. `RuntimeClosed`（`channel.*closed` / `runtime.*closed` / `shutting down`）
    5. `SessionNotFound`（`session .* not found`）
    6. `SessionBusy`（`already running` / `session is busy` / `already has a turn in progress`）
    7. **网络/瞬态错误优先于 `TypeError`**：先匹配网络/限流/5xx（`fetch failed` / `failed to fetch` / `load failed` / `networkerror` / `rate limit` / `timeout` / `overloaded` / `bad gateway` / `service unavailable` / `gateway timeout` / 带 HTTP/status 上下文的 `502`/`503`/`504`）→ `Transient`（防止 Node/Browser 的 `TypeError: fetch failed` 被误判为不可重试）；
    8. 程序性/校验/上下文超限错误 → `Permanent`（`ValidationError`、`TypeError`、`ReferenceError`、`SyntaxError`、`RangeError`、context length exceeded、`invalid request`/`model`、`unsupported`）；
    9. 其余未知外部 provider 文案兜底 `Transient`。
  - **`classifyRunError(err)`（`packages/rpc/src/chat/classify-run-error.ts`）**：
    1. `ModelNotConfiguredError` → `ModelNotConfigured`
    2. `RuntimeClosedError` / `ChannelClosedError` → `RuntimeClosed`
    3. `ConflictError` / `ValidationError`：若 `err.message` 命中 busy 语义（`/already running|session is busy|already has a turn in progress/i`）→ `SessionBusy`；否则 → `Permanent`（工具名冲突、JSONL CAS 冲突、普通参数校验失败均不误报 `SessionBusy`）
    4. `NotFoundError`：若 `err.message` 命中 session 不存在语义（`/session\b.*not found/i`）→ `SessionNotFound`；否则 → `Permanent`
    5. `AccessDeniedError` → `Permanent`
    6. HTTP status：402 → `InsufficientCredits`，401/403 → `Auth`，429 / >=500 → `Transient`，其余 4xx → `Permanent`
    7. **先判 `isNetworkError(err)`（纳入 `failed to fetch` / `load failed`）→ `Transient`**
    8. **再判 `TypeError` / `ReferenceError` / `SyntaxError` / `RangeError` → `Permanent`**
    9. 其余 `err instanceof Error` 交由 `classifyChatErrorMessage(err.message)`。
- **打通全链路 `ErrorEventCode` 传递**：
  - `packages/rpc/src/host/connection.ts:221-227`：`attachment.ready.catch` 发 `error` 帧补上 `code: classifyRunError(err)`；
  - `packages/rpc/src/methods/chat-group.ts`：`chat.send` / `chat.retry` / `chat.withdraw` / `chat.abort` / `chat.resolveControlRequest` 捕获异常重抛 `RpcAppError` 时在 `data` 附带 `{ errorCode: classifyRunError(err) }`；
  - `packages/app/src/features/chat/runtime/session-link-rpc.ts`：从 `RpcCallError.data?.errorCode` 提取合法 `ErrorEventCode` 写入 `emitError(err.message, code)`；
  - `packages/app/src/features/chat/model/classify-error.ts`：直接复用 `@spherse/rpc` 导出的 `classifyChatErrorMessage`；
  - `packages/app/src/features/chat/model/entry-reducer.ts`：`applyError` 在 `code === undefined` 时回落 `classifyChatErrorMessage(message)`；当 `code === ErrorEventCode.SessionBusy` 时保持当前 `state.streaming` 不被强行置 `false`（后端仍在运行，避免误导用户重复点击重试）；
  - `packages/app/src/features/chat/ErrorMessageSection.tsx`：映射 `RuntimeClosed` / `SessionNotFound` / `SessionBusy` 三语文案，并在 `RuntimeClosed` / `SessionNotFound` / `SessionBusy` / `InsufficientCredits` 时隐藏重试按钮。

### 3.2 `@spherse/core` 面向用户文案 i18n 化（3 处一次收口）

1. **Provider 显示名统一（`catalog.ts` & `zhipu-images.ts`）**：
   - `packages/core/src/services/models/catalog.ts:124` 与 `packages/core/src/services/models/zhipu-images.ts:196` 将 `"智谱"` 改为 `"Zhipu"`（与 `catalog.ts:74` `zai: "Zhipu"` 及全部内置供应商命名一致），同步更新 `zhipu-images.test.ts:235`。
2. **`generate_image` 结构化错误码 + 补齐错误态 `cardType` + `ImageCard` i18n**：
   - `packages/core/src/plugins/fs/tools/generate-image.ts`：
     - 定义并导出 `ImageGenerationErrorCode`（`"not_configured"` | `"model_not_found"` | `"image_input_unsupported"` | `"reference_too_many"` | `"reference_empty_path"` | `"reference_access_denied"` | `"reference_not_found"` | `"reference_empty"` | `"reference_too_large"` | `"reference_total_too_large"` | `"reference_read_failed"` | `"reference_unsupported_mime"` | `"aborted"` | `"no_image_returned"` | `"provider_error"` | `"unknown"`）；
     - `ImageCardDetails` 增加可选 `errorCode?: ImageGenerationErrorCode` 与 `errorParams?: Record<string, string | number>`；
     - **所有错误返回路径统一带上 `cardType: "image"`**（返回 `ImageCardResultDetails`，修掉落盘/刷新后错误卡被 `buildCardFromToolResult` 静默丢弃的存量 Bug）；
     - 工具给 LLM 的 `content[0].text` 统一为英文；
   - `packages/app/src/features/chat/model/chat-tool-projection.ts`：`buildCardFromToolResult` 兼容 `isImageCardResultDetails(details) || isImageCardDetails(details)`（覆盖历史已落盘无 `cardType` 的错误卡片），仅在 `errorCode` / `errorParams` 非 `undefined` 时透传；
   - `packages/app/src/features/chat/ImageCard.tsx`：按 `errorCode`（含兼容历史卡片 `errorMessage === "not-configured"` / `"model-not-found"`）映射到 `@spherse/i18n` 三语 key（`chat.imageError.*`）；`provider_error` 保留/插值展示 `card.errorMessage`，无 `errorCode` 回落 `card.errorMessage ?? t("chat.imageGenerateFailed")`。
3. **Trigger `{{weekday}}` 动态 Locale（三端统一接入）**：
   - 新增 `packages/core/src/locale.ts`（与 `logger.ts` 同级，不触发插件分层限制）：使用 `WeakMap<Context, () => string>`，以 Cordis 4.x 根上下文 symbol **`ctx[symbols.root]`** 为 key，提供 `setHostLocale(root, getLocale)` 与 `localeOf(ctx): string | undefined`；
   - `packages/core/src/host/create-agent-host.ts`：`CreateAgentHostOptions` 新增 `getLocale?: () => string`，启动时调 `setHostLocale(root, options.getLocale)`；
   - `packages/core/src/plugins/trigger/template.ts`：`TemplateContext` 新增 `locale?: string`，`weekday` 用 `Intl.DateTimeFormat(ctx.locale || undefined, { weekday: "long" })`（非法 locale tag 自动 `try/catch` 回退系统默认 locale）；
   - `TriggerService` → `TriggerManager` → `TriggerExecutor` 注入 `getLocale: () => localeOf(ctx)`，每次触发实时读取当前语言；
   - **三端宿主接入**：
     - `packages/server/src/index.ts`：`CreateServerOptions` 新增 `getLocale?: () => string` 透传给 `createAgentHost`；
     - `packages/desktop/electron/server.ts`：传入 `getLocale`（来自 `./settings.js`）；
     - `packages/browser/src/worker/rpc-app.ts`：传入 `getLocale: () => (typeof navigator !== "undefined" ? navigator.language : "en")`。

### 3.3 文档与 Backlog 同步
- PR-1：更新 `packages/contracts/README.md`，删除 `docs/dev/backlog.md` 中「消除 server contract 中的 `Type.Unknown()`」条目。
- PR-2：更新三语 `packages/i18n/src/locales/{en,zh-CN,zh-TW}.ts`，更新 `packages/rpc/README.md`、`packages/core/src/__tests__/exports.test.ts`、`docs/official/architecture/chat.md`，删除 `docs/dev/backlog.md` 中「chat 错误分类兜底 TRANSIENT 的收敛」「server/core 错误消息 i18n」「把 core 内面向用户的文案接入 `@spherse/i18n`」3 条条目。
