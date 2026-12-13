# UI SDK P0-Pre & P0 能力演进设计文档

> 日期：2026-12-13  
> 分支：`feat/ui-sdk-p0-capabilities`  
> 目标：在不放宽 PR #213 iframe 沙箱隔离边界的前提下，先收口 UI SDK 通信/错误/沙箱降级/文档漂移等地基债务（P0-Pre），再面向「完整 user 侧 AI 应用（首页 / Side Panel / 文件预览 / 聊天卡片）」落地 6 项高频刚需能力（P0），最大限度复用现有 Core / RPC / App 基础设施。

---

## 1. 背景与目标

PR #213 将三端内嵌 HTML 统一收口到隔离沙箱（Desktop/Web 为 `sandbox="allow-scripts allow-forms"` Opaque Origin；Browser 为独立 Sandbox Origin + 自动降级 Opaque），并引入 `SdkIframeRegistry` 登记校验。但在面向真实 AI 应用（个人看板、知识库、表单工作流、多 Agent 工作台）时，暴露出两类核心问题：

1. **地基债务（P0-Pre）**：
   - `packages/sdk` 四处 `message` 监听未校验 `event.source === window.parent`；
   - Browser 降级到 Opaque `srcDoc` 时，`useSpherseMessageListener` / `useEventBridge` / `usePreviewFetchBridge` 与 `HtmlCard.postRuntimeMessage` 仍取全局 `sandbox.getActiveSandboxOrigin()`，与降级帧的 `"null"` origin 错配导致 SDK 消息静默丢弃；
   - `call()` 型 action 在限流或参数校验失败时直接 `return` 不回 `spherse:response`，导致页面卡死 10s 后以 `spherse:timeout` 失败，且限流桶为全局单数组（一张高频卡片可拖垮首页/侧边栏）；
   - `api-adapter.ts` 的 `uploadFile` 在 Desktop/Web 路径用 `encodeURIComponent(dirPath)` 破坏嵌套目录上传；
   - `@spherse/sdk` 未导出完整 `SpherseSdk` TypeScript 类型；`packages/presets` 多个 Skill 存在 10 处与代码现状漂移/遗漏。
2. **高频刚需缺口（P0）**：
   - 无法感知宿主环境（暗色/浅色、语言、表面、视口、所在容器、项目信息、能力开关）；
   - Core `DataStore.query()` 已就绪，但 RPC 与 UI SDK 均未暴露 `data.query`；
   - `file:update` 仅支持单文件精确匹配，无法监听目录新增/修改；
   - PR #213 沙箱直接阻断 `navigator.clipboard.writeText()`、`<a download>`、`window.confirm()`，页面缺失复制、导出下载、二次确认三大基础能力；
   - 已有分栏（Split Pane）基础设施但 UI SDK 缺少 `splitContent` / `unsplitContent`；
   - `api.sessions` 缺 `listProject` / `get` / `messagesPage` / `search`，`sessions.status` 缺 `running` 态，事件桥缺 `session:update` / `agent:update`。

### 明确不做的事（本轮排除）

- 不提供宿主 `--sp-*` CSS 变量快照注入；
- 不新增通用项目文件写接口（`files.write` / `delete` 等，留 P1）；
- 不新增无状态单次 LLM 调用（`ai.complete`，留 P1）；
- 不新增宿主代管 `spherse.storage`（保持持久化落 `.data.json` 现状）；
- 不改动 `api-adapter.ts` 中 `getContent` / `listContent` / `getFileTree` 既有的 `catching()` 吞错兼容语义（留 P1 统一治理）。

---

## 2. P0-Pre 地基加固设计

### 2.1 SDK 入站消息源校验

在 `packages/sdk/src/runtime/` 的 4 个 `window.addEventListener("message", ...)` 处理器中统一前置守卫：
- `messaging.ts`（`spherse:response`）
- `context.ts`（`spherse:runtime`）
- `events.ts`（`spherse:event`）
- `fetch-proxy.ts`（`spherse:preview-fetch-response`）

