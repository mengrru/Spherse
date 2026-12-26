# 实施计划：Chat 事实流、Core Compaction 与 HTML 宿主/UI SDK 收敛

对应设计文档：[design.md](./design.md)

---

## PR-A：Core Compaction & Overflow-Recovery 收口（`@spherse/core`）

- [x] A1. 单一来源常量与原子消息分组：将 `FALLBACK_CONTEXT_WINDOW` / `PRE_TURN_COMPACT_RATIO` 收口至 `utils/token-estimate.ts`；`compaction.ts` 导出 `DEFAULT_HARD_LIMIT_RATIO` 与轻量 `groupAtomicRanges`；`transform.ts` 去重常量并让 `boundSummaryMessages` 复用 `groupAtomicRanges`
- [x] A2. 拆出纯状态机 `OverflowEventGate`（`services/session/overflow-recovery.ts`，仅 4 个窄输入），移除 `OverflowRecoveryDeps`（17 字段）/ `SilentOverflowDeps`（8 字段）双向回调反转，并清理 `turn-events.ts` 死代码 `createAgentDispatch`
- [x] A3. 将恢复循环与统一 `runCompactionAttempt` / `syncBufferFromEntries` 迁回 `TurnRunner`；`CompactContextInput` 删 `liveMessages` 改传预计算 `entries`，`SessionRunner.compactContext` 与 `finishTurn` 复用 `entries`，消除全部冗余 `deriveMessageEntries` fold
- [x] A4. 补充 `OverflowEventGate` 独立单测与 fold 次数/不变量测试，运行 `npm run verify`
- [x] A5. Commit → Subagent Code Review → 处理反馈 → doc-sync → 提 PR-A

---

## PR-B：Chat 统一为原始 `SessionEvent` 事实流（`contracts` / `rpc` / `app`）

- [ ] B1. `@spherse/contracts`：`websocket.ts` 收敛为 10 变体 `chatSessionEvent` + 8 帧 `chatServerEvent`（`session_ready(running)`、`replay_events`、`replay_done`、`session_event(event, clientId?)`、`assistant_stream`、`tool_start`、`tool_update`、`error`），删除已死 `chatClientMessage` 及冗余帧
- [ ] B2. `@spherse/rpc`：`eventLog.subscribe` 成为全部 10 种 `SessionEvent` 唯一广播源并同步驱逐 `RunSnapshot` 已完成增量；`onEvent` 仅投影 3 类临时增量；`startRun` `finally` 防 `hasWriteError` 泄漏 `openTurn`；`chat-replay.ts` 冷连未决 `control/requested` 以 `session_event` 补发；瘦身/移除 `ChatWireProjector` `WeakMap` 与 `./chat-wire-projector` 导出（同步 `exports.test.ts` 与 `README.md`）
- [ ] B3. `@spherse/app`：合并 `entry-reducer.ts` + `persisted-entries.ts` 为单一归约器（含 `ControlProjection.aborted`、`turn/start` 清 ref、`turn/end` 走 `clearRun(clearPendingControls(...))`、`triggered` 禁文本回退），删除 `parseAgentEvent` 与 `seqByMessageId`，`history-entries.ts` 共享 3 个 entry 投影函数，`session-recovery.ts` 完整实现 `http-sync`/`replay`/`live` 下的 `session_ready(lastSeq, running)` 因果对齐
- [ ] B4. 更新 `contracts`/`rpc`/`server`/`app` 单测与 E2E helper/spec，恢复 `persisted-entries.property.test.ts` 撤回游标断言，运行 `npm run verify` + 相关 E2E
- [ ] B5. Commit → Subagent Code Review → 处理反馈 → doc-sync（含删 `backlog.md` 对应条目）→ 提 PR-B

---

## PR-C1：多入口 HTML 宿主、浮窗统一与退役 `useProjectDataStore`（`app`）

- [ ] C1.1. 合并 3 个 `.spherse/project.yaml` bridge 为 `ProjectConfigQueryBridge` 并更新 `ProjectRuntimeBridges.structure.test.ts`
- [ ] C1.2. 抽取 `useWatchedHtmlFile` 统一 `WelcomePage` / `CustomSidePanel` / `FloatingPanels` 探活与 300ms 防抖重载；修 `ContentView` 闪 404 与双 bump；修 `SandboxedHtmlFrame` `void reloadKey` 缓存失效并合并 `HtmlCard` 沙箱渲染机
- [ ] C1.3. 升级 `FloatingFrame` 下沉 iframe drag-shield 与有界多浮窗 z-order（保留全部 `data-*-float-*` 钩子），`FloatingPanelItem` 复用底座，`LogPanel` 迁移并删除 `draggable-window.tsx`
- [ ] C1.4. 退役 `useProjectDataStore` 至 `session-store` `pendingInitialMessagesByProject`（按项目清理且零 `queries → features` 反向依赖），修复 `createSession({ message, float: true })` 丢消息与 `ChatPage` 重附着补丁，更新 `project-lifecycle.structure.test.ts`
- [ ] C1.5. 运行 `npm run verify` + 浮窗/HTML E2E → Commit → Subagent Code Review → doc-sync → 提 PR-C1

---

## PR-C2：UI SDK 监听收口与协议纠偏（`app` / `sdk` / `presets`）

- [ ] C2.1. 合并宿主端 3 个 `window.addEventListener("message")` 为单一 `SdkMessageRouter` 并移除 `use-event-bridge.ts` 全部 3 处冗余 `rpc` 依赖
- [ ] C2.2. 在 `iframe-registry` 登记 `HtmlCard` `runtime` 并注册 `runtime.get`，实现 `spherse.getRuntime()` 非卡片容器立即 `resolve(null)` 且覆盖 fallback/早调用路径，更新 `@spherse/sdk` 类型
- [ ] C2.3. 纠偏 `rate-limit.ts`（`api.call`/`runtime.get` 进白名单、`data.mutate` 出白名单、独立 `DEDICATED_RATE_LIMIT_ACTIONS` 去 `downloadFile`/`ui.confirm` 双扣），修复 `events.ts` 左到右路由段匹配 Bug 与 `openSession`/`floatSession` 回包一致性
- [ ] C2.4. 同步更新 `packages/presets/skills/spherse-use-ui-sdk/SKILL.md` 并构建 `@spherse/presets`，运行 `npm run verify` + UI SDK E2E
- [ ] C2.5. Commit → Subagent Code Review → 处理反馈 → doc-sync → 提 PR-C2
