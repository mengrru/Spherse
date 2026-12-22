# 关闭 Browser 主站 SW 直连 OPFS 漏口（收口至 Worker 单一 OPFS 网关）

> 日期：2026-12-23
> 类型：infra（Browser / Preview 架构收敛 4 步曲之 PR 2）
> 关联 ADR：`docs/dev/decisions/0024-storage-package-opfs-gateway.md`
> 涉及包：`@spherse/browser`

## 1. 背景与目标

ADR-0024（PR #263）已将沙盒 HTML 预览、项目 ZIP 导出、项目注册表与模型配置全部收口到 DedicatedWorker 内的单一 FIFO `OpfsDriver`，但当时有意保留了最后一处直接读 OPFS 的路径：

- 主站 Service Worker（`packages/browser/src/sw/index.ts`）处理 `/api/projects/:projectId/preview/*` 非文档子资源（`theme.css`、图片、音视频等）时，仍直接调用 `readOpfsPreviewResource()` 访问 `navigator.storage.getDirectory()` + `handle.getFile()`；
- 为此被迫保留 `packages/browser/src/sandbox/opfs-preview.ts` 中 ~160 行直读 OPFS + 注册表缓存代码，以及一份与 `@spherse/storage/opfs` 重复的锁重试文件 `packages/browser/src/opfs-lock-retry.ts`；
- 同时还将 `@spherse/core`、`@spherse/sdk` 与 `SDK_SOURCE` 整体打进了 `dist/sw.js`。

本 PR 完成严格单一 OPFS 网关的最终闭环：

1. 将主站 `sw/index.ts` 的预览子资源请求改为经 per-request `MessageChannel` 转发给受控顶层窗口，再由窗口主线程转交 `RuntimeWorker.readPreviewResource()`（最终落入 DedicatedWorker 单一 FIFO `OpfsDriver` 的 `OpfsFsPort.readFileSlice`）。
2. 彻底删除 `packages/browser/src/sandbox/opfs-preview.ts` 中的直读 OPFS 代码（`readOpfsPreviewResource`、`invalidateOpfsPreviewRegistry`、`loadRegistry`、`openProjectFileHandle` 与死字段 `storageScopePrefix`），该文件收敛为仅保留纯网关入口 `servePreviewResource`。
3. 彻底删除重复副本 `packages/browser/src/opfs-lock-retry.ts` 及其测试 `packages/browser/src/__tests__/opfs-lock-retry.node.test.ts`。
4. 使 `dist/sw.js` 保持单文件自包含且彻底脱离 `@spherse/core` / `@spherse/sdk` / OPFS，收缩 `tsconfig.sw.json` 范围至 `["src/sw"]`。

## 2. 协议与模块设计

### 2.1 `packages/browser/src/sw/preview-channel.ts`（SW 侧纯转发与协议定义）

定义同源 SW ↔ Window 的最小按次请求协议（仅用 DOM/WebWorker 共有结构接口，兼容 `tsconfig.json`、`tsconfig.test.json` 与 `tsconfig.sw.json`）：

- `SW_PREVIEW_REQUEST_TYPE = "spherse:sw-preview-request"`（主线程经 `import type` 复用字面量类型，避免 Rollup 在 `main` 与 `sw` 入口间拆出共享 chunk，保证 `dist/sw.js` 单文件自包含）。
- `SW_PREVIEW_TIMEOUT_MS = 25_000`（高于 `RuntimeWorker` 的 `PREVIEW_BIN_TIMEOUT_MS = 15_000`，为冷启动预留余量并让 Worker 超时优先显式透出）。
- `SwPreviewResponseMessage` 支持 `retryable?: boolean`：当候选窗口处于 `blocked` / `taken-over` 态时立即回 `{ ok: false, status: 503, retryable: true, message }`，避免 25s 空等。

导出纯可测函数 `forwardPreviewRequestToClient(clients, clientId, request, options?)`：

1. **顶层窗口候选列表构造（排除嵌套 iframe）**：
   - 仅接纳 `client.type === "window" && client.frameType !== "nested"`（避免同源嵌套 `<iframe>` 接收无监听器的端口）。
   - 若 `clientId` 命中合法顶层窗口则排首位；随后追加 `clients.matchAll({ type: "window", includeUncontrolled: true })` 中其余顶层窗口，按 `focused` → `visibilityState === "visible"` → 其余排序并按 `id` 去重。
   - 无候选窗口时立即返回 `503`。
