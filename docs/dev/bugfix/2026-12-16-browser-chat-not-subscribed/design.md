# Design: 修复 Browser 版聊天报错 `Not subscribed to session` 及跨端订阅恢复竞态

- 日期：2026-12-16
- 状态：implemented（已完成设计评审、实现、独立代码审查与全部反馈修复）
- 分支：`fix/browser-chat-not-subscribed-session-7a2c`（基于 `origin/dev` `67a47ee8`）
- 复现环境：Prod（已部署最新 `main`，含 PR #241–#244）、手机浏览器，对话第 1 句成功后第 2 句报错 `Not subscribed to session`，刷新后反复复现

---

## 1. 背景与根因分析

### 1.1 报错源头

全仓 `"Not subscribed to session"` 唯一抛出处为 `packages/rpc/src/methods/chat-group.ts:11`：

```ts
function requireAttachment(
  conn: RpcConnectionState,
  params: { projectId: string; agentId: string; sessionId: string },
): ChatAttachment {
  const attachment = conn.chatAttachment(params.projectId, params.agentId, params.sessionId);
  if (!attachment) throw new RpcAppError(102, "Not subscribed to session");
  return attachment;
}
```

`conn.chatAttachment` 查询当前 `RpcConnectionHandler` 实例独占的 `subscriptions: Map<string, ChatAttachment>`（`packages/rpc/src/host/connection.ts:42,65-67`），key 为 `chat:${projectId}:${agentId}:${sessionId}`。在 Browser 版中每个 DedicatedWorker 启动后于 `BrowserRpcApp.attachPort` 创建唯一 `RpcConnectionHandler`；订阅表仅在收到 `sub` 时写入、收到 `unsub` 时删除或在 `onClose` 时清空。

客户端侧只有当 `session-link-rpc` 的 `link.isOpen() === true` 时，`outbound-actions.ts` 才会发起 `chat.send`。因此第 1 句成功、第 2 句报 `102 Not subscribed to session` 必然源于客户端 `open` 状态与当前服务端/Worker `RpcConnectionHandler.subscriptions` 失步。

### 1.2 已确认缺陷清单

1. **Browser `RuntimeWorker` 重建唤醒顺序颠倒（B1）**
   - `packages/browser/src/client/runtime-transport.ts:278-281`：新 Worker 发回 `READY_SIGNAL` 时，先执行 `resolve()` 再执行 `this.notifyReopenListeners()`（与 `RpcWsTransport` 顺序相反）。
   - 任何在 Worker 重建期间等待 `readyPromise` 的 `chat.send` 微任务排在 `onReopen` 触发的 `rpc.subscribe()` 之前，导致 `chat.send` 先于 `sub` 抵达新 Worker，直接报 `102 Not subscribed to session`。
2. **Browser `RuntimeWorker.reconnect()` 静默销毁旧 Worker（B2）**
   - `packages/browser/src/client/runtime-transport.ts:344-347`：`this.resetEndpoint(this.endpoint, false, ...)` 以 `notifyClosed = false` 终止旧 Worker，未通知 `closedListeners`。
   - `session-link-rpc` 保持 `open === true`，在新 Worker 启动（OPFS `registry.load()`）期间放行 `chat.send`，与 B1 叠加必现 `Not subscribed to session`。
3. **Browser `RuntimeWorker.send()` 未守卫 `endpointReady` 导致静默丢帧（B3）**
   - `packages/browser/src/client/runtime-transport.ts:391-396`：`send()` 无条件调 `this.acquire()` 并立刻 `postMessage`。
   - 若在 `transport.connect()` resolve 到 `RpcClient.withReady` 回调执行的微任务间隙旧 Worker 被 reset，`send()` 会拉起尚未完成 `BrowserRpcApp.create()` / 未挂 `port.onmessage` 的新 Worker 并立刻投递帧，导致 `sub` 或 `call` 帧静默丢失。
   - 同时 `packages/browser/src/worker/rpc-app.ts:293-299` 先发 `spherse-worker-ready` 再赋 `port.onmessage`，也应先挂监听再发 ready。
