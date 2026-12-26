# Chat 事实流统一、Core Compaction 收口与多入口 HTML 宿主/UI SDK 收敛

> 日期：2026-12-24
> 基线：`origin/dev`（`81629e7f`，已完成协议双轨清理 #269/#271 与 Browser 架构收敛 #270/#272）
> 范围：按 4 个独立顺序 PR 落地——**PR-A** 收口 Core Compaction 与 Overflow-Recovery；**PR-B** 统一 Chat 实时/重放为原始 `SessionEvent` 事实流；**PR-C1** 收敛 5 类 HTML 宿主、浮窗与退役 `useProjectDataStore`；**PR-C2** 收口 UI SDK 监听、纠偏 `getRuntime()` 与限流策略并同步 `SKILL.md`。

---

## 1. 背景与目标

在完成协议双轨清零（PR #269/#271）与 Browser 架构收敛（PR #270/#272）后，仓库剩余最集中的结构性包袱位于「Chat 执行与同步链路」及「多入口 HTML 宿主 / UI SDK」两条横切面：

1. **Core Compaction 与 Overflow-Recovery 三层分裂（PR-A）**
   - `turn-runner.ts`（490 LOC）与 `overflow-recovery.ts`（397 LOC）之间通过 17 字段 `OverflowRecoveryDeps` + 8 字段 `SilentOverflowDeps` 双向回调反转；
   - `FALLBACK_CONTEXT_WINDOW` 写死 3 处、`PRE_TURN_COMPACT_RATIO` 写死 2 处、`DEFAULT_HARD_LIMIT_RATIO` 写死 2 处、`assistant + toolResult` 原子分组在 `compaction.ts` 与 `transform.ts` 各写一遍；
   - 单次 overflow 恢复执行 **4 次**全量 `deriveMessageEntries`（理论下限 2 次），pre-turn 3 次（下限 2 次），silent overflow + `finishTurn` 4 次（下限 2 次）；
   - `CompactContextInput.liveMessages` 全链路传参却无人消费，`turn-events.ts:createAgentDispatch` 为零引用死代码。
2. **Chat 实时流与重放「双词汇」（PR-B）**
   - Wire 上并存 22 种 `chatServerEvent` + 10 种 `chatReplayEvent` + 已死 `chatClientMessage`；`ChatWireProjector`（123 LOC）靠 `WeakMap<object, number>` 缝合 pi 对象引用与 `seq`；
   - 前端被迫维护 3 套并行构建管线（`entry-reducer.ts` 658 + `persisted-entries.ts` 275 + `history-entries.ts` 160）与 211 LOC `agent-event-parse.ts`；
   - 存在 3 处真实活 Bug：实时 `turn_withdrawn` 丢了撤回事件自身 `seq` 致游标停滞（属性测试被迫跳过断言）；`parseAgentEvent` 剥离 `control_request`/`control_resolved` 的 `seq` 和 `aborted`；外部触发（trigger）run 不广播 `control/*`。
3. **5 类 HTML 宿主横向复制粘贴、浮窗分裂与 `useProjectDataStore` 丢消息（PR-C1）**
   - `WelcomePageQueryBridge` / `CustomSidePanelQueryBridge` / `FloatingPanelsQueryBridge` 3 份一字不差地各自订阅 `.spherse/project.yaml`；3 处各自复制 300ms 防抖 `reloadKey++`；4 套不同的 404 探活（`WelcomePage` 走 HTTP GET `fetch` 产生 404 噪声，`ContentView` 未等 `content.read` 完成就先挂载 iframe 闪 404）；
   - `SandboxedHtmlFrame.tsx:115-121` 写着 `void reloadKey; return resources.getPreviewUrl(filePath)`，未透传 `version` 参数；
   - `HtmlCard.tsx` 与 `SandboxedHtmlFrame.tsx` 重复维护 browser sandbox + opaque fallback 渲染机；
   - `FloatingFrame`（缺 z-order 与 iframe 拖拽护盾）、`FloatingPanelItem`（自造全套）与 `DraggableWindow`（老旧 `mousedown` 实现，仅 `LogPanel` 使用）3 套浮窗互不兼容；
   - `useProjectDataStore` 只存 `initialMessageBySessionId`，既制造 `ChatPage` 消费引发的 detach/re-attach 抖动（`session-lifecycle.ts:62-65` 补丁），又因 `FloatingChatContainer` 未读取导致 `spherse.createSession({ message, float: true })` 静默丢首条消息。
