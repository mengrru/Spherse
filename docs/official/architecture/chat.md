# Chat 数据流

> 覆盖：消息从发送到渲染的全链路——renderer runtime → `ChatSessionHub` → core `SessionRunner` → delta 管线 → 持久化，以及错误、重试、重连、历史对账与滚动。
> wire 契约见 `@spherse/contracts`（`websocket.ts`）；core 事件日志见 [core.md](core.md)；前端路由与缓存见 [frontend.md](frontend.md)；UI SDK 发送入口见 [ui-sdk.md](ui-sdk.md)。

## 全链路总览

```
Composer.send
  → session-store.sendMessage        乐观插入 user entry（clientId；断线标 sendFailed）
  → session-link                     RPC chat.send { projectId, agentId, sessionId, content, clientId, attachments }
  → ChatSessionHub.startRun          channel 置 running，log 订阅路径广播 run_status
  → SessionRunner.sendMessage        guard → 落盘 user/message + turn/start → agent.prompt
  → pi agent loop                    emit 生命周期事件流
  → delta 管线                       log → 附件 sanitizer → persist → sink
  → hub publish                      广播至 channel 订阅者
  → renderer rAF 批量归约            event-queue → flush → entry-reducer
  → assembleGroups → MessageGroup    稳定 key 渲染单元（无孤儿 log）
```

两个横切不变量：

- **persist-before-callback**：delta 管线先将事件持久化至 `SessionEventLog` 再放行广播，连接故障不打断 agent 或丢消息（[ADR-0004](../../dev/decisions/0004-persist-before-callback.md)）
- **连接关闭/退订只解除 attachment**：core run 继续执行并持久化，重连后由 hub 补发快照

## Wire 协议（`contracts/websocket.ts`）

- **传输**：全走 `/ws/rpc`（envelope 见 `contracts/rpc.ts`），server → client 为 `chat:{p}:{a}:{s}` scope 的 event payload；心跳由 RPC 层 `ping`/`pong` 承载
  - client → server 出站类型定义在 `features/chat/runtime/session-link.ts`，经 `session-link-rpc` 映射为 `chat.*` 方法
- **client → server**（均带 `projectId`/`agentId`/`sessionId`）：`chat.send`（`content`、`clientId?`、`attachments?`）、`chat.abort`、`chat.retry`、`chat.withdraw`、`chat.resolveControlRequest`
- **server → client**：
  - pi 生命周期族：`agent_start`/`agent_end`（`seq?`）、`turn_start`/`turn_end`、`message_start`/`message_update`/`message_end`（`messageId?` + `seq?`）、`tool_execution_start`/`update`/`end`
  - session 级：`run_status`（log 派生）、`control_request`/`control_resolved`（`seq?`，abort 带 `aborted: true`）、`turn_withdrawn`、`turn_retried`、`user_message`（echo/ack）、`error`（`message` + `code`）
  - 重放族：`session_ready`（`lastSeq` + `replay`，attach 首帧）、`replay_events`（原始事件分批 ≤200）、`replay_done`
- **身份与游标**（[ADR-0011](../../dev/decisions/0011-chat-wire-cursor-replay.md)）：持久事件按 `seq` 幂等，流式消息按 run 级 `messageId`（每 run 从 `m1` 起）stitch，`message_end.seq` 经落盘实例配对
  - `sub` 带 `since ≥ 0` 触发游标重放；客户端 `cursor = max(cursor, seq)` 单调不回退，live 推进集为 `user_message`/`message_end`/`agent_end`/`turn_retried`/`turn_withdrawn`
- **`ErrorEventCode`**（`classify-run-error.ts`，共 5 码）：`MODEL_NOT_CONFIGURED`、`AUTH_ERROR`、`INSUFFICIENT_CREDITS`、`PERMANENT`、`TRANSIENT`
  - 规则：401/403 或缺失 API key/未配置 provider → `AUTH_ERROR`；402 → `INSUFFICIENT_CREDITS`；429/5xx/网络错 → `TRANSIENT`；其余 4xx/`ConflictError`/`ValidationError` → `PERMANENT`；未知兜底 `TRANSIENT`
- **订阅失败与校验**：attach 同步抛错回 not-found；ready 失败向该 scope 发 `error`（不关共享连接）；renderer 经 `parseChatServerEvent`/`parseChatReplayEvent` 校验，未知事件降级忽略

## Server：hub / channel / projector

`@spherse/rpc/chat` 仅导出 `ChatSessionHub`（server 与 browser 组合根各持一实例）；channel / replay / projector 为包内实现：

- **`ChatSessionHub`**：以规范句柄 `handle.sessions` 对象身份索引 `Map<SessionsService, Map<sessionId, ChatChannel>>`（[ADR-0018](../../dev/decisions/0018-rpc-method-group-components.md)）
  - `ctx.sessions` 每次返回新 Proxy，不可作 key；`sessions.sendMessage` 经 `attachProjectRpc` 注入的 `startDetachedRun` 复用同一 `handle.sessions`
  - 关闭顺序固定先 `closeRuntime`（写入 `closedRuntimes` 防迟到 attach）再 dispose fiber（[ADR-0012](../../dev/decisions/0012-chat-hub-lifecycle-ownership.md)）