守卫条件：`if (event.source !== window.parent) return;`。  
说明：在浏览器及 jsdom 中，iframe 内 `window.parent` 指向直接宿主窗口；若消息来自子 iframe、弹窗或同源其它窗口（如 Browser 沙箱兄弟帧），会被立即丢弃。

### 2.2 Per-Iframe Origin 与 Container 登记（修复 Browser 降级错配）

扩展 `packages/app/src/ui-sdk/iframe-registry.ts`：

```ts
export type SdkContainer =
  | "home"
  | "side-panel"
  | "chat-card"
  | "content-preview"
  | "floating-content"
  | "split-pane";

export interface SdkIframeEntry {
  projectId: string;
  baseDir?: string;
  container: SdkContainer;
  sandboxOrigin?: string | null;
}
```

- `SandboxedHtmlFrame`：新增可选 prop `container?: SdkContainer`（默认 `"content-preview"`）。
  - `welcome-page/index.tsx` 传 `"home"`；
  - `custom-side-panel/index.tsx` 传 `"side-panel"`；
  - `ContentView.tsx` / `ContentBody.tsx` / `ReadOnlyContentBrowser.tsx` 透传可选 `container?: SdkContainer`（默认 `"content-preview"`），`FloatingContentBrowserContainer` 传 `"floating-content"`，`SplitPaneView` 传 `"split-pane"`；
  - `HtmlCard.tsx` 固定传 `"chat-card"`。
- `sandboxOrigin` 登记规则与 ref 生命周期：
  - `SandboxedHtmlFrame` 与 `HtmlCard` 在 `browserState: { kind: "sandbox-url"; url: string; origin: string }` 内捕获创建时的 `origin = sandbox.getActiveSandboxOrigin()`（非空才走 `sandbox-url`），切换模式使用不同 React `key`（`sandbox-${reloadKey}` / `opaque-${reloadKey}`）确保挂载新 iframe；
  - `useSdkIframeRef` 保持 ref 回调引用稳定（`[]` 依赖），元数据变更经 `useEffect` 原地更新 `WeakMap` 条目，避免因 props 更新触发虚假 `unregister`；`unregisterSdkIframe(source)` 同时广播卸载监听器供 `ui.confirm` 立即取消挂起弹窗。
- `useSpherseMessageListener`、`useEventBridge`、`usePreviewFetchBridge` 统一改为：
  1. 先查 `const entry = getRegisteredSdkIframe(event.source)` 并断言 `entry && entry.projectId === projectId`；
  2. 再以该帧登记的 `expectedOrigin = entry.sandboxOrigin ?? null` 执行 `isAllowedSdkOrigin(event.origin, expectedOrigin)`；
  3. 回复 `postMessage` 时 `targetOrigin = expectedOrigin ?? "*"`。
- `HtmlCard.tsx` 的 `postRuntimeMessage` 同步按 `browserState.kind === "sandbox-url" ? browserState.origin : "*"` 计算 `targetOrigin`。

### 2.3 Per-Iframe 限流隔离与明确错误回包

1. **限流隔离（`packages/app/src/ui-sdk/rate-limit.ts`）**：
   - 将单一全局 `timestamps` 数组升级为：
     - 每帧配额：`WeakMap<MessageEventSource, number[]>`，上限 **30 次 / 60s**（无 `source` 的内部 `useDispatchAction` 调用不限流）；
     - 全局兜底配额：上限 **120 次 / 60s**，防多帧合力刷爆宿主；
   - `RATE_LIMIT_WHITELIST` 扩充为：`{ "data.get", "data.keys", "data.entries", "data.mutate", "data.query", "host.get" }`；
   - 为下载操作设置独立节流（单帧 **10 次 / 60s** + 全局 **30 次 / 60s**），为确认弹窗设置独立节流（单帧 **5 次 / 60s** + 取消后 **3s 冷却**），防止恶意页面连续轰炸；