4. **UI SDK 监听重复与协议漂移（PR-C2）**
   - 宿主端 3 个独立 `window.addEventListener("message")`（action / event-bridge / preview-fetch）重复做 `iframe-registry` + `isAllowedSdkOrigin` 鉴权；`useEventBridge` 仍挂着无用 `rpc` 依赖导致重建时静默清空全部订阅；
   - `spherse.getRuntime()` 在非 `HtmlCard` 容器中永久挂起不 resolve；
   - `rate-limit.ts` 白名单放行写接口 `data.mutate` 却把只读 `api.call` 限在 30/min，且 `downloadFile`/`ui.confirm` 在通用桶与专用桶双重扣费；
   - `packages/sdk/src/runtime/events.ts:127-143` 用 `lastIndexOf("preview")` 解析相对路径，项目内若存在 `preview/` 子目录即解析错位；`openSession`/`floatSession` 仅失败回包、成功不回包。

### 明确不做的事（边界红线）

- **零落盘格式改动**：`SessionEventLog` JSONL 格式与 10 种 `SessionEvent` 载荷 100% 保持不变。
- **不破坏 UI SDK 既有公开读取契约**：
  - `sessions.messages` 与 `sessions.messagesPage` 的 RPC 响应形状保持不变（UI SDK 公开 API）；
  - 不在 `ui-sdk/handlers/api.ts` 叠加硬编码 `.spherse` 黑名单，保持 `serverAccessPolicy` 为单一权威裁决（继续按契约放行 `.spherse/theme.css`/附件/图片/skills 读，保留 `content.listDir("")` 返回 `.spherse` 行为）。
- **不改变 `@spherse/core` 公共插件边界**：`compactionPlugin` 继续作为可选 Cordis 插件订阅 `agent/turn/after` 与 `agent/context/compact`，根入口仍导出 `CompactionMode` / `CompactionRequest`，遵守 `architecture-boundaries.test.ts` 分层约束。
- **不触碰 Browser 沙箱跨源架构终局**（独立技术决策，不在本系列范围）。

---

## 2. PR-A 设计：Core Compaction 与 Overflow-Recovery 收口（仅 `@spherse/core`）

### 2.1 单一来源常量与原子消息分组
- **`packages/core/src/utils/token-estimate.ts`**：新增并导出单一权威常量：
  - `FALLBACK_CONTEXT_WINDOW = 32_768`
  - `PRE_TURN_COMPACT_RATIO = 0.85`
  （`utils/` 可被 `services/session/` 与 `plugins/compaction/` 同时合法导入，零分层违规；`turn-runner.ts` 如需保留命名导出直接 `export { PRE_TURN_COMPACT_RATIO }`。）
- **`packages/core/src/plugins/compaction/compaction.ts`**：
  - 导出 `DEFAULT_HARD_LIMIT_RATIO = 0.9` 与轻量 `groupAtomicRanges(messages)`（仅按 `assistant + 连续 toolResult` 返回 `{ start, end }` 区间，不做多余 token 估算；`partitionAtomicUnits` 复用之并补充 `role`/`isDigest`/`tokens`）。
- **`packages/core/src/plugins/compaction/transform.ts`**：
  - 删除本地重复的 `HARD_LIMIT_RATIO`、`PRE_TURN_THRESHOLD_RATIO`、`FALLBACK_CONTEXT_WINDOW`；
  - `boundSummaryMessages` 改用 `groupAtomicRanges(tightened)` 替代手工 `assistant + toolResult` 拷贝循环。

### 2.2 拆出纯事件门控 `OverflowEventGate`，消灭 25 字段双向回调反转
- 重构 `packages/core/src/services/session/overflow-recovery.ts`：
  - 删除 17 字段 `OverflowRecoveryDeps`、8 字段 `SilentOverflowDeps`、`runTurnWithOverflowRecovery`、`runSilentOverflowCompaction`；
  - 保留 `MAX_OVERFLOW_RECOVERIES = 2` 与 `OVERFLOW_TARGET_TAIL_RATIOS = [0.3, 0] as const`；
  - 提炼纯状态机类 **`OverflowEventGate`**（~120 LOC），仅接收 4 个窄依赖：
    ```ts
    export interface OverflowEventGateDeps {
      readonly emit: (event: AgentEvent) => void;
      readonly contextWindow: () => number | null;
      readonly canRecover: () => boolean;
      readonly lastLoggedAssistantSeq: () => number | undefined;
    }
    ```
    - `handleEvent(event: AgentEvent): void`：封装单次 `agent_start`、assistant `message_start` 缓冲、Case 1/2/3 溢出分类（复用 `@earendil-works/pi-ai` `isContextOverflow`）、pure vs degraded 抑制与 `turn_end`/`agent_end` 缓冲；
    - `consumeSuppressed(): SuppressedOverflow | null`
    - `replay(suppressed: SuppressedOverflow): void`
    - `advanceAttempt(): void`
    - 只读 getter：`attemptIndex`、`silentOverflow`
  - 为 `OverflowEventGate` 补充直接单元测试（无需起整套 `SessionRunner` 即可覆盖纯路径、降级路径、Case 2 静默溢出、Case 3 零输出 length 溢出、attempt 上限、多 `agent_start` 抑重与 replay）。