- **`ChatChannel`**：`opening → open → closed` 状态机；`ensureReady()` 单飞延迟 restore；lease 计数覆盖 attach 与 detached run；`startRun` 并发抛 `ConflictError`；终态后命令 reject `ChannelClosedError`
- **快照与空闲收口**：`RunSnapshot`（`chat-run-snapshot.ts`）仅保留每消息/每 toolCall 最新增量并在 `message_end` 后移除；`cleanupIfIdle` 在无 lease、无自有 run 且无 log 派生 open turn 时 `releaseSession` 并关闭
- **`run_status` 由 event log 派生**（`ChatWireProjector.isRunActive`）：所有 run（含 trigger 与静默发送）的 turn 边界均经 log 订阅统一发布，attach 时反向扫描初始化 open turn
  - wire 顺序：`user_message` echo → `run_status(true)` → 流式 → `run_status(false)` → `agent_end`
- **`ChatWireProjector`**：消费 `SessionEventLog.subscribe` 翻译 `user/message`/`turn/retried`/turn 边界，对非 channel 发起的 run 翻译 `assistant/message`/`tool/result` 为 `message_end`（自有 run 仅配对 `seq` 防双发）
- **attach 原子握手**（同 tick 无 await）：`session_ready` → `since` 游标分批 `replay_events`（≤200）→ `replay_done` → 当前 `RunSnapshot` → `run_status` → 加入订阅
- **RPC 静默发送**（`sessions.sendMessage`）：经 `startDetachedRun` 增 lease 不注册订阅者，返回 `{ ok: true }`，与 `chat.send` 共享 run 序列化

## Core：一次 sendMessage（`services/session/turn-runner.ts`）

1. guard 链：`ensureNotBusy`（同步取所有权，并发抛 `ValidationError`）→ pendingReload → `ensureModel` → `agent/turn/before` → 组装附件 → `ensureNotClosing`（preflight 任一失败均释放所有权）
2. **先持久化**：`appendBatchAndFlush([user/message, turn/start])` 成功后才 `agent.prompt`
3. delta 管线（log → sanitizer → persist → sink）流向 hub；control 事件经 `controlBus.swapEventSink` 旁路，落盘后 emit
4. 落盘映射：`message_end` → `assistant/message` / `tool/result`；`agent_end` → `turn/end`（reason 取末条 assistant `stopReason`）
5. `retryLastTurn`：要求末条为失败 assistant；执行 `prepareRetryAttachmentHydration` 回填图片附件，追加 `turn/retried`（`abandonedSeqs`）+ `turn/start` 后 `agent.continue()`
6. `withdrawLastTurn`：定位末条 `user/message`（被 abandoned/compaction 覆盖则拒绝），追加 `turn/withdrawn`

## Renderer：Entry → MessageGroup → 组件

- **`ChatEntry`**（`features/chat/model/entry.ts`）：按 `seq`（持久事件）/ `streamId`（run 级 `messageId`）/ `clientId`（乐观 user）寻址，分 user / assistant / tool-result / error 四类
  - 归约三模块：`entry-state.ts`（状态与身份操作）、`entry-reducer.ts`（live 事件与流式窗口）、`persisted-entries.ts`（按 `seq` 幂等重放、撤回/重试裁剪、control pending 投影与 `dropTransientProjections`）
  - `history-entries.ts`：`latest` 按 `seq` upsert 并弃未落盘窗口，`loadMore` 保留尾部；乐观 user 结算由 `findOptimisticUserIndex` 收敛（live 按 `clientId`，重放/首页按 unique text）
- **`MessageGroup`**（`message-group.ts`）：`assembleGroups(entries)` 产出 `turn` / `trigger-turn` 组与气泡，tool call/result 按 `toolCallId` 合并（无宿主降级独立气泡），渲染 key 取 entry/group 身份
  - `tool-card.ts` 卡片优先级：pending control > result > partial > resolved control；`run-changes.ts` 聚合文件改动；`group-derivations.ts` 派生 superseded 卡片、撤回/重试目标与 thinking
- **runtime 模块**（`features/chat/runtime/`，transport 不进 Zustand）：
  - `session-state`、`session-link`/`session-link-rpc`、`session-recovery`、`event-queue`（rAF + 200ms）、`session-lifecycle`、`history-loader`、`outbound-actions`、`decode`、`session-store`、`selectors`