4. **Browser `RuntimeWorker.probe()` 不因正常 RPC 帧续期（B4）**
   - `packages/browser/src/client/runtime-transport.ts:301-323` 收到来自当前 Worker 的合法 RPC 帧时未调用 `clearProbe()`。手机浏览器切网触发 `online` 探活、或 Worker 繁忙/节流时，即使正常帧仍在到达也可能在 5s 后误杀健康 Worker，清空全部服务端订阅。
5. **Browser `RpcWorkerTransport` 缺少 `getCloseInfo()` / `RpcCloseInfo` 透传与诊断日志（B5）**
   - `packages/browser/src/client/runtime-transport.ts:432-464` 未实现 `getCloseInfo()` 且 `onClosed` 不透传 `RpcCloseInfo`；各重置分支缺乏结构化诊断日志，不利于定位移动端不可见控制台外的异常退出路径。
6. **`session-link-rpc` 对 `102 Not subscribed to session` 零自愈且存在退订-重订窗口竞态（A1、A2）**
   - `packages/app/src/features/chat/runtime/session-link-rpc.ts:68-74`：`sendCall` 捕获 `Not subscribed to session` 后仅展示错误消息，不重置 `open`、不重新订阅，导致会话永久停留在 `open === true` 的中毒态，后续每次发送与点击 Retry 持续失败。
   - `packages/app/src/features/chat/runtime/session-link-rpc.ts:36-49, 132-133`：`reconnect()` 发送 `rpc.unsubscribe(scopeOf())` 时未先置 `open = false`，且 `sendCall` 不等待在途 `subscribe()` 完成；同时 `subscribe().catch()` 在瞬时传输断开（`terminalReason === "closed"`）时也会向聊天记录注入永久错误气泡。
7. **Desktop / Web `RpcWsTransport` 忽略 `waiting-backoff`（C1）**
   - `packages/app/src/lib/rpc/ws-transport.ts:65-100`：`WsConnection` 从 `open` 瞬断进入 `waiting-backoff` 时 `RpcWsTransport` 忽略该状态，导致 `onClosed` 不触发、`failPending` 不执行、`session-link-rpc` 误维持 `open === true` 且不展示重连横幅。
8. **`RpcClient` pending 注册晚于 `transport.send` 且不感知未发送（C2）**
   - `packages/rpc/src/client/client.ts:89-104, 124-136, 148-164`：`pendingCalls` / `pendingSubs` 在 `withReady(() => transport.send(...))` 之后的 `.then()` 微任务才注册，且无法感知 `transport.send()` 返回 `false`（连接在微任务间隙断开），会导致 Promise 永久挂起。

---

## 2. 详细设计

### 2.1 RPC 传输契约、错误结构化与 `RpcClient` 原子化

改动文件：
- `packages/rpc/src/client/transport.ts`
- `packages/rpc/src/client/client.ts`
- `packages/rpc/src/methods/chat-group.ts`

1. **`RpcTransport.send` 扩展返回值**：
   - `send(frame: RpcClientFrame): boolean | void`（向后兼容既有返回 `void` 的实现/测试 mock；返回 `false` 表示底层连接已不可写、帧未发出）。
2. **`RpcClient`（`call` / `subscribe` / `resubscribeAll`）**：
   - 在 `withReady` 内部、调用 `this.transport.send(...)` **之前**同步写入 `pendingCalls` / `pendingSubs`；
   - 若 `this.transport.send(...)` 返回 `false` 或同步抛错，立即从 `pendingCalls` / `pendingSubs` 删除该 `id` 并 reject `new Error("rpc transport not ready")`（或原异常），杜绝微任务间隙断连导致 Promise 永久挂起。
3. **`chat-group.ts`**：
   - 引入 `RpcErrorCode`（统一替代字面量 `102`）；
   - `requireAttachment` 抛出：
     ```ts
     throw new RpcAppError(RpcErrorCode.AppInvalidState, "Not subscribed to session", {
       code: "not_subscribed",
     });
     ```
   - 保持 `code: 102` 与 `message` 向后兼容，新增结构化 `data: { code: "not_subscribed" }` 供客户端精确识别。

### 2.2 Browser `RuntimeWorker`、`RpcWorkerTransport` 与 `BrowserRpcApp` 加固