- **`packages/core/src/services/session/turn-runner.ts`**：
  - 直接持有恢复循环 `executeWithRecovery`（天然访问 `closing`/`turnAborted`/`recoveryAbortController`/`contextWindow()`/`syncBufferFromEntries`/`flushAfterAgent`/`lifecycle`，零回调透传）；
  - 统一 3 处 compaction 调用（`prepareRequest`、`executeWithRecovery`、`applyTurnEnd` 静默溢出）至单一私有助手：
    ```ts
    private async runCompactionAttempt(
      input: Omit<CompactContextInput, "signal">,
      options: {
        readonly externalSignal?: AbortSignal;
        readonly trackRecoveryAbort?: boolean;
        readonly failureMessage: string;
      },
    ): Promise<boolean>
    ```
    负责快照 `eventsBefore`、按需挂载/清理 `this.recoveryAbortController`、捕获日志不抛异常，并返回 `eventLog.events.slice(eventsBefore).some((e) => e.type === "compaction/applied")`。
  - 统一 `syncBufferFromEntries(entries, { hydrate?: boolean; sourceMessages?: readonly AgentMessage[] })`：从 `sourceMessages ?? agent.state.messages` 优先保留最新系统消息（`getCurrentSystemMessage` 优先，`retainLeadingSystem` 兜底），避免动态工具声明（`declareToolChanges`）在同步时丢失；`prepareRequest` 显式传入 `sourceMessages: request.context.messages` 保留 pi-agent-core 为本次请求构造的系统消息。
- **`packages/core/src/services/session/turn-events.ts`**：删除零调用方的死函数 `createAgentDispatch`。

### 2.3 消除全部冗余 `deriveMessageEntries` Fold
- 修改 `CompactContextInput`（`turn-runner.ts`）：
  - 删除无人读取的 `liveMessages`；
  - 改为必填 `readonly entries: readonly DerivedMessageEntry[]`。
- 修改 `TurnLifecycle.finishTurn(entries?: readonly DerivedMessageEntry[]): Promise<void>` 与 `SessionRunner.compactContext` / `finishTurn`（`session-runner.ts`）：
  - `compactContext` 直接使用 `input.entries`，不再二次调用 `deriveMessageEntries(this.eventLog.events)`；
  - `finishTurn(entries)` 优先复用调用方传入的 `entries`，仅在未传时 fold。
- Fold 次数收敛效果：
  - `prepareRequest`（pre-turn）：3 次 → **2 次**（前置检测 1 次 + compaction 应用后 1 次）；
  - Overflow 单轮恢复：4 次 → **2 次**（`entriesBefore` 1 次 + `entriesAfter` 1 次，pure 与 degraded 路径均直接把 `entriesAfter` 交给 `syncBufferFromEntries(entriesAfter, { hydrate: true })`，因为 `entriesAfter` 已过滤 `failedSeq`，数学上等价于追加 `turn/retried` 后的 fold）；
  - Silent overflow + `finishTurn`：4 次 → **2 次**（前置 1 次 + 应用后 1 次，并把 `entriesAfter` 直接传给 `lifecycle.finishTurn(entriesAfter)`；未触发 silent overflow 时仅 1 次）。

### 2.4 不变量校验清单
- `abort()` 立即中止 `recoveryAbortController`、在 `!hasWriteError` 时写入唯一 `turn/end { reason: "aborted" }`、非 `closing` 时回同步 buffer、向 `onEvent` 派发 `agent_end`；
- `closing` 态跳过 `agent/turn/after`，用户 `abort` 仍触发 `agent/turn/after`（并由 `isFailedOrAbortedTail` 跳过 post-turn compaction）；
- 不可收缩溢出或非溢出错误原样回放 `suppressed` 并保持 `retryLastTurn` 可用。

---

## 3. PR-B 设计：Chat 统一为原始 `SessionEvent` 事实流

### 3.1 Wire 协议收敛（`packages/contracts/src/websocket.ts`）
从 32 个重叠 schema（22 `chatServerEvent` + 10 `chatReplayEvent` + 已死 `chatClientMessage`）收敛为 **1 个规范事实联合 + 8 个 Wire 帧**：