2. **明确错误回包 & 数据路径加固**：
   - 限流触发时，若入站消息含 `requestId`，立刻回 `respond(ctx, false, { error: "rate_limited" })`（不再静默导致 10s 超时）；
   - `dispatchAction` 遇到未注册 action 且带 `requestId` 时，回 `respond(ctx, false, { error: "unknown_action" })`；
   - `handlers/data.ts` 全部 handler：规范化校验 `file`（禁前导 `/`、`\`、`.`/`..` 段、大小写无关禁首段 `.spherse`、必须以 `.data.json` 结尾），同步加固 Core `packages/core/src/plugins/data/path-guard.ts` 大小写无关 `.spherse` 拦截；参数校验失败回 `{ error: "bad_request" }`；`$` 保留键回 `{ error: "forbidden_key" }`；底层抛错回 `{ error: "data_error" }`；
   - `handlers/send-message.ts`：参数校验失败回 `{ error: "bad_request" }`。

### 2.4 嵌套目录上传编码修复

`packages/app/src/lib/rpc/api-adapter.ts` 的 `uploadFile` 在 HTTP 路径改为：

```ts
const trimmedDir = dirPath.replace(/^\/+|\/+$/g, "");
const encodedDir = trimmedDir ? encodePathSegments(trimmedDir) : "";
const res = await authedFetch(`${apiBase}/upload/${encodedDir}`, { ... });
```

与现有 `encodePathSegments` 保持一致，避免 `docs/sub` 被编码成 `docs%2Fsub` 导致 404/400。

### 2.5 `@spherse/sdk` TypeScript 类型导出

新增 `packages/sdk/src/types.ts` 声明完整 `SpherseSdk` 接口及所有参数、返回值、事件与宿主快照类型，在 `packages/sdk/src/index.ts` 使用 `export type` 导出，同时收窄 `packages/sdk/src/runtime/index.ts` 中 `Window.spherse` / `Window.Spherse` 为 `SpherseSdk`。

---

## 3. P0 高频刚需能力设计

### 3.1 宿主环境快照与能力探测（`host` / `getHost()` / `host:change`）

#### 数据结构

```ts
export interface SdkHostCapabilities {
  floatingChat: boolean;
  floatingContent: boolean;
  splitPane: boolean;
  fileUpload: boolean;
  fileDownload: boolean;
  agentTrigger: boolean;
  clipboardWrite: boolean;
}