- **`useChatGroups` / `useChatSession`**：历史未变 turn 经 `WeakMap` 复用 `MessageGroup` 引用配合 `React.memo`；切换页面不中断后台流式；连接态涵盖 `idle`/`connecting`/`open`/`closed`/`failed`/`fatal`
- **流式渐出渲染**：`AssistantBubble` 在 `streaming` 及结束后 `500ms` `settling` 窗口内使用 `StreamingMarkdown`（块级 `React.memo` + `rehypeStreamFade` 350ms 渐出、遵循 `prefers-reduced-motion`），收尾后切回 `MarkdownContent`
- **窄容器适配**：`[data-chat-root]` 建 `@container/chat`（560px）解耦容器宽、悬停与视口；窄容器 Composer 切单行悬浮胶囊，操作栏常驻下方（流式期 `h-6` 占位防跳变）

## 错误、重试与撤回

| | Source 1 | Source 2 |
|---|---|---|
| 来源 | `sendMessage` 在 `agent.prompt` 前抛错 | pi `handleRunFailure` 合成 `message_end`（stopReason error） |
| 用户消息落盘 | 否（`appendBatchAndFlush` 前抛出） | 是 |
| Entry 表现 | 追加独立 `ErrorEntry`（resend 路径） | 当前 assistant entry 置 `error`（retry-last 路径） |
| `EntryError.code` 来源 | error 事件携带的服务端 code | renderer 按文本正则分类（`classify-error.ts`） |
| 重试路径 | resend（重发 user 消息） | retry-last（RPC `chat.retry` → `retryLastTurn`） |

- **重试与无自动重试**：纯函数 `planRetry` 返回 `none`/`retry-last`/`resend`；错误一律落气泡由用户手动重试（[ADR-0008](../../dev/decisions/0008-no-frontend-auto-retry.md)）
- **撤回**：非 streaming 时最新未失败 user entry 可撤回；成功经 log 订阅广播 `turn_withdrawn` 截断，失败打 `retrySuppressed`

## 重连、游标重放与滚动

- **心跳与恢复探测**：共享 RPC 每 30s ping、60s 无 pong 断连（suspend 跳变重置窗口）
  - web 壳挂 `lib/web-resume-probe.ts`（hidden ≥30s / bfcache / `online` 10s 去抖调 `RpcClient.probe()`：open 态 5s 无帧重连，`failed` 触发 `reconnect()`）
  - browser 壳挂 `client/lifecycle-coordinator.ts`（复用 `@spherse/app/resume-probe-scheduler` 1.5s 去抖，重获单实例锁并 5s ping/pong 或入站 RPC 帧探活 DedicatedWorker，超时重建先发 `onClosed` 再于就绪前触发 `onReopen`）
- **退避与终态**：`ws-connection.ts` 退避 `[1,2,5,10,30]s`（`maxRetries: 10` 转 `failed`），命中 `1008`/`4001`/`4401`/`4403` 转 `fatal` 永不重试
  - `failed`/`fatal` 经 `RpcCloseInfo` 驱动 `ConnectionBanner` 手动重连；断连退避与主动 `reconnect()` 先发 `onClosed`，重连后重订 chat scope，`102 not_subscribed` 兜底重订并单次重试
- **v2 游标重放**（`history.status` ready 且 `cursor ≥ 0` 带 `since`）：首帧 `session_ready` → 分批 `replay_events` 按 `seq` 幂等归约 → `replay_done` 清无 `seq` 投影后放行缓冲帧与快照
  - 重叠去重（[ADR-0011](../../dev/decisions/0011-chat-wire-cursor-replay.md)）：`agent_start` 清上一 run 绑定；wire `message_end.seq` 已在本地则以持久事件为准，已绑定 seq 的 `message_start`/`update` 跳过
- **冷对账**（首次加载未 ready 或首帧非 `session_ready`）：`history.status: syncing` → 拉首页并缓冲入站事件 → `applyHistoryPage("latest")` 按 `seq` upsert，失败 `[1,2,5]s` 重试
- **分页**（RPC `sessions.messagesPage`，`limit` 缺省 20、范围 1–200）：完全基于 JSONL 事件投影，`id`/`oldestId` 即单调 `entry.seq`，支持 `source: "triggered"` + `triggerName`
  - 页首遇孤儿 toolResult 自动向后扩页保单页自洽；`loadMore` 按 generation 丢弃迟到响应
- **滚动（`column-reverse`）**：`[data-chat-messages]` 用 `flex-col-reverse`（`scrollTop = 0` 即底部，流式贴底零 JS 节流）；「回到底部」阈值 `scrollTop >= -100px`；切会话在 `useLayoutEffect` 恢复 `< 0` 位置
  - 非贴底锚定补偿：容器设 `[overflow-anchor:none]` 禁原生锚定，`useChatScroll` 在 `useLayoutEffect` 按 `scrollHeight` 增量补偿 `scrollTop -= Δ`（贴底、`smooth` 动画期、load-more 与首挂载跳过）
- **类型归属**：会话模型类型放 `features/chat/model/`，卡片/附件类型放 `features/chat/types.ts`；`lib/web-resume-probe.ts` 为 `lib/` 反向订阅 chat store 的已知 bridge 例外