1. **规范持久事实（`chatSessionEvent`，即原 `chatReplayEvent` 10 变体，与 `core/services/sessions/events.ts` 1:1 等价）**：
   - `user/message`、`assistant/message`、`tool/result`、`turn/start`、`turn/end`、`turn/retried`、`turn/withdrawn`、`compaction/applied`、`control/requested`、`control/resolved`。
   - 保留 `parseChatSessionEvent`（并可按需保留 `chatReplayEvent` 别名仅若外部仍有消费，原则上清理干净）。
2. **8 种 Wire 帧（`chatServerEvent`）**：
   - **握手与重放（3 帧）**：
     - `{ type: "session_ready", lastSeq: number, replay: boolean, running: boolean }`（内联 `running`，淘汰独立 `run_status` 帧；实时运行态由 `turn/start` 与 `turn/end` 精确驱动）
     - `{ type: "replay_events", events: ChatSessionEvent[] }`
     - `{ type: "replay_done" }`
   - **唯一实时事实帧（1 帧）**：
     - `{ type: "session_event", event: ChatSessionEvent, clientId?: string }`
     - `clientId` 作为传输层回显元数据附在包装层，不污染 `user/message` 落盘结构。
   - **临时流式增量与错误帧（4 帧，仅 live 与 `RunSnapshot`，永不落盘、永不推 `cursor`）**：
     - `{ type: "assistant_stream", streamId: string, text: string }`（极简形态，合并原 `message_start` + `message_update`；未来支持 ThinkingContent 时扩展可选 `thinking?: string`）
     - `{ type: "tool_start", toolCallId: string, toolName: string, args: Record<string, unknown> }`
     - `{ type: "tool_update", toolCallId: string, toolName: string, args: Record<string, unknown>, partialResult: unknown }`
     - `{ type: "error", message: string, code?: ErrorEventCode }`（Source 1 预检/RPC/异常错误）
3. **删除死/冗余帧**：`user_message`、`message_start`、`message_update`、`message_end`、`tool_execution_start/update/end`、`agent_start`、`agent_end`、`turn_start`、`turn_end`、`turn_retried`、`turn_withdrawn`、`control_request`、`control_resolved`、`run_status`、`chatClientMessage`。

### 3.2 服务端与 Hub 收口（`packages/rpc/src/chat/`）
- **`eventLog.subscribe` 成为全部 10 种 `SessionEvent` 的唯一发布源**：
  - 无论自发 run 还是外部触发 run（trigger / detached `sessions.sendMessage`），`eventLog` 提交任何 `SessionEvent` 时，同步执行：
    1. 更新 `openTurn`（`turn/start` → `true`，`turn/end` → `false`）；
    2. 驱逐 `RunSnapshot` 中对应的已完成流式增量：
       - `assistant/message` → `runSnapshot.clearAssistantStream()`
       - `tool/result` → `runSnapshot.clearTool(event.data.message.toolCallId)`
       - `turn/end` → `runSnapshot.reset()`
    3. 广播 `{ type: "session_event", event, ...(clientId ? { clientId } : {}) }`（仅 `user/message` 消费并清空 `pendingClientId`）。
- **`startRun` 的 `onEvent` 回调彻底瘦身**：
  - 仅处理 3 类临时 pi 事件并同时写入 `RunSnapshot` + 广播：
    - `message_start`（`role === "assistant"`）→ 分配 `streamId` 发 `assistant_stream { streamId, text: "" }`
    - `message_update`（`role === "assistant"`）→ 提取文本发 `assistant_stream { streamId, text }`
    - `tool_execution_start` → 发 `tool_start`
    - `tool_execution_update` → 发 `tool_update`
  - 其余全部 pi/control 事件在 `onEvent` 直接忽略（已由 `eventLog.subscribe` 同步发布规范 `SessionEvent`）。
- **彻底消灭 `ChatWireProjector`（123 LOC）中的 `WeakMap` 与双轨翻译**（拆出极薄的 `projectEphemeralAgentEvent` 纯函数并移除 `packages/rpc/package.json` 的 `./chat-wire-projector` 内部导出，同步更新 `packages/rpc/src/__tests__/exports.test.ts` 与 `packages/rpc/README.md`）。
- **`openTurn` 异常收口（防 `hasWriteError` 泄漏）**：在 `ChatChannel.startRun` 的 `finally` 中，若本通道自发 run 结束但 `openTurn` 仍为 `true`（如 `eventLog.hasWriteError` 跳过了 `turn/end` 落盘），显式复位 `openTurn = false` 与 `runSnapshot.reset()`，避免泄漏 channel 清理与后续握手错报 `running: true`。
- **冷连（`since === undefined`）未决控制事件兜底（`chat-replay.ts`）**：
  - 若 `since === undefined` 且当前存在未闭环 `turn`（`running === true`），从 `allEvents` 的当前 open turn 扫描未配对的 `control/requested` 原始事件，在握手阶段**必须作为 `{ type: "session_event", event }` 发出**（以便 `http-sync` 期间进入 `buffered` 队列，不走会被 `http-sync` 忽略的 `replay_events`），确保冷打开运行中会话时审批/提问弹窗不丢失；
  - `RunSnapshot` 不再存储 `control_request`/`control_resolved`，只存当前仍在进行的 1 条 `assistant_stream` 与若干进行中的 `tool_start`/`tool_update`。
  - 因为 `assistant/message` 与 `tool/result` 提交瞬间即同步从 `RunSnapshot` 驱逐对应流式条目，**`replay_events` 与 `RunSnapshot` 在结构上永不重叠**。