export interface SdkHostInfo {
  surface: "desktop" | "web" | "browser";
  viewport: "wide" | "narrow";
  locale: string;
  colorScheme: "light" | "dark";
  container: SdkContainer;
  project: {
    id: string;
    name: string;
  };
  capabilities: SdkHostCapabilities;
}
```

#### 宿主组装与变更监听

- 新增 `packages/app/src/ui-sdk/host-snapshot.ts`（唯一登记入 `packages/app/src/lib/feature-gate.structure.test.ts` 的 `SURFACE_ACCESS_ALLOWLIST`，封装全部 `.surface` 读取与比较，保证 `useEventBridge` / `handlers/host` / `subscription-registry` 不触碰 `.surface`）：
  - `getColorScheme(themePref)`: 当 `themePref` 为 `"light"` / `"dark"` 时直接使用，否则读取 `window.matchMedia("(prefers-color-scheme: dark)").matches`；
  - `buildHostBaseSnapshot(bridge, { projectId, projectName, locale, colorScheme, viewport, runtimeCapabilities })`：通过 `isFeatureEnabled` 计算 `floatingChat` / `floatingContent` / `splitPane` / `fileUpload` / `agentTrigger`；`fileDownload` 按客户端 Blob 导出能力判定（`Boolean(bridge.saveBlob || typeof document !== "undefined")`），确保 Browser 端如实返回 `true`；`clipboardWrite` 按 `navigator.clipboard?.writeText` 判定；
  - `sameHostBaseSnapshot(a, b)`：精确比较所有字段，避免无关渲染重复广播。
- **拉取通道**：注册 `host.get` action（在限流白名单内），从 `SdkIframeRegistry` 取当前帧的 `container`，结合当前宿主状态构造 `SdkHostInfo` 并 `respond(ctx, true, info)`。
- **推送通道（sticky）**：`events.on("host:change", handler)`：
  - `useEventBridge` 在独立 `useEffect` 中跟踪 `locale`、`theme`、`viewport`、`prefers-color-scheme`、`projectName` 及 `QueryCache`（按 `CAPABILITIES_QUERY_HASH` 精准过滤），**绝不放入 message listener `useEffect` 依赖**以免触发 `registry.clear()`；
  - 订阅 `host:change` 时立即按该帧的 `container` 构造快照并回放；宿主公共字段变化时，为每个订阅帧按其各自 `container` 去重推送；
  - SDK 侧维护单调递增 `hostRevision`：收到 `host:change` 递增 revision 并更新 `cachedHost`；`getHost()` 每次主动向宿主拉取最新快照（并发去重共享 in-flight Promise），仅当期间未收到更新的 `host:change` 才回写 `cachedHost`，杜绝乱序覆盖。

### 3.2 Manifest 命名查询（`spherse.data.query`）

端到端复用 Core 已有的 `DataStore.query()`：

1. **`packages/contracts/src/data.ts`**：新增 `dataQueryResponse`：
   ```ts
   export const dataQueryResponse = Type.Object({
     version: Type.String(),
     value: Type.Unknown(),
     total: Type.Integer(),
     count: Type.Integer(),
     pagination: Type.Union([Type.Literal("cursor"), Type.Literal("offset-drift")]),
     nextAfter: Type.Optional(Type.String()),
     truncatedItems: Type.Optional(Type.Array(Type.Integer())),
     note: Type.Optional(Type.String()),
   });
   ```
2. **`packages/contracts/src/rpc-methods.ts`**：新增 `"data.query"`：
   - `params`: `{ projectId: string, file: string, name: string, params?: Record<string, unknown>, limit?: integer(1..100), after?: string }`
   - `result`: `schemas.dataQueryResponse`
3. **`packages/rpc/src/methods/data-group.ts`**：在 `dataGroup` 注册 `"data.query"`（与 `contracts/src/rpc-methods.ts` 保持完全一致的 TypeBox `params` 约束），调用 `ctx.data.query(params.file, params.name, params.params ?? {}, page)`，异常经 `toDataAppError` 转换。同步更新 3 处方法计数守卫测试：`packages/rpc/src/__tests__/method-schema-map.test.ts`（79 / 86）、`packages/server/src/__tests__/rpc-method-map.test.ts`（80）、`packages/browser/src/__tests__/worker-rpc.browser.test.ts`（79 + 6）与 `method-result-samples.ts`。
4. **`packages/app`**：`ApiClient.dataQuery` + `api-adapter.ts` + `ui-sdk/handlers/data.ts` 注册 `"data.query"`（校验 `.data.json` 与非 `.spherse/`，返回 `DataQueryResponseContract`）。
5. **`packages/sdk`**：`spherse.data.query({ file, name, params?, limit?, after? })`。

### 3.3 目录前缀文件订阅（`events.on("file:update", { path | prefix })`）

- SDK `events.on("file:update", filter, handler)`：
  - `filter` 支持 `{ path: string }` 或 `{ prefix: string }`（互斥；同时给或都不给抛 `spherse:invalid_event_filter`）；
  - `prefix` 路径解析规则（显式深度段栈解析，**禁止 `new URL` 静默钳位根外 `..`**）：
    - `""` → 项目根 `""`（仅匹配 `userFiles`，不含 `.spherse`）；
    - `"."` / `"./"` / `"./dir"` / `"../dir"` → 基于 `document.baseURI`（提取 `preview/(?:__(?:auth|ticket)/[^/]+/)?` 后基准目录）或 `about:srcdoc` 降级 `baseDir` 解析，按段压栈/弹栈，越过项目根立即返回 `null` 拒绝；
    - `"notes"` / `"notes/"` → 归一为 `"notes"`；绝对路径 `/` 或 `\` 拒绝；
  - **双层统一屏蔽 `.spherse`（大小写不敏感）**：SDK 侧与宿主 `EventSubscriptionRegistry` 对 **`path` 与 `prefix` 两种订阅**均拒绝第一段小写为 `.spherse` 的路径；`dispatchFileUpdate` 同样在派发前直接跳过 `.spherse` 子树。
- 宿主 `EventSubscriptionRegistry`：
  - `FileUpdateSubscription` 扩展为 `{ event: "file:update"; path: string } | { event: "file:update"; prefix: string }`；
  - `dispatchFileUpdate(payload)`：先跳过 `isProtectedMetaPath(path)`，再按精确相等（`path`）或目录段边界（`prefix === "" || path === prefix || path.startsWith(prefix + "/")`）匹配。

### 3.4 补齐沙箱阻断的 3 个基础交互

#### (1) `spherse.clipboard.writeText(text)`
- 只写不读，避免读取用户剪贴板中的敏感密码/Token；
- 校验 `typeof text === "string"`（否则 `bad_request`）、`text.length <= 1_048_576`（否则 `payload_too_large`）；
- 调用 `navigator.clipboard?.writeText(text)`，不可用返回 `not_supported`，异常返回 `clipboard_failed`。

#### (2) `spherse.download({ data, filename, mimeType? })`
- SDK 侧调用 `call("downloadFile", params, 60_000)`；`ActionContext` 补充透传 `saveBlob?: HostBridge["saveBlob"]`；
- 校验：
  - `data` 必须是 `Blob` 或 `string`（`string` 按净化后的安全 `mimeType` 转 `Blob`，未给或非安全类型回退 `application/octet-stream`），否则 `bad_request`；
  - 专用下载文件名校验：trim 后非空、长度 ≤ 255、非 `.`/`..`、拒绝控制字符（`\x00-\x1f`, `\x7f`）、Unicode BiDi 覆盖字符（`\u202A-\u202E`, `\u2066-\u2069`, `\u200E`, `\u200F`）、Windows 非法字符（`/\\:*?"<>|`）及尾部点/空格；
  - 扩展名安全黑名单：拒绝高危可执行/脚本/快捷方式/镜像扩展名（`exe`, `bat`, `cmd`, `com`, `msi`, `scr`, `ps1`, `psm1`, `vbs`, `vbe`, `js`, `jse`, `mjs`, `cjs`, `wsf`, `wsh`, `sh`, `command`, `hta`, `lnk`, `url`, `webloc`, `inetloc`, `desktop`, `jar`, `jnlp`, `reg`, `pif`, `cpl`, `app`, `dmg`, `pkg`, `apk`, `dll`, `so`, `dylib`, `iso`, `img`, `vhd`, `vhdx`, `appimage`, `terminal`, `mobileconfig`, `workflow`, `scpt`）→ `unsupported_type`；
  - 大小上限：50MB（`50 * 1024 * 1024`）→ `file_too_large`；
  - 双层频率限制：单帧 10 次 / 60s **且** 全局 30 次 / 60s → `rate_limited`；
