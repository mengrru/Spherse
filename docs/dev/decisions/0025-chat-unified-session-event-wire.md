# ADR-0025：Chat wire 统一为原始 SessionEvent 事实流 + 极简临时增量

- 状态：accepted
- 日期：2026-12-24
- 影响：`@spherse/contracts`（`websocket.ts`）、`@spherse/rpc`（`chat/`）、`@spherse/app`（`features/chat/{model,runtime}/`）

## 背景

ADR-0011 将游标重放切到原始 `SessionEvent`，但 live wire 仍转发 pi 词汇（`message_start/update/end`、`tool_execution_*`、`agent_start/end`、`run_status`），靠 `ChatWireProjector` 用 `WeakMap` 缝合引用与 `seq`。这迫使前端维护 `entry-reducer.ts`、`persisted-entries.ts`、`agent-event-parse.ts` 三套并行管线，并导致实时 `turn_withdrawn` 丢自身 `seq`、`control_*` 剥离 `seq`/`aborted` 与外部 trigger 不广播控制事件等漂移。

## 决策

- **事实唯一词汇**：所有 10 种落库 `SessionEvent` 无论 live（`{ type: "session_event", event, clientId? }`）还是游标重放（`replay_events`）均使用同一规范结构，由 `SessionEventLog.subscribe` 唯一广播；`clientId` 仅作为传输层回显元数据附在外层。
- **临时增量极简收敛**：`chatServerEvent` 收敛为 8 帧（握手/重放 3 帧 + `session_event` + 临时增量 `assistant_stream`/`tool_start`/`tool_update` + `error`）；`running` 内联进 `session_ready`，删除 `ChatWireProjector`、`run_status`、`tool_execution_end`、`agent_start/end`、`chatClientMessage`。
- **结构零重叠**：`assistant/message`、`tool/result`、`turn/end` 提交时同步从 `RunSnapshot` 驱逐对应增量；前端合并为单归约器 `entry-reducer.ts`，持久化事实与重放共用 `applySessionEvent`，`assistant/message` 到来时原地升级流式条目保留 React key。

## 后果

- 正：消灭 live/replay 双词汇与 `WeakMap` 缝合，前端净删 `persisted-entries.ts` 与 `parseAgentEvent`，全部 10 种持久事件实时推进游标。
- 负：冷连（无 `since`）且 `running` 时握手需显式补发当前 turn 未决 `control/requested`（因 `sessions.messagesPage` 保持公开 SDK 契约不含控制事件）。

## 原始记录

- `docs/dev/infra/2026-12-24-chat-vocab-and-html-hosts-convergence/design.md`（§3 PR-B）