### 3.3 前端归约管线统一（`packages/app/src/features/chat/`）
- **合并 `entry-reducer.ts`（658 LOC）+ `persisted-entries.ts`（275 LOC）为单一归约模块**：
  - `applySessionEvent(state, event, meta?: { clientId?: string; now?: number })`：实时 `session_event` 与重放 `replay_events` 走**完全相同的代码路径**；
    - `user/message`：`settleUserEntry`（若 `event.data.source === "triggered"` 不做文本回退匹配，防止误结算同文本草稿；否则优先 `clientId`、兜底唯一文本匹配）+ `advanceCursor(event.seq)`；
    - `assistant/message`：若存在 `entry.seq === event.seq` 幂等更新；否则若 `openStreamId !== null` 原地升级该流式 `AssistantEntry`（**保持同一 `entry.id`，保证 `AssistantBubble` 500ms `settling` 窗口零 DOM remount**），清空 `openStreamId`、记录 `ownerAssistantId`；否则追加新 `AssistantEntry`；
    - `tool/result`：原地升级/追加 `ToolResultEntry`（`result` 恒为提取文本字符串，`details` 恒为 `ToolResultMessage.details`，不再混入 `tool_execution_end` 对象）；
    - `turn/start` → `{ ...advanceCursor(state, event.seq), streaming: true, openStreamId: null, ownerAssistantId: null }`；
    - `turn/end` → `clearRun(clearPendingControls(advanceCursor(state, event.seq)))`（同时把未闭合流式气泡 `streaming` 置 `false`、清空 `openStreamId`/`ownerAssistantId` 与所有未决控制请求）；
    - `turn/retried` → `removeSeqs(abandonedSeqs)` + `advanceCursor(event.seq)`；
    - `turn/withdrawn` → `removeSeqInterval(event.data.seq, event.seq)` + **`advanceCursor(event.seq)`**（修复游标停滞 Bug）；
    - `compaction/applied` → 仅 `advanceCursor(event.seq)`，保留历史消息可见；
    - `control/requested` / `control/resolved` → 维护 `ToolResultEntry.control: ControlProjection`（在 `entry.ts` 为 `ControlProjection` 补齐 `aborted?: boolean` 并透传 `event.data.aborted`）+ `advanceCursor(event.seq)`（修复控制事件不推游标与丢 `aborted` Bug）。
  - `applyEphemeralEvent(state, event)`：极薄处理 `assistant_stream`（更新 `openStreamId` 对应条目）、`tool_start`（置 `running`）、`tool_update`（更新 `partialResult`）、`error`（追加/标记错误）。
- **清理状态、解码与 `session-recovery.ts` 握手时序**：
  - `entry-state.ts`：删除 `seqByMessageId`、`dropBindings`、`clearRunScopedIdentity`；
  - `agent-event-parse.ts`：删除 `parseAgentEvent`（~115 LOC），仅保留纯消息/卡片内容提取守卫；
  - `history-entries.ts`：保持 `sessions.messagesPage` 契约不变，复用与 `applySessionEvent` 共享的 3 个纯投影函数（`projectUserEntry`、`projectAssistantEntry`、`projectToolResultEntry`）；
  - **`session-recovery.ts` 严格处理 `session_ready { lastSeq, running }`**（消除删 `run_status` 后的状态竞态）：
    - **冷连（`http-sync`）**：捕获 `pendingReady = { lastSeq, running }`；`fetchPage()` 返回后按严格因果顺序执行：`host.applyPage(page)` → 若有 `pendingReady` 调用 `host.applySessionReady(lastSeq, running)`（推游标至 `max(cursor, lastSeq)` 并按 `running` 对齐 `streaming`）→ 再 `flushBuffered()`（保证之后到达的实时 `turn/start`/`turn/end`/`control/requested` 覆盖握手初态）；若 `fetchPage()` 早于 `session_ready` 返回已切入 `live`，`case "live"` 收到 `session_ready` 时同样调用 `host.applySessionReady(lastSeq, running)`（服务端握手必先发 `session_ready` 再加入 `subscribers`，无实时事件先于它到达）。
    - **重连（`awaiting-first-frame` → `replay`）**：捕获 `pendingReady = { lastSeq, running }`；收到 `replay_done` 时在 `host.finishReplay(pendingReady)` 中先 `dropTransientProjections`、推进 `cursor = max(cursor, lastSeq)` 并按 `running` 对齐运行态（`running ? streaming = true : clearRun(clearPendingControls(...))`），然后再 `flushReplayBuffered()`（修复 0 事件重放时乐观 `streaming: true` 卡死或 `abort` 后漏恢复运行态）。