- 执行：优先调用 `ctx.saveBlob(filename, blob)`（同步将 `packages/web/src/host-bridge-web.tsx` 的 `URL.revokeObjectURL` 改为 60s 延迟释放，防 Safari/iOS 大文件下载中断）；无 `saveBlob` 时（如 Desktop）使用宿主渲染进程 `<a download>` + 60s 延迟 `revokeObjectURL` 兜底。

#### (3) `spherse.ui.confirm({ title?, message, confirmText?, cancelText?, destructive? })`
- SDK 侧调用 `call("ui.confirm", params, 300_000)`（5 分钟超时）；
- 校验：`message` 为非空字符串且 ≤ 2000 字符，`title`（可选）≤ 200 字符，`confirmText`/`cancelText`（可选）≤ 40 字符，否则 `bad_request`；
- 防骚扰与完整生命周期管理（`packages/app/src/ui-sdk/confirm-store.ts`）：
  - 全局单一活跃确认框，已有 pending 时新请求立即回 `respond(ctx, false, { error: "confirm_busy" })`；
  - 独立限流（单帧 5 次 / 60s）+ 取消后 3s 冷却（冷却期拒绝 `rate_limited`），防止关闭后立刻重新弹框焦锁；
  - 绑定 `{ source, projectId, container }`：当 `unregisterSdkIframe(source)` 触发、或 `projectId` 切换、`UiSdkBridge` 卸载、或宿主侧 300s 定时器到期时，**自动关闭并幂等 resolve `false`**；