改动文件：
- `packages/browser/src/client/runtime-transport.ts`
- `packages/browser/src/worker/rpc-app.ts`

1. **`BrowserRpcApp.attachPort()`（修复端口就绪序）**：
   - 先赋值 `port.onmessage` 与 `port.onmessageerror`，再调用 `port.postMessage({ type: "spherse-worker-ready" })`。
2. **`READY_SIGNAL` 唤醒顺序与已就绪快速路径（修复 B1）**：
   - `acquire()` 在 `this.endpoint && this.endpointReady` 时返回 `ready: Promise.resolve()`（独立已决 Promise）；
   - `READY_SIGNAL` 到达时：先置 `settled = true`、`this.endpointReady = true`、`this.closeInfo = null`、`this.everOpenedOrClosed = true`；再若 `shouldReopen` 先调用 `this.notifyReopenListeners()`（此时监听器调 `transport.connect()` 见 `endpointReady === true` 立即返回 `Promise.resolve()`，将其 `sub` 微任务排入队首）；最后再调用 `resolve()`（唤醒旧等待 `readyPromise` 的外部 `call`）。确保 `sub` 严格先于任何排队 `call` 送达新 Worker。
3. **`reconnect()` 通知关闭（修复 B2）**：
   - 当 `reconnect()` 替换已有 `this.endpoint` 时，以 `notifyClosed = true` 调用 `this.resetEndpoint(this.endpoint, true, new Error("spherse runtime worker reconnecting"))`，确保 `session-link-rpc` 立即置 `open = false` 且旧在途调用立即失败。
4. **`send()` 守卫 `endpointReady` 并返回 `boolean`（修复 B3）**：
   - `RuntimeWorker.send(message): boolean`：若 `this.shutDown || this.suspended || !this.endpoint || !this.endpointReady` 返回 `false`（不隐式拉起未就绪 Worker、不向未挂 `onmessage` 的端口裸发帧，且对直接调用方不抛异常）；成功 `postMessage` 后返回 `true`。
   - `acquire().send` 同样守卫 `this.endpointReady`。
   - `RpcWorkerTransport.send(frame): boolean` 透传返回值。
5. **正常 RPC 帧清除探活定时器（修复 B4）**：
   - `RuntimeWorker` 在收到并成功解析当前 Worker 发来的合法 `RpcServerFrame` 时，若 `this.activeProbeId !== null` 调用 `this.clearProbe()`。
6. **`getCloseInfo()`、`RpcCloseInfo` 透传与诊断日志（修复 B5）**：
   - 维护 `private closeInfo: RpcCloseInfo | null = null`，`closedListeners` 接收 `(info?: RpcCloseInfo) => void`；
   - `suspend()` / `shutdown()` 入口同步置 `this.closeInfo = { reason: "closed" }`，`notifyClosedListeners()` 同步置并透传 `{ reason: "closed" }`，`READY_SIGNAL` 到达清零 `this.closeInfo = null`；
   - `RpcWorkerTransport` 实现 `getCloseInfo()` 与 `onClosed(handler: (info?: RpcCloseInfo) => void)`；
   - 在 `failBoot`（`worker.onerror` / `ERROR_SIGNAL` / `boot-timeout`）、`probe` 超时/`postMessage` 异常、`suspend`、`reconnect` 重置旧 Worker 时记录轻量 `console.warn("[spherse-runtime-worker] resetting worker", { reason })`。

### 2.3 `session-link-rpc` 竞态消除与 `not_subscribed` 自动自愈（方案 2A）

改动文件：
- `packages/app/src/features/chat/runtime/session-link-rpc.ts`

1. **值导入与结构化错误识别**：
   - 使用值导入 `RpcCallError` 与 `RpcErrorCode`；
   - `isNotSubscribedError(err)`：校验 `err instanceof RpcCallError && err.code === RpcErrorCode.AppInvalidState`，且 `(err.data as { code?: unknown })?.code === "not_subscribed" || err.message === "Not subscribed to session"`。