---

## 4. PR-C1 设计：多入口 HTML 宿主、浮窗统一与退役 `useProjectDataStore`

### 4.1 统一 `.spherse/project.yaml` 监听与 `useWatchedHtmlFile`
- **合并 3 个 `.spherse/project.yaml` Query Bridge**：
  - 新增 `packages/app/src/layouts/ProjectConfigQueryBridge.tsx`：单次订阅 `(projectId, "fs-watch")` 监听 `.spherse/project.yaml` + `useReconnectedSync`，一次失效 `welcomePage`、`customSidePanel`、`floatingPanels` 全部项目配置 query；
  - 删除 `WelcomePageQueryBridge.tsx`、`CustomSidePanelQueryBridge.tsx`、`FloatingPanelsQueryBridge.tsx`，同步更新 `ProjectRuntimeBridges.tsx` 与 `ProjectRuntimeBridges.structure.test.ts`。
- **抽取共享 Hook `packages/app/src/hooks/use-watched-html-file.ts`**：
  - 统一 `content.stat` 文件探活（拒绝目录、`AppNotFound`/`AppAccessDenied`/`InvalidParams` 映射为不存在态）+ 300ms 防抖 `fs-watch` 重载（精确路径匹配 → 重置 `loadError` + `reloadKey++` + 重新探活）；
  - `WelcomePage`：替换 `resolveWelcomePage` 的 HTTP GET `fetch(previewUrl)` 为 `rpc.call("content.stat", { path })`（零浏览器 404 控制台报错、不下载整文件体），并返回 `{ path: string | null; watchPath: string }`（`watchPath = settings.path || "index.html"`），以便目标文件初始不存在时也能监听其创建并自动呈现；图片模式传 `reloadKey > 0 ? reloadKey : undefined` 给 `resources.getPreviewUrl(path, ...)`；
  - `CustomSidePanel`：去除对 `previewTicket` 的无谓前置阻塞（`content.stat` 走 RPC，`<SandboxedHtmlFrame>` 内部已门控 `ticketReady`），路径切换时自动重置 `loadError`；
  - `FloatingPanels`：`use-panel-reload.ts` 直接复用 `useWatchedHtmlFile`；
  - `ContentView.tsx:151 & 166`：保留 HTML 预览与图片预览在元数据 `loading` 期间即刻挂载的既有 UX 契约（`ContentView.test.tsx` 显式锁定）；图片 URL 透传 `refreshKey > 0 ? refreshKey : undefined`；修复手动刷新双 bump `refreshKey`。

### 4.2 修复 `SandboxedHtmlFrame` 缓存失效并合并 `HtmlCard` 沙箱渲染机
- **修复 `SandboxedHtmlFrame.tsx:115-121`**：
  - 删除无意义 `void reloadKey`，改为 `resources.getPreviewUrl(filePath, reloadKey > 0 ? reloadKey : undefined)`（首屏保持无 `?v=0` 干净 URL，刷新/重载携带 `?v=${reloadKey}` 彻底绕过浏览器缓存）。
- **抽取共享沙箱 iframe 渲染 Hook `useSandboxHtmlSource`（`packages/app/src/components/sandbox-html-source.ts`）**：
  - 封装 browser sandbox（`registerCard` / `getFileFrameUrl` + 超时/错误降级 opaque `srcDoc`）与 desktop/web 模式切换、fallback 检测；
  - `SandboxedHtmlFrame`（文件型 HTML 宿主：首页/侧栏/浮窗/内容预览）与 `HtmlCard`（内联/文件聊天卡片，保留 `window.__SPHERSE__` 与 `spherse:runtime` 注入）共享同一套渲染状态机，消除双份重复实现。