- UI 渲染：`UiSdkBridge` 渲染 `<SdkConfirmDialog />`，复用 `components/ui/alert-dialog.tsx`（Portal 到 body），展示来源容器标识（i18n，防伪造系统弹窗）与默认文案（`@spherse/i18n`：`ui-sdk.confirm.defaultTitle`、`ui-sdk.confirm.confirm`、`common.cancel`）；`onOpenChange(false)` 与按钮点击幂等结算一次。

### 3.5 分栏打开文件（`splitContent` / `unsplitContent` / `openFile({ split })`）

- SDK：
  - `spherse.splitContent(value: string | { path: string })` → `fire("splitContent", ...)`；
  - `spherse.unsplitContent()` → `fire("unsplitContent", {})`；
  - `spherse.openFile(value: string | { path: string; float?: boolean; split?: boolean })`。
- 宿主：
  - `handlers/split-content.ts`：校验 `path` 非空字符串；若 `isFeatureEnabled("content-split-pane", ctx.featureEnv)` 开启，调用 `useSplitPaneStore.getState().openSplit(ctx.projectId, { kind: "file", path })`；否则（窄屏或门控关闭）回落 `ctx.navigate("/project/${ctx.projectId}/content?path=...")`；
  - `handlers/unsplit-content.ts`：调用 `useSplitPaneStore.getState().closeSplit(ctx.projectId)`；
  - `handlers/open-file.ts`：支持 `split?: boolean`；`float` 与 `split` 同为 `true` 时以 `float` 优先（向后兼容），其次 `split`，否则主视图导航。

### 3.6 会话查询、运行态与实时事件补齐

1. **`api.call` 新增 4 个只读 op（共 13 个）**：
   - 先校验 `args` 缺省或为 plain object（否则 `bad_request`），并对数值型分页参数做前置范围校验（非法返回 `bad_request`）：
   - `"sessions.listProject"`：`client.listProjectSessions({ perPage })`（`perPage` 可选，校验为 1..100 整数）；
   - `"sessions.get"`：`client.getSession(agentId, id)`（`agentId`/`id` 非空字符串）；
   - `"sessions.messagesPage"`：`client.getSessionMessagesPage(agentId, id, { limit: limit ?? 20, before })`（`limit` 1..200 整数，`before` 可选整数；始终显式传 `limit` 避开 `api-adapter.ts:156` 无 `limit` 未分页坑）；
   - `"sessions.search"`：`client.searchSessions(q, { limit })`（`q` 字符串，`limit` 可选 1..100 整数）。
   - SDK 新增对应便捷方法：`api.sessions.listProject(opts?)`、`api.sessions.get(agentId, id)`、`api.sessions.messagesPage(agentId, id, opts?)`、`api.sessions.search(q, opts?)`。