2. **在途订阅等待 `waitForInFlightSubscribe()` 与 `dispose()` 清理（修复 A2）**：
   - `subscribe(): Promise<boolean>` 捕获所有错误不向外 reject，返回该代订阅是否成功；保存当前 `pending` 到 `inFlightSubscribe`，并在 `.finally()` 仅当 `inFlightSubscribe === pending` 时清零；
   - `waitForInFlightSubscribe()` 使用 `while (!disposed && inFlightSubscribe) { await inFlightSubscribe; } return !disposed && open;`，避免被新一代 `subGen` 抢占后提前唤醒；
   - `reconnect()`（`terminalReason === null` 分支）先执行 `if (open) { open = false; handlers.onClose(); }`，再 `rpc.unsubscribe(scopeOf())` + `void subscribe()`；
   - `dispose()` 递增 `subGen += 1` 并清 `inFlightSubscribe = null`。
3. **瞬时传输断连不向聊天流注入永久错误**：
   - `subscribe().catch()` 在 `terminalReason === "closed"` 时抑制 `emitError(...)`（此时 `ConnectionBanner` 已展示重连提示，且 `onReopen` 将自动恢复；服务端显式拒绝订阅时 `terminalReason === null`，照常 `emitError`）。
4. **`sendCall` 串行门控与 `not_subscribed` 单次静默自愈（修复 A1）**：
   - 若调用时存在 `inFlightSubscribe`，先 `const ready = await waitForInFlightSubscribe()`；若 `!ready` 直接中止（失败原因已由 `subscribe()` 处理，避免发出注定失败的 `call` 或双发错误）；
   - 执行 `rpc.call(method, params)`；若捕获 `isNotSubscribedError(err)`：
     - 打印 `console.warn("[chat-session-link] call hit not_subscribed; resubscribing and retrying once", { method, scope: scopeOf() })`；
     - 若 `disposed` 直接返回；
     - 若 `terminalReason === "failed" || terminalReason === "fatal"`，不再尝试重订阅，直接 `emitError(...)` 返回；
     - 若 `!inFlightSubscribe`，先 `if (open) { open = false; handlers.onClose(); }` 再启动 `void subscribe()`；
     - `const ready = await waitForInFlightSubscribe()`；若 `!ready` 直接返回（重订阅失败路径已由 `subscribe()` 处理）；
     - 静默**重试 1 次** `rpc.call(method, params)`（保留原 `clientId` 等参数）；
     - 若单次重试仍失败：绝不再重试；若仍为 `isNotSubscribedError(retryErr)`，先确保 `if (open) { open = false; handlers.onClose(); } emitState("closed");` **再** `emitError(...)`（保证 `session-recovery` 先回到 `idle`，避免合成错误帧误触发 `startHttpSync`）。

### 2.4 Desktop / Web `RpcWsTransport` 统一 `waiting-backoff` 语义（方案 3A）

改动文件：
- `packages/app/src/lib/rpc/ws-transport.ts`

1. 将 `notifiedClosed: boolean` 替换为 `lastNotifiedCloseReason: RpcCloseReason | null = null`，并新增 `wasOpen = false` 追踪当前是否从 `open` 态断开。
2. `state === "open"` 时：置 `wasOpen = true`、`lastNotifiedCloseReason = null`、`closeInfo = null`；先调用 `reopenHandlers`（若 `shouldReopen`），再 resolve `openWaiters`。
3. `state === "waiting-backoff"` 时：
   - 置 `this.connecting = false`、`this.reconnecting = false`；
   - **不拒绝 `openWaiters`**（保证冷启动重试与退避期 `connect()` 持续等待直至重连成功或进入终态）；
   - 仅当 `wasOpen` 为 `true`（即已建立连接意外瞬断）：置 `wasOpen = false`、`closeInfo = { reason: "closed" }`、`everOpenedOrClosed = true`；若 `lastNotifiedCloseReason !== "closed"` 则置 `lastNotifiedCloseReason = "closed"` 并通知 `closedHandlers({ reason: "closed" })`。
4. `state === "closed" | "failed" | "fatal"` 时：
   - 置 `wasOpen = false`、`connecting = false`、`reconnecting = false`、`closeInfo = info`、`everOpenedOrClosed = true`；
   - 始终拒绝 `openWaiters`；
   - 只要 `lastNotifiedCloseReason !== state` 即更新 `lastNotifiedCloseReason = state` 并通知 `closedHandlers(info)`——确保 `"closed" -> "failed"` 与 `"closed" -> "fatal"` **必定升级上报**，`ConnectionBanner` 的手动重连按钮与 `fatal` 清理逻辑完全正常。