### 4.3 浮窗壳统一（下沉 drag-shield 与 z-order，淘汰 `DraggableWindow`）
- **升级 `FloatingFrame`（`packages/app/src/components/floating-frame/`）**：
  - 统一经 `document.body` 下隔离层叠容器（`data-floating-frame-layer`，`pinned` 为 `z-[46] isolate`，`unpinned` 为 `z-[35] isolate`）与容器内单调 `zIndex = rank + 1` 支持任意数量浮窗聚焦置顶（永不压过 `z-40` 悬停侧栏与 `z-50` Dialog/Popover），并解决 `LogPanel` 在 `SidePanel` 内被层叠上下文与 `inert` 劫持问题；交互期间挂载全屏 `data-floating-drag-shield` portal（防嵌套 iframe 吞掉指针事件）；
  - 严格保留全部既有主题/E2E DOM 钩子属性（`data-{chat,content,browser}-float-{root,titlebar,close}`、`data-floating-panel-*`）；
  - 采用初始 `position`/`size` + 可选 `onPositionCommit`/`onSizeCommit` 回调、`useResize` `clampToViewport: true` 与视口 `resize` 自动 clamp（4 类宿主均无需受控 `rect`）；
  - `FloatingPanelItem` 复用公共 drag/resize + drag-shield 底座（保留其专属自动隐藏浮动 chrome `usePanelChrome` 与动态 toolbar 位置特性）；
  - `LogPanel`（`packages/app/src/features/debug-tools/LogPanel.tsx`）迁移至 `FloatingFrame`（或共享拖拽原语），彻底删除 `packages/app/src/components/ui/draggable-window.tsx`（71 LOC）。

### 4.4 退役 `useProjectDataStore`（彻底修复 `createSession({ message, float: true })` 丢消息）
- 在 `stores/` 下不再保留孤立的 `project-data-store.ts`，同时严格遵守 `packages/app/README.md` 禁止 `queries → features` 反向依赖的分层原则：
  - 将待发首条消息下沉至零依赖底层模块 `packages/app/src/lib/pending-initial-messages.ts`（按 `projectId -> sessionId` 分区存储，提供 `setPendingInitialMessage` / `consumePendingInitialMessage` / `clearPendingInitialMessage` / `clearProjectPendingInitialMessages` / `getPendingInitialMessageSessionIds`），在 `project-lifecycle.ts` 与 `disconnectProject(projectId)` 中按项目清空；
  - `createProjectSession` 写一次待发消息、`deleteProjectSession` 清理、`fetchProjectSessionCatalog` 读取待发会话 ID 集合保持乐观会话不闪烁，全部仅依赖 `lib/`，零 `queries → features` 反向依赖、零额外 Zustand store；
  - `outbound-actions.ts` 的 `onLinkOpen` **直接原子消费（consume-once）并发送**——无论承载容器是 `ChatPage` 还是 `FloatingChatContainer`，连接就绪即自动发首条消息，彻底修复 `float: true` 静默丢消息 Bug；
  - `ChatPage` 不再订阅 `useProjectDataStore` 也不再在 `useEffect` 触发 `consumeInitialMessage` → 彻底消除二次 render 引发的 detach/re-attach 抖动，并删除 `session-lifecycle.ts:62-65` 的兼容补丁；
  - 删除 `packages/app/src/stores/project-data-store.ts`，同步更新 `project-lifecycle.ts` 与 `project-lifecycle.structure.test.ts`。

---

## 5. PR-C2 设计：UI SDK 监听收口与协议纠偏

### 5.1 宿主端单点 `SdkMessageRouter` + 解耦 `useEventBridge`
- 新增 `packages/app/src/ui-sdk/use-sdk-message-router.ts`：
  - 唯一挂载 1 个 `window.addEventListener("message")`，集中执行 `getRegisteredSdkIframe(event.source)`、`entry.projectId === projectId` 与 `isAllowedSdkOrigin(event.origin, expectedOrigin)` 鉴权；
  - 按 `type` 分发到 `spherse:action`、`spherse:event-subscribe` / `spherse:event-unsubscribe`、`spherse:preview-fetch` 三个处理回调（通过 ref 持有最新处理器，避免依赖变动反复摘挂监听）。
- `packages/app/src/ui-sdk/event/use-event-bridge.ts`：
  - 移除全部 3 处 `useEffect` 中无用的 `rpc` 依赖（含 `setNavigateCurrent` 与 `setHostBase`），仅按 `projectId` 生命周期维护订阅注册表，杜绝非切项目场景静默清空全部 iframe 订阅。

### 5.2 `spherse.getRuntime()` 非卡片容器立即 `resolve(null)`
- **`packages/app/src/ui-sdk/iframe-registry.ts` & `types.ts`**：
  - 为 `SdkIframeEntry` 与 `ActionContext` 补齐可选字段 `runtime?: SpherseRuntime | null`；
  - `HtmlCard.tsx` 注册 `useSdkIframeRef` 时传入当前 `runtime`（覆盖 `HtmlCard` fallback `<iframe src={previewUrl} />` 无同步注入及脚本早于 `onLoad` 调用 `getRuntime()` 的全部路径）；
  - 宿主注册 `runtime.get` 处理器：`respond(ctx, true, ctx.runtime ?? null)`（对 `HtmlCard` 返回真实 `runtime`，对非卡片容器立即返回 `null`）。