2. **Per-request `MessageChannel` + `AbortSignal` + `retryable` 回退**：
   - 若 `options?.signal?.aborted` 直接返回 `503`；请求进行中监听 `signal` 的 `{ once: true }` `abort` 事件，触发时立刻清理定时器、关闭 `port1` 并结束等待（覆盖 `<video>`/`<audio>` Range seek 与页面刷新中止）。
   - 依次向候选窗口发送 `client.postMessage(message, [channel.port2])`：
     - 若窗口回复 `ok: true`，按 `NULL_BODY_STATUSES = {101, 204, 205, 304}` 构造 `Response` 返回；
     - 若窗口回复 `ok: false && retryable: true`（例如前台焦点是 `blocked` 标签页，而后台另一个标签页持有活跃实例），立刻跳过并尝试下一个候选窗口；
     - 若 `ok: false && !retryable`、超时或无可用候选，返回 `503`（`text/plain; charset=utf-8` + `X-Content-Type-Options: nosniff`）。

### 2.2 `packages/browser/src/client/sw-preview-bridge.ts`（主线程三态监听桥）

导出 `createSwPreviewBridge(readPreview, container?)` 返回 `{ activate(), deactivate(), dispose() }`：

- 在 `packages/browser/src/main.tsx` 调用 `bootBrowserApp()` **之前**同步注册（并调用 `container.startMessages?.()`，防止 `DOMContentLoaded` 前入站 SW 消息在 Safari/WebKit 中排队挂起），初始处于 `booting` 态：
  - **`booting`**：等待 `activate()` 或 `deactivate()` 唤醒（覆盖 `acquireBrowserInstanceLock()` 400ms 宽限期内的早期请求）；
  - **`active`**（在 `mountApp` 通过 `activeLease.isActive()` 校验后、`createAppRoot(bridge)` 之前激活）：转发至 `readPreviewFromDefaultRuntimeWorker(...)`，成功时以 Transferable `[body]`（`body.byteLength > 0`）零拷贝回传；异常回传 `{ ok: false, status: 503, message }`（`retryable: false`）；
  - **`inactive`**（`renderGate("blocked")` 或 `handleTakenOver` 调用 `deactivate()`）：立刻回传 `{ ok: false, status: 503, retryable: true, message }` 并关闭 `replyPort`，零超时卡顿且允许 SW 立刻切换至活跃标签页。
- 校验入站来源：若 `container.controller && ev.source && ev.source !== container.controller` 则忽略（同时兼容 `includeUncontrolled: true` 场景下 `controller === null`）。

### 2.3 瘦身与删除

- `packages/browser/src/sw/index.ts`：移除 `readOpfsPreviewResource` 导入；文档类请求仍在 SW 内同步返回 `403`；非文档请求调用 `forwardPreviewRequestToClient(swScope.clients, event.clientId, ..., { signal: event.request.signal })`。
- `packages/browser/src/sandbox/opfs-preview.ts`：删除全部直读 OPFS 逻辑（~160 行）与死选项 `storageScopePrefix`，仅保留纯 `servePreviewResource`。
- 删除 `packages/browser/src/opfs-lock-retry.ts` 与 `packages/browser/src/__tests__/opfs-lock-retry.node.test.ts`。
- `packages/browser/tsconfig.sw.json` 的 `include` 收窄为 `["src/sw"]`。

## 3. 验证计划

1. 新增 `packages/browser/src/__tests__/sw-preview-bridge.node.test.ts`：
   - SW 转发器：`clientId` 优先、排除 `frameType === "nested"`、`blocked` 标签页返回 `retryable: true` 时立即切换至活跃后台标签页、无窗口返回 `503`、`200`/`206`/`304`（空体）响应、`AbortSignal` 中止清理、超时清理；
   - 主线程三态桥：`booting` 排队等待 `activate()` / `deactivate()`、`active` Transferable 零拷贝转发与读失败 `503`、`inactive` 立刻返回 `retryable: true`、`startMessages()` 调用、`dispose()` 清理。
2. 更新 `packages/browser/src/__tests__/opfs-preview.node.test.ts`：全量基于 `servePreviewResource` 内存 `PreviewFileReader` 桩。
3. 核验 `git grep "getDirectory(" -- packages/browser/src ':!packages/browser/src/__tests__'` 命中数为 `0`，以及 `dist/sw.js` 无外部 chunk import。
4. 运行全量 `npm run verify`、`npm run check:bundle -- --strict` 与 Browser E2E `packages/browser/e2e/browser-runtime.spec.ts`。