5. `connect()` 在 `state === "waiting-backoff"` 时挂载 `waitForOpen()` 等待下次 `open`（不重置 `lastNotifiedCloseReason`）；`reconnect()` 或从 `"closed"` 重新 `connect()` 时重置 `lastNotifiedCloseReason = null`。

---

## 3. 边界条件矩阵

| 场景 | 预期行为 |
|---|---|
| Browser Worker 重建期间有排队 `chat.send` | `READY_SIGNAL` 先置 `endpointReady = true` 并调 `notifyReopenListeners()`（同步排入 `sub` 微任务），再 `resolve()` 唤醒外部 `call`；`sub` 严格先于 `chat.send` 抵达新 Worker |
| Browser 调用 `reconnect()` 替换活 Worker | 以 `notifyClosed = true` 通知 `onClosed`，`session-link-rpc` 立即置 `open = false` 阻止重建期发消息，且 `subscribe().catch()` 不注入 `"rpc transport closed"` 永久错误；新 Worker 就绪后 `onReopen` 自动重订阅 |
| `transport.connect()` resolve 后微任务间隙 Worker 重置 | `RuntimeWorker.send()` 返回 `false`，`RpcClient` 清理 `pending` 并立刻 reject `"rpc transport not ready"`，绝不静默丢帧或永久挂起 |
| Browser 正常流式回复期间收到 `online` / `visibilitychange` 触发 `probe()` | 收到任意合法 RPC 帧即清除 `probeTimer`，绝不误杀忙碌但存活的 Worker |
| 任意原因导致 `chat.*` 收到 `102 Not subscribed to session`（新/旧服务端） | `session-link-rpc` 复用或触发重订阅，成功后携带原 `clientId` 静默重试 1 次；用户无感完成发送 |
| 重订阅后重试仍返回 `102 Not subscribed to session` | 绝不死循环；先置 `open = false`、`handlers.onClose()`、`emitState("closed")`（让 `session-recovery` 回 `idle`）再 `emitError` |
| `link.reconnect()`（非 terminal 态）调用 `unsubscribe` + `subscribe` 期间用户发消息 | `open` 在 `unsubscribe` 前即置 `false`，且 `sendCall` 等待最新 `inFlightSubscribe` 完成 |
| Desktop / Web WS 首次冷启动遇 `waiting-backoff` | 不提前发 `onClosed`，不拒绝 `connect()`，继续自动重试直至成功或 `failed`/`fatal` |
| Desktop / Web WS 从 `open` 瞬断进 `waiting-backoff`，随后重连成功或升级 `failed`/`fatal` | 进 `waiting-backoff` 时发 `onClosed({ reason: "closed" })` 失败在途调用并切重连提示；重连成功发 `onReopen`；若重试耗尽或遇 fatal close code，升级上报 `{ reason: "failed" }` / `{ reason: "fatal", closeCode }` |

---

## 4. 测试与验证计划

1. **`packages/rpc`**：
   - `chat-group.test.ts`：更新 `NOT_SUBSCRIBED` 断言包含 `data: { code: "not_subscribed" }`；
   - `client.test.ts`：覆盖 `call()` / `subscribe()` / `resubscribeAll()` 在同步响应、`transport.send()` 返回 `false` 或抛错时的 `pending` 原子性与无泄漏。
2. **`packages/browser`**：
   - `runtime-transport.browser.test.ts`：覆盖 `READY_SIGNAL` 先 `onReopen` 后唤醒排队 `connect()`、`reconnect()` 触发 `onClosed`、`send()` 在 `!endpointReady` 返回 `false` 且不向未就绪 Worker 发帧、`probe()` 收到普通 RPC 帧即清定时器、`getCloseInfo()` 与 `onClosed(info)`；
   - `worker-rpc-lifecycle.browser.test.ts`：覆盖 Worker 端口就绪序及重建后 `chat.send` 连续多轮不报 `Not subscribed to session`。