- **`packages/sdk/src/runtime/context.ts`**：
  - 保留同步 `window.__SPHERSE__` 与 `spherse:runtime` 事件监听；未同步拿到时去重调用 `call<SpherseRuntime | null>("runtime.get", {})` 并缓存已决态（含 `null`），永不挂起；
  - 同步更新 `@spherse/sdk` 类型声明（`getRuntime(): Promise<SpherseRuntime | null>`）与 `packages/presets/skills/spherse-use-ui-sdk/SKILL.md`（并跑 `npm run build -w @spherse/presets`）。

### 5.3 限流策略全面纠偏（`packages/app/src/ui-sdk/rate-limit.ts`）
- **白名单调整（`RATE_LIMIT_WHITELIST` 严格仅放无限流只读接口）**：
  - 加入只读接口 `"api.call"` 与 `"runtime.get"`（仪表盘多面板并行读取不再撞 30/min 上限）；
  - 移出写接口 `"data.mutate"`（与 `"data.set"` / `"data.delete"` 保持一致，受通用写桶 30/min 保护）；
  - 最终免限流白名单：`"data.get"`, `"data.keys"`, `"data.entries"`, `"data.query"`, `"host.get"`, `"api.call"`, `"runtime.get"`。
- **消除双桶重复扣费（独立 `DEDICATED_RATE_LIMIT_ACTIONS` 集合，不污染 `isRateLimitWhitelisted`）**：
  - 在 `checkRateLimit()` 内部跳过 `DEDICATED_RATE_LIMIT_ACTIONS = new Set(["downloadFile", "ui.confirm"])`，让 `"downloadFile"`（10/min per-frame, 30/min global）与 `"ui.confirm"`（5/min per-frame + 3s 取消冷却）只走各自专用限流器，不双扣配额、不改变 `isRateLimitWhitelisted("downloadFile") === false` 语义。
- 同步更新 `packages/presets/skills/spherse-use-ui-sdk/SKILL.md` 限流章节与相关单测/E2E。

### 5.4 修复 `events.ts` 路径解析 Bug 与 `openSession`/`floatSession` 回包一致性
- **`packages/sdk/src/runtime/events.ts:127-143`**：
  - 将 `rawSegments.lastIndexOf("preview")` 替换为**从左到右扫描**首个满足 `rawSegments[i] === "api" && rawSegments[i + 1] === "projects" && rawSegments[i + 2] && rawSegments[i + 3] === "preview"` 的位置并取 `rawSegments.slice(i + 4)`，同时兼容任意子路径部署（如 `/dev/browser/api/projects/...`）与 Browser 沙箱 `/__host/<hostId>/api/projects/...`，彻底修复项目内含 `preview/` 目录时的相对路径错位。
- **`packages/app/src/ui-sdk/handlers/open-session.ts` & `float-session.ts`**：
  - 补全 `bad_request` 与成功路径的 `respond(ctx, true)`（`fire()` 调用时 `ctx.requestId` 为 `undefined`，`respond` 自动 no-op，零影响；通过底层 `call()` 调用时不再挂满 10s 超时）。

---

## 6. 验证策略与文档同步计划

- **PR-A**：`npm test -- --filter=@spherse/core` + 新增 `OverflowEventGate` 单测 + `npm run verify`。
- **PR-B**：`contracts` / `rpc` / `server` / `app` 全量单测（含 `persisted-entries.property.test.ts` 开启撤回游标断言）+ `npm run verify` + Desktop Chat E2E（`chat-v2-replay`、`chat-streaming-resilience`、`chat-withdraw`、`chat-retry`、`ui-sdk-html-card`、`iframe-sandbox-security`、`project-close`）；更新 `docs/official/architecture/chat.md`、`packages/contracts/README.md`、`packages/rpc/README.md`、ADR-0011 补充说明，并删除 `docs/dev/backlog.md` 对应条目。
- **PR-C1**：`npm run verify` + Desktop 浮窗/HTML E2E（`floating-chat`、`floating-content-browser`、`content-split-pane`、`iframe-sandbox-security`）+ Browser Playwright E2E（`browser-runtime.spec.ts`）。
- **PR-C2**：`npm run build -w @spherse/presets` + `npm run verify` + Desktop UI SDK E2E（`ui-sdk`、`ui-sdk-bridge`、`ui-sdk-data-crud`、`ui-sdk-html-card`）+ 更新 `docs/official/architecture/` 与 `SKILL.md`。