2. **`sessions.status` 补齐 `running: boolean`（直连 Core 单一真相，同时覆盖聊天、后台运行与 Trigger）**：
   - `packages/core/src/services/sessions/sessions-service.ts`：`SessionStatus` 新增 `running: boolean`，在 `getSessionStatus` 直接由 `entry ? entry.runner.isBusy() : false` 计算（覆盖 WS 聊天、detached run 与 Trigger 运行，且无需改动 `ChatChannel`/`ChatSessionHub`/`ChatStarter`）；
   - `packages/contracts/src/sessions.ts`：`sessionStatus` 新增 `running: Type.Optional(Type.Boolean())`（Core/RPC 始终输出 boolean）；
3. **新增 2 个实时 Bus 事件订阅**：
   - `events.on("session:update", handler)`：消费 bus `session` 频道的 `type === "session_updated"` 事件，校验 payload 后推送 `{ agentId, sessionId, action }`（拒绝 filter）；
   - `events.on("agent:update", handler)`：消费 bus `agent` 频道的 `type === "agent_updated"` 事件，校验 payload 后推送 `{ agentId, action }`（拒绝 filter）。

---

## 4. 安全边界与测试计划

### 4.1 安全不变量

1. 不放宽任何 iframe `sandbox` 属性（继续保持无 `allow-same-origin`（Opaque）、无 `allow-modals`、无 `allow-downloads`、无 `allow-popups`、无 `allow-top-navigation`）。
2. SDK 四处 `message` 监听严格校验 `event.source === window.parent`。
3. 宿主三处 `message` 桥（action / event / preview-fetch）严格按该帧登记的 `entry.sandboxOrigin` 与 `entry.projectId` 校验。
4. `file:update` 前缀订阅双层屏蔽 `.spherse`（大小写不敏感）。
5. `clipboard` 仅写不读；`download` 拒绝高危可执行扩展名、限 50MB、限 10次/分；`ui.confirm` 全局单实例互斥防弹窗轰炸。

### 4.2 测试分层

- **`packages/contracts`**：`data.query` 与 `sessions.status.running` schema 解析单测。
- **`packages/rpc`**：
  - `method-schema-map.test.ts` 与 `method-result-samples.ts` 更新；
  - `data-group` 的 `data.query` 真实 `DataStore` 契约测试（不 mock `DataStore.query`）；
  - `sessions-group` 的 `sessions.status` 真实 `ChatSessionHub` 运行态 `running: true/false` 契约测试。
- **`packages/sdk`**：
  - 全量补齐 `event.source === window.parent` 正反单测（messaging / context / events / fetch-proxy）；
  - `data.query`、`host` / `getHost`、`clipboard`、`download`、`ui.confirm`、`splitContent` / `unsplitContent`、`api.sessions.*`、`file:update` prefix、`host:change` / `session:update` / `agent:update` 单测。
- **`packages/app`**：
  - 全部新 handler 单测（`clipboard`、`download`、`confirm`、`split-content`、`unsplit-content`、`host`、`data.query`、`api` 新增 op、`rate-limit` per-iframe 隔离）；
  - `EventSubscriptionRegistry` & `useEventBridge` 单测（`file:update` prefix + `.spherse` 拦截、`host:change` sticky + 去重、`session:update`、`agent:update`）；
  - `SdkConfirmDialog` Testing Library 交互渲染测试；
  - `api-adapter.test.ts` 嵌套 `dirPath` 上传编码测试；
  - `SandboxedHtmlFrame` / `HtmlCard` Browser Opaque 降级 origin 匹配测试；
  - `feature-gate.structure.test.ts` 保持全绿。
- **`packages/desktop` E2E**：运行 `ui-sdk.spec.ts`、`ui-sdk-bridge.spec.ts`、`ui-sdk-data-crud.spec.ts`、`iframe-sandbox-security.spec.ts`（并补充核心 P0 场景验证）。