3. **`packages/app`**：
   - `session-link-rpc.test.ts`：更新既有两例显式 ack 初始 `sub` snapshot（并将错误转发例改为非 `not_subscribed` 业务错误），新增 `data.code === "not_subscribed"` 与旧文案兼容自动重订阅+单次重试、并发共用 `inFlightSubscribe`、重试仍失败不死循环且先 close 后 emitError、`reconnect()` 窗口 `open === false` 门控、瞬时断连 `subscribe().catch()` 不注入 `"rpc transport closed"`；
   - `ws-transport.test.ts`：更新 `open -> waiting-backoff` 触发 `onClosed({ reason: "closed" })` 断言，新增 `open -> waiting-backoff -> failed`、`open -> waiting-backoff -> fatal` 升级测试与冷启动 `waiting-backoff` 不提前拒绝测试。
4. **全量验证链**：
   - `npm run verify`
   - `npm run test:e2e --workspace=packages/browser`

---

## 5. Design Review 处理记录

独立 subagent 对初稿审查发现 3 critical / 3 important / 4 medium / 2 minor，全部采纳并修订入本版：

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| C1 | critical | `RpcWsTransport` 在 `waiting-backoff` 置 `notifiedClosed=true` 会吞掉后续 `failed`/`fatal` 升级，且拒绝 `openWaiters` 会破坏冷启动重试与既有契约 | 采纳：改用 `lastNotifiedCloseReason` + `wasOpen`，`waiting-backoff` 不拒 `openWaiters` 且仅 `open -> waiting-backoff` 发 `{ reason: "closed" }`，终态按 `lastNotifiedCloseReason !== state` 必升级（§2.4） |
| C2 | critical | `RuntimeWorker.send()` 在 `!endpointReady` 静默返回会令 `RpcClient` 在微任务间隙挂死 Promise | 采纳：`RpcTransport.send` 返回 `boolean \| void`，`RuntimeWorker.send` / `RpcWsTransport.send` 返回发送结果，`RpcClient` 见 `false` 立即清理 pending 并 reject（§2.1、§2.2） |
| C3 | critical | `session-link-rpc` `sendCall` 等待 `inFlightSubscribe` 未处理失败/被新一代抢占，且破坏既有未 ack snapshot 的 2 条单测 | 采纳：增加循环 `waitForInFlightSubscribe()` 并在 `!ready` 时提前返回；同步更新 `session-link-rpc.test.ts` 并补充完整自愈用例（§2.3、§4） |
| I4 | important | `subscribe().catch()` 在瞬时断连（`terminalReason === "closed"`）时会向聊天记录注入永久错误气泡 `"rpc transport closed"` | 采纳：`terminalReason === "closed"` 时抑制 `emitError`，保留服务端显式拒绝时的错误提示（§2.3） |
| I5 | important | B5 中关于 `{ reason: "closed" }` 阻止晚挂载 `subscribe()` 的表述不准确，且 `suspend()`/`shutdown()` 需同步更新 `closeInfo` 并透传 `RpcCloseInfo` | 采纳：修正表述，`suspend`/`shutdown`/`notifyClosedListeners` 同步维护 `closeInfo` 并透传 `RpcCloseInfo`（§2.2） |
| I6 | important | 自愈重试失败时若先 `emitError` 后 `handlers.onClose()` 会被 `session-recovery` 拦截并误触 `startHttpSync` | 采纳：重试失败分支严格先 `open = false; handlers.onClose(); emitState("closed")` 再 `emitError`（§2.3） |
| M7 | medium | `RpcClient.resubscribeAll()` 遗漏 pre-send pending 注册与 `false`/抛错清理 | 采纳：一并纳入 §2.1 |
| M8 | medium | `chat-group.ts` 缺 `RpcErrorCode` 导入且 `chat-group.test.ts` 使用严格 `toEqual` | 采纳：补导入并更新 `chat-group.test.ts`（§2.1、§4） |
| M9 | medium | `session-link-rpc.ts` `dispose()` 需递增 `subGen` 并清 `inFlightSubscribe`，`subscribe()` 不应产生未捕获 rejection | 采纳：纳入 §2.3 |
| M10 | medium | `BrowserRpcApp.attachPort()` 先发 `spherse-worker-ready` 后挂 `port.onmessage` | 采纳：调整为先挂 `onmessage`/`onmessageerror` 再发 ready（§2.2） |
| m11 | minor | `RuntimeWorker.acquire().send` 也应守卫 `endpointReady` | 采纳：同步守卫（§2.2） |
| m12 | minor | `session-link-rpc.ts` 需对 `RpcCallError` 与 `RpcErrorCode` 使用值导入 | 采纳：纳入 §2.3 |

---

## 6. Code Review 处理记录

独立 Code Reviewer subagent 对主 commit `ac46daf6` 及周边运行时上下文审查发现 3 important / 2 medium / 1 minor + 2 项未验证疑点，逐项处理如下：

| # | 级别 | 问题 | 处理 |
|---|---|---|---|
| R1 | important | `sendCall` 在 `subscribe()` 因瞬时断连（`terminalReason === "closed"`）静默失败后直接 `return`，或 `terminalReason === "closed"` 时仍尝试自愈重订，会导致乐观 `UserEntry` / `streaming: true` 悬空且无 Retry 入口 | 已修：`subscribe()` 返回 `SubscribeOutcome`（`"open" \| "suppressed-close" \| "errored" \| "stale"`）；`sendCall` 在 `terminalReason !== null` 时直接 `emitError` 不重订，并在等待 `inFlightSubscribe` 返回 `"suppressed-close"` 时为该次出站调用补发 `emitError`；补齐单测 |
| R2 | important | `subscribe()` 入口发出 `emitState("connecting")`，在 `terminalReason === "closed"` 早退时未回滚 `"closed"`，导致 `useChatSession` 的 `loading` 滞留 | 已修：`terminalReason === "closed"` 早退分支补 `emitState("closed")`；补齐状态断言 |
| R3 | important | §4 承诺的 `worker-rpc-lifecycle.browser.test.ts` 真实 `BrowserRpcApp` 重建后多轮 `chat.send` 集成回归测试遗漏 | 已修：在 `worker-rpc-lifecycle.browser.test.ts` 补齐 `app1 → dispose → app2` 重建前返回结构化 `not_subscribed`、重订阅后连续多轮 `chat.send` 成功的集成测试 |
| R4 | medium | 传输已处于 `closed` 重连期时，晚挂载 `session-link-rpc.connect()` 会与 `onReopen` 产生乱序双 `sub`，导致服务端关闭新订阅并回退为旧代 `sub` | 已修：`connect()` 见 `existingClose?.reason === "closed"` 时置 `terminalReason = "closed"` 并 `emitState("connecting")` 等待 `rpc.connect()` / `onReopen`（若自定义 transport 未触发 `onReopen` 则在 `.then()` 兜底 `subscribe()`）；补齐单测 |
| R5 | medium | `RpcWsTransport.reconnect()` 替换活跃连接时不通知 `closedHandlers`，与 `RuntimeWorker.reconnect()` 双端语义分叉 | 已修：`RpcWsTransport.reconnect()` 当 `this.wasOpen === true` 时同步置 `wasOpen = false`、`closeInfo = { reason: "closed" }`、`lastNotifiedCloseReason = "closed"` 并通知 `closedHandlers`（同时保留后续 `failed`/`fatal` 升级能力）；补齐单测 |
| R6 | minor | `session-link-rpc.test.ts` 与 `runtime-transport.browser.test.ts` 存在若干关键分支覆盖缺口 | 已修：补齐 `closed`/`failed`/`fatal` 拦截、跨代 `subGen` 等待、`acquire().send()` 未就绪、`suspend()` 无 endpoint 时的 `closeInfo` 断言 |
| U1 | 未验证疑点 | 只读审查未运行验证命令 | 已验证：补修后完整运行 `npm run verify` 与 `packages/browser` Playwright E2E 全绿 |
| U2 | 未验证疑点 | `RuntimeWorker` 运行期 `worker.onerror` 仅 `resetEndpoint(endpoint, true)` 未自动 `acquire()` | 暂不修改：刻意保留按需重建以避免异常 Worker 陷入无限制崩溃重启循环（且 `runtime-transport.browser.test.ts` 既有契约显式要求 `onerror` 后重置并由后续 `connect()` / `probe()` 拉起） |
