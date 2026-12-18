# Design: Compaction 死锁修复、Context Overflow 响应式自愈与全局工具输出守卫

- 日期：2026-12-19
- 状态：reviewed（已完成设计评审并吸收全部 C1–C5 / I1–I5 / M1–M6 / Minor 反馈，进入实现阶段）
- 分支：`fix/compaction-overflow-and-tool-output-guard-5e3a`（已基于最新 `origin/dev` `99b4f47e`）
- 关联：
  - [docs/official/architecture/core.md](../../../official/architecture/core.md)
  - [docs/official/architecture/capabilities.md](../../../official/architecture/capabilities.md)
  - [docs/official/architecture/security.md](../../../official/architecture/security.md)
  - [docs/official/data-conventions.md](../../../official/data-conventions.md)
  - [docs/dev/backlog.md](../../backlog.md)

---

## 1. 背景与问题核实

在长对话或包含大体积工具输出（大文件读取、长命令日志、MCP 返回体）的 Agentic 会话中，当前存在四连死锁及关联缺陷：

1. **Compaction 轮次否决死锁**（`packages/core/src/plugins/compaction/compaction.ts:87-89, 104-135`）：
   - `planCompaction` 存在 `if (promptCount <= 20 && turnCount <= 40) return { shouldCompact: false }`，即便 `currentTokens` 超过 `HARD_LIMIT_RATIO`（0.9）甚至超过 `contextWindow`，少轮大上下文也永远无法压缩。
   - 即使绕过 L87–89，`findPromptSplit` / `findTurnSplit` 在轮次不足时均返回 `-1`；且 `findTurnSplit` 只找 `role === "user"`，在「单个 user prompt + 连续多次工具调用」的 Agentic 循环中要么找不到切分点，要么返回 `messages.length` 直接清空全部 tail。
   - `transform.ts:39` 将全量 `messages` 送去 LLM 摘要，上下文已溢出时摘要请求自身也会失败。
2. **失败轮 Token 归零阻断压缩 + 估算缺口**（`packages/core/src/utils/token-estimate.ts:34-91`）：
   - `extractLastUsageTotalTokens` 倒序遇到 `stopReason === "error"` / `"aborted"` 的助手消息（`usage.totalTokens = 0`）直接返回 `0`，导致 `readCurrentTokens` 返回 `0`，溢出报错后直接封死 compaction 并使 UI token 计量归零。
   - `readCurrentTokens` 命中历史 `lastUsage` 后未计入其后新追加的 `user` / 图片附件 / `toolResult` 增量，且未区分「产生于最近一次 compaction 之前的过期 usage」。
   - 启发式估算忽略 `image` 块、漏算 `toolCall.name`、完全未计入工具 Schema 定义。
3. **缺少 Pre-turn 溢出预检与 `isContextOverflow` 响应式自愈**（`packages/core/src/services/session/turn-runner.ts` / `session-runner.ts`）：
   - 请求发出前及多步工具循环的后续 LLM 请求前不做溢出预检；provider 返回 context overflow（HTTP 400/413、静默溢出或零输出截断）时不会自动触发紧急压缩并续跑。
4. **缺少全局工具输出守卫、`read_file` 无分页、`run_command` 截尾丢报错、`fold.ts` 1970 时间戳**：
   - `read_file` / `list_files` / `search_content` / MCP 工具均无全局输出上限；`read_file` 无 `offset`/`limit` 分页；`run_command` 的 100KB 上限硬截尾丢弃尾部报错（且末 chunk 截断未置 `truncated`）；
   - `fold.ts:60` 将合成 `<compaction-digest>` 的 `timestamp` 硬编码为 `0`，被 `timePerception` 渲染为 `1970`（或高流速下的公元前年份）。

---

## 2. 架构与详细设计

严格遵循 `@spherse/core` 分层约束：`plugins → services ← bridge`，`services/` 与 `bridge/` 不 import `plugins/`；根入口保持 browser-safe，所有落盘走 `FsPort` 与 `toProjectRelativePath` 规范形。

### 2.1 Token 统计与启发式估算（`packages/core/src/utils/token-estimate.ts`、`services/session/status.ts`）

1. **常量与工具 Schema / 图片估算**：
   - `IMAGE_TOKEN_ESTIMATE = 1200`：仅对 `block.type === "image"` 且 `typeof block.data === "string" && block.data.length > 0` 的活动图片计入占位 token（持久化经 sanitizer 清空 `data: ""` 的占位块不计入）。
   - `extractTextFromBlock`：`toolCall` 同时计入 `name` 与 `JSON.stringify(arguments ?? {})`。
   - `estimateTokens(input: string | readonly Message[]): number`：对 `Message[]` 累加文本估算与活动图片占位。
   - 新增 `estimateToolsTokens(tools?: ReadonlyArray<{ name: string; description?: string; parameters?: unknown }>): number`：序列化工具声明并估算 token（对空数组返回 `0`；使用 `WeakMap` 按数组引用缓存，避免热路径重复 `JSON.stringify`）。
2. **`extractLastUsageTotalTokens` 修复与增量估算**：
   - 倒序扫描跳过 `stopReason === "error"`、`stopReason === "aborted"`、以及 `!(typeof totalTokens === "number" && Number.isFinite(totalTokens) && totalTokens > 0)` 的消息。
   - 新增 `findLastValidUsage(messages: readonly unknown[]): { totalTokens: number; index: number } | null`。
   - `readCurrentTokens(messages: readonly unknown[], systemPrompt: string, tools?: readonly ToolSchemaLike[]): number`：
     - 查找 `lastUsage = findLastValidUsage(messages)`；
     - 若 `lastUsage !== null`：返回 `lastUsage.totalTokens + estimateTokens(messages.slice(lastUsage.index + 1) as Message[])`（当最后一条即该 assistant 时增量为 0，保持精确一致；当末尾追加了新 user/图片/toolResult 时精准反映增量）；
     - 否则回退 `estimateTokens(systemPrompt) + estimateToolsTokens(tools) + estimateTokens(messages as Message[])`。
   - **压缩后过期 `usage` 过滤**：新增 `readCurrentTokensFromEntries(entries: readonly DerivedMessageEntry[], liveMessages: readonly unknown[], systemPrompt: string, tools?: readonly ToolSchemaLike[]): number`：
     - 若 `entries[0]` 为 `<compaction-digest>`，记录 `minValidSeq = entries[0].seq`；仅承认 `entry.seq > minValidSeq` 的 assistant `usage.totalTokens`；
     - 匹配到有效 `usage` 时，从对应位置之后按 `liveMessages`（含在途未落盘的水合附件）累加增量；
     - 未匹配到（刚压缩完尚未产生新回复、或首轮、或历史全失败）时回退完整启发式估算（含 `systemPrompt` + `tools` + `liveMessages`）。
   - `TurnContextUsage` 增可选字段 `readonly toolSchemaTokens?: number`，`SessionRunner` 组装上下文快照与 `TurnRunner.getStatus()` 统一使用新计算口径（`computeSessionStatus` 同步使用 `deriveMessageEntries` 过滤压缩前过期 usage）。

### 2.2 Compaction 打破死锁与原子块切分（`packages/core/src/plugins/compaction/`）

1. **原子消息单元划分（`partitionAtomicUnits`）**：
   - 保持不变量：绝不拆散 `assistant(toolCall)` 与其对应的 `toolResult` 序列。
   - 每个 `user` 消息（含首条 `<compaction-digest>`）独立为一个单元 `[i, i]`。
   - 每个 `assistant` 消息及其紧随其后、连续的 `toolResult` 消息合并为一个原子单元 `[i, j]`。
   - 孤立前置 `toolResult` 单独成块（落入 tail 时由既有 `sanitizeToolCallPairs` 排除）。
2. **`planCompaction(messages, options)` 双模式决策**：
   - `CompactionOptions` 扩展：
     ```ts
     export interface CompactionOptions {
       currentTokens: number;
       contextWindow: number;
       keepRecentPrompts?: number;
       maxTurns?: number;
       thresholdRatio?: number;
       hardLimitRatio?: number;
       targetTailRatio?: number;
       force?: boolean;
     }
     ```
     默认 `thresholdRatio = 0.75`、`hardLimitRatio = 0.9`、`targetTailRatio = 0.3`、`keepRecentPrompts = 20`、`maxTurns = 40`。
   - 退化守卫：空数组、或仅剩 1 条 `<compaction-digest>`、或仅剩 1 条裸 `user` 消息时返回 `shouldCompact: false`（防止无意义重复压缩或静默抹掉用户唯一提问）。
   - 阈值判定：`!options.force && options.currentTokens <= options.contextWindow * thresholdRatio` → `shouldCompact: false`。
   - **常规模式**（`!options.force && options.currentTokens <= options.contextWindow * hardLimitRatio`）：
     - 保留 `promptCount <= keepRecentPrompts && turnCount <= maxTurns` 判定（不破坏 0.75–0.90 区间内对短对话的保护）。
     - 修复 `findTurnSplit`：在单 user prompt 多轮工具循环场景下，若向后找不到 `user` 消息，改为对齐到保留最近 `maxTurns` 个 assistant 单元的第一个原子单元起始索引（而不是 `messages.length` 导致清空全部 tail）。
   - **高压/强制模式**（`options.force === true || options.currentTokens > options.contextWindow * hardLimitRatio`）：
     - **彻底解除 `promptCount <= keepRecentPrompts && turnCount <= maxTurns` 否决权**。
     - 计算 `tailBudget = Math.max(1, Math.floor(options.contextWindow * targetTailRatio))`，按原子单元从后往前累加 `estimateTokens(unitMessages)`：
       - 从 `units.length - 1` 向 `1`（始终至少折叠 unit 0）扫描，保留满足 `acc + unit.tokens <= tailBudget` 的尽可能多的尾部原子单元；
       - 允许切分点落在 `assistant` 单元前（`fold.ts` 会在最前方注入 `role: "user"` 的 `<compaction-digest>`，形成合法的 `[user(digest), assistant, toolResult, ...]` 交替序列）；
       - 若连最后一个单元本身都超 `tailBudget`：
         - 当存在 ≥ 2 个单元且最后单元是 `user` 消息时，折叠全部前置单元，保留最后 `user` 单元（`anchorIndex = lastUnit.start - 1`）；
         - 当最后单元是 `assistant + toolResult` 且 `units.length >= 2`：
           - 若非 `force`（高压但尚未溢出），优先折叠前置单元保留最后单元（`anchorIndex = lastUnit.start - 1`）；
           - 若 `force === true`（已触发 provider overflow）且折叠前置后最后单元仍远超预算（`lastUnit.tokens > tailBudget`），允许将最后 `assistant + toolResult` 单元一并折叠入摘要（`anchorIndex = messages.length - 1, tail = []`），确保从 `[user(digest)]` 恢复。
3. **摘要调用安全与 cordis 事件契约（`transform.ts` / `index.ts` / `services/session/events.ts`）**：
   - `services/session/events.ts` 新增：
     ```ts
     export type CompactionMode = "post-turn" | "pre-turn" | "overflow";

     export interface CompactionRequest extends TurnEnd {
       readonly mode: CompactionMode;
     }
     ```
     在 cordis `Events` 声明 `"agent/context/compact"(this: SessionsService, scope: SessionScope, request: CompactionRequest): Promise<void> | void`。
   - `compactionPlugin` 同时订阅：
     - `agent/turn/after` → `maybeCompactLog(turn, scope.sessionId, log, "post-turn")`
     - `agent/context/compact` → `maybeCompactLog(req, scope.sessionId, log, req.mode)`
   - 各模式参数：
     - `"post-turn"`：`thresholdRatio = 0.75`, `hardLimitRatio = 0.90`, `force = false`；
     - `"pre-turn"`：`thresholdRatio = 0.85`, `hardLimitRatio = 0.85`（直接解除轮次否决，按 token 预算切分）, `force = false`；若 LLM 摘要失败且 `currentTokens <= window * 0.90` 跳过（避免提前降级机械摘要），`> 0.90` 回退机械摘要；
     - `"overflow"`：`force = true`，LLM 摘要失败立即回退机械摘要。
   - 摘要输入裁剪：当 `mode !== "post-turn"` 或 `currentTokens > window * 0.85` 时，仅传入待折叠前缀 `messages.slice(0, plan.anchorIndex + 1)`，并对单条文本/toolResult 超过 `SUMMARIZE_MESSAGE_CHAR_CAP = 8_000` 字符的部分做首尾截断后再调用 `turn.summarize`，防止摘要请求自身触发 context overflow。
   - `postEstimate` 计入 `systemPromptTokens + (toolSchemaTokens ?? 0) + estimateTokens(digestMessage + sanitized.messages)`。

### 2.3 Pre-turn 溢出预检与 `isContextOverflow` 响应式自愈（`SessionRunner` / `TurnRunner`）

1. **Pre-turn / Mid-turn 溢出预检（`agent.prepareRequest`）**：
   - 在 `SessionRunner` 构造阶段将 `agent.prepareRequest` 接到 `this.turns.prepareRequest(request, signal)`（经 `TurnLifecycle.compactContext("pre-turn", liveMessages)`）。
   - 触发时机：每次对话型 LLM 请求发出前（包含 `sendMessage` 首轮、以及多步工具循环内每次工具执行完毕后的下一轮请求）。
   - 执行步骤：
     1. 若 `this.closing` 或 `signal?.aborted`，直接返回 `undefined`；
     2. 读取有效 token：`readCurrentTokensFromEntries(deriveMessageEntries(eventLog.events), withoutLeadingSystem(request.context.messages), agent.state.systemPrompt, agent.state.tools)`；
     3. 若 `effectiveTokens <= window * PRE_TURN_COMPACT_RATIO`（`0.85`），直接返回 `undefined`（零开销快速返回）；
     4. 记录 `eventsBefore = eventLog.events.length`，调用 `lifecycle.compactContext("pre-turn", withoutLeadingSystem(request.context.messages))`；
     5. 若 `eventLog.events.length !== eventsBefore`（即新落盘了 `compaction/applied`）：
        - 用 `deriveMessages(eventLog.events)` 重建消息列表，并保留 leading system message 与当前在途 `userMessage` 的已水合附件（若最后一条 user message 匹配 `activeHydration.stripped`，替换为 `activeHydration.full`）；
        - 同步更新 `agent.state.messages` 并返回 `{ context: { ...request.context, messages: nextMessages } }` 原地替换本次及后续请求上下文。
   - 容错：预检异常仅记 warn 并返回 `undefined`，绝不阻断正常对话。
2. **`isContextOverflow` 响应式自愈（`TurnRunner`）**：
   - 引入 `@earendil-works/pi-ai` 导出的 `isContextOverflow(message, contextWindow)`。
   - 常量：`MAX_OVERFLOW_RECOVERIES = 2`。
   - **区分三类溢出**：
     - **Case 2 静默溢出**（`stopReason === "stop"` 且 `isContextOverflow(msg, contextWindow)` 为 true）：回复已完整返回给用户，不中断、不重试；置位 `silentOverflowDetected = true`，在 `applyTurnEnd` 阶段通过 `compactContext("overflow")` 强制压缩以保护下一轮。
     - **Case 1 错误溢出**（`stopReason === "error"`）& **Case 3 零输出截断**（`stopReason === "length" && msg.usage.output === 0`）且 `isContextOverflow(msg, contextWindow)` 为 true：可恢复溢出，进入自动自愈路径。
   - **事件流缓冲抑制与 `turn/retried` 兜底（D2 方案 A）**：
     - 在 `TurnRunner` 的事件桥接器中维护本轮尝试状态：
       - `attemptIndex`（`0..MAX_OVERFLOW_RECOVERIES`）：`attemptIndex > 0` 时抑制内层 `agent.continue()` 发出的重复 `agent_start`（外层只发一次 `agent_start` 和一次 `agent_end`）。
       - 对 `message_start`（仅 `role === "assistant"`）：暂存为 `bufferedStart`；一旦收到 `message_update` 或非可恢复溢出的 `message_end`，先立刻转发 `bufferedStart` 再走正常管线（对正常流式 0 延迟影响）。
       - 若收到可恢复溢出的 `message_end` 且 `attemptIndex < MAX_OVERFLOW_RECOVERIES && !this.closing && !aborted`：
         - **纯净路径（`bufferedStart` 尚未因 `message_update` 冲刷，覆盖 HTTP 400/413 与空流报错）**：
           - 标记 `suppressedOverflow = { startEvent, endEvent, turnEndEvent?, agentEndEvent? }`，暂不持久化 `assistant/message` 与 `turn/end`，暂不转发给 `onEvent`；
           - 待 `agent.prompt()` / `agent.continue()` 返回后，记录 `tokensBefore`，调用 `compactContext("overflow")`；
           - **防死循环缩容守卫**：检查是否真正写入了新的 `compaction/applied` 且压缩后估算 token 严格小于 `tokensBefore`（或 `deriveMessages` 长度严格缩短且最后消息可继续）；
           - 若缩容成功且未 `closing`/未 `aborted`：`syncBufferFromLog()`（恢复仍在 tail 中的在途附件水合），`attemptIndex++`，调用 `agent.continue()` 续跑；
           - 若无法继续缩容（无进展）或压缩异常：立刻按原序将 `suppressedOverflow` 内的 `startEvent` / `endEvent` / `turnEndEvent` / `agentEndEvent` 补写 `eventLog` 并转发 `onEvent`，让用户看到原始 provider 错误。
         - **降级路径（极少数 provider 先流出了 `message_update` 再以 overflow 报错）**：
           - 正常落盘 `assistant/message(error)`（记录 `failedSeq`）与 `turn/end(error)`；
           - 尝试 `compactContext("overflow")`；若缩容成功，追加 `turn/retried { abandonedSeqs: [failedSeq] }` + `turn/start {}`，`syncBufferFromLog()` 并 `agent.continue()`（由 `ChatWireProjector` / `entry-reducer` 的 `turn_retried` 清除旧错误气泡）。
     - **用户主动 abort 竞态保护**：`TurnRunner.abort()` 置 `aborted = true`（每轮 `beginTurn` 复位），若在压缩期间用户点击停止，立即中止恢复并补落 `turn/end { reason: "aborted" }`。

### 2.4 全局工具输出截断守卫 + `read_file` 分页 + `run_command` Head+Tail + `fold.ts` 修复

1. **全局工具输出守卫（`packages/core/src/services/session/tool-output-guard.ts`）**：
   - 挂载点：[agent-construction.ts](file:///Users/mengru/workspace/spherse-workspace/.worktrees/compaction-overflow-guard-01/packages/core/src/bridge/agent-construction.ts) `wireToolHooks` 的 `agent.afterToolCall`（先执行输出守卫拿到最终 `result`，再异步通知 `agent/tool/after` 观察者，并返回 `{ content }` 给 `pi-agent-core`；**不覆盖 `details`**，保障 `CommandCard` / `RenderCard` / `ImageCard` 不受影响）。
   - 预算与切分：
     - `DEFAULT_MAX_TOOL_OUTPUT_CHARS = 32_000`；
     - 多 block 场景汇总全部 `{ type: "text" }` 字符数；未超上限直接返回 `undefined`（零拷贝零 I/O）；
     - 超上限时保留 **30% Head + 70% Tail**（优先按 `\n` 行边界切分；单行超长时按 UTF-16 安全码点边界切分，避免拆断代理对），保证最终文本长度严格 ≤ `maxChars`（含 banner 在内）；保留原数组中的 `{ type: "image" }` 块。
   - 落盘临时文件（Node & Browser OPFS 通用）：
     - 除 `read_file`（磁盘已有原文件）外，超限工具的完整文本通过 `project.fsPort` 异步写入 `.spherse/tmp/tool-outputs/{safeSessionId}/{safeToolCallId}.txt`；
     - `sanitizeSegment` 仅允许 `[a-zA-Z0-9_-]`，限长 64，空串回退随机 ID，再经 `toProjectRelativePath(projectRoot, rel)` 二次校验；
     - 写入失败仅记 warn，自动降级为纯 Head + Tail 提示，绝不令工具调用失败。
   - 安全策略与导出排除：
     - `path-category.ts` 新增 `toolOutputs: ".spherse/tmp/tool-outputs/**"`（置于 `spherseOther` 之前）；
     - `access-policy.ts`：`toolOutputs` 仅加入 `LLM_READ`（`LLM_WRITE` / `LLM_TRANSFER_DEST` / `LLM_MOVE_SOURCE` / `SRV_READ` / `SRV_WRITE` 均不含）；
     - `project-zip.ts`：新增 `TEMP_DIR_RE = /^\.spherse\/tmp(?:\/|$)/i`，在 `full` 与 `template` 两种导出中均跳过 `.spherse/tmp/**`。
   - 临时文件清理：
     - `SessionsService.delete` 删除会话时 best-effort 删除 `.spherse/tmp/tool-outputs/{safeSessionId}`；
     - `SessionsService` 构造时后台（fire-and-forget）惰性清理 `.spherse/tmp/tool-outputs/` 中 `mtime` 超过 24h 的陈旧文件及空子目录（异常仅 warn）。
2. **`run_command` Head + Tail 滚动缓冲（`packages/core/src/node/run-command/tool.ts`）**：
   - 抽取纯逻辑 `HeadTailStreamBuffer`（`maxChars = 100 * 1024`，`headChars = Math.floor(maxChars * 0.3)`，`tailChars = maxChars - headChars`）：
     - 未超上限前原样追加；
     - 一旦超上限立即置 `truncated = true`（顺带修复既有「末 chunk 截断未置 `truncated`」的 bug），固定前 30KB，滚动保留最新 70KB，输出时拼入 `\n... [N chars omitted] ...\n`；
   - `details.stdout` / `details.stderr` 与 `content` 均天然保留命令尾部报错与退出摘要，随后 `content` 再经 `afterToolCall` 全局守卫压缩至 32KB 并落盘完整输出供回查。
3. **`read_file` 分页（`packages/core/src/plugins/fs/tools/read-file.ts`）**：
   - 参数新增可选 `offset?: number`（1-based 起始行，integer >= 1，默认 1）与 `limit?: number`（最大行数，integer >= 1）。
   - 默认单页上限：`DEFAULT_READ_MAX_LINES = 2_000`、`DEFAULT_READ_MAX_CHARS = 32_000`。
   - 行为：
     - 未传 `offset` 与 `limit` 且文件满足 `lines <= 2000 && chars <= 32000`：保持原样返回纯文本与 `{ path, size }`（100% 兼容既有单测与 `edit_file` 精确复制）；
     - 显式传 `offset`/`limit` 或文件超单页上限：按 1-based 行切片（受 `limit` 与字符上限双重约束，单行超长时至少返回该行首部确保前进），追加清晰分页元信息尾注（含起止行、总行数、文件大小及下一页 `offset`/`limit` 提示）；`offset > totalLines` 时返回明确越界提示；
     - 更新 `description` 说明 `offset` / `limit` 分页用法。
4. **`fold.ts` 1970 时间戳修复（双保险）**：
   - `packages/core/src/services/sessions/fold.ts`：`scanRestarts` 记录 `eventTime: event.time`，合成 digest 消息设置 `timestamp: restart.compaction.eventTime`（不再硬编码 `0`）。
   - `packages/core/src/plugins/time-perception/time-perception.ts`：`injectTimePrefix` 对 `isDigestMessage(msg as Message)` 直接跳过，确保 `<compaction-digest>` 永不被注入单点 `<time>` 前缀。

---

## 3. 测试与验证计划

1. **纯逻辑单测（优先覆盖不变量与边界）**：
   - `utils/token-estimate.test.ts`：`extractLastUsageTotalTokens` 跳过 error/aborted/totalTokens<=0；`estimateTokens` 计入活动 `image`（忽略空 data）与 `toolCall.name`；`estimateToolsTokens` 估算与缓存；`readCurrentTokens` 尾部增量计算；`readCurrentTokensFromEntries` 跳过压缩前过期 usage。
   - `plugins/compaction/compaction.test.ts` & `transform.test.ts` & `plugin.test.ts`：
     - 0.75–0.90 维持原 20/40 策略；`> 0.90` 与 `force: true` 解除轮次否决，少轮大上下文成功压缩；
     - 单 user prompt + 多轮工具循环按原子单元切分，绝不拆散 `toolCall`/`toolResult` 对且不清空 tail；
     - 极端单轮大 toolResult 在 `force: true` 下折叠入 digest；退化态（仅 digest / 仅单条 user）返回 `shouldCompact: false` 防死循环；
     - 高压/强制模式摘要输入受限于裁剪后的待折叠前缀，失败回退机械摘要。
   - `services/sessions/fold.test.ts` & `plugins/time-perception/time-perception-plugin.test.ts`：
     - digest 使用 `compaction/applied` 的 `event.time`（非 `0`）；
     - `injectTimePrefix` 跳过 `<compaction-digest>`（即使历史事件 `time === 0` 也不输出 1970）。
   - `services/session/tool-output-guard.test.ts`（新增）：
     - 未超限透传返回 `undefined`；超限按行边界 30% Head + 70% Tail 截断且长度严格 ≤ `maxChars`；单超长行不拆断代理对；保留图片 block；
     - 非 `read_file` 落盘 `.spherse/tmp/tool-outputs/{session}/{id}.txt` 且可被 `read_file` 分页读回；`read_file` 不重复落盘；写盘失败优雅降级；路径注入清洗安全；
     - `cleanupSessionToolOutputs` 与 `pruneStaleToolOutputs` 清理语义。
   - `plugins/tools/read-file.test.ts`：小文件原样向后兼容；显式 `offset`/`limit` 分页（1-based）；大文件自动分页截断与下一页提示；单行超长截断；`offset` 越界提示。
   - `node/run-command/run-command.test.ts`：超大输出保留 Head + Tail（尾部报错不丢）且末 chunk 截断正确置位 `truncated`。
   - `services/access/access-policy.test.ts` & `store/project-zip.test.ts`：`toolOutputs` 仅 `LLM_READ` 允许、写/移/server 均拒；`project-zip` 的 `full`/`template` 均排除 `.spherse/tmp/**`。
   - `host/session-runner.test.ts`（或专用 `overflow-recovery.test.ts`）：
     - Pre-turn（首轮发送前 + 多步工具循环内后续请求前）触发 `prepareRequest` 预检压缩并原地替换上下文（保留当轮附件水合）；
     - Reactive `isContextOverflow`：HTTP 400/413 错误溢出自动抑制错误事件、执行紧急压缩并 `agent.continue()` 成功回复（`SessionEventLog` 零错误消息污染、前端事件流仅 1 次 `agent_start`/`agent_end`）；
     - 连续溢出达到 `MAX_OVERFLOW_RECOVERIES` 或无缩容进展时中止重试并透出原错误；
     - 静默溢出（`stopReason: "stop"` + `input > contextWindow`）保留回复并在 turn 末强制压缩；
     - 已流出 `message_update` 后报错降级走 `turn/retried`；压缩期间用户 `abort` 干净结算；
     - 全局工具输出守卫集成验证（内置工具 + MCP 工具超限均在 `afterToolCall` 被拦截并保留 `details`）。
2. **全量验证**：
   - `npm run verify`（含 lint、check:deps、test:scripts、build、typecheck、全包单测、check:i18n、check:docs）全绿。

---

## 4. 设计评审修订（已全部合入实现约束）

经独立 Design Reviewer 对照源码与 `pi-agent-core` / `pi-ai` 1.8.0 内部实现逐项核查，补齐以下关键约束（全部落入实现与单测）：

- **C1（防止 `anchorIndex === 0` 静默丢消息）**：当 `isDigestMessage(messages[0])` 时，要求至少折叠 1 条非 digest 消息（`anchorIndex >= 1`，高压扫描下界为 `unit 2` 而非 `unit 1`）；且退化守卫扩展覆盖 `[<compaction-digest>, single user]` 返回 `shouldCompact: false`。
- **C2（失败/中止轮不触发 `post-turn` 压缩，保护 `retryLastTurn`）**：`maybeCompactLog` 在 `mode === "post-turn"` 时若末条派生消息为 `stopReason === "error" | "aborted"` 的助手消息则直接跳过，保持 `agent/turn/after` 派发语义不变，同时确保用户点击 Retry 时 `lastRetryableEvent()` 与 `withdrawLastTurn()` 正常工作；后续 Retry 或新消息时由 `prepareRequest` 预检与响应式自愈接管。
- **C3（纯净/降级双路径统一抑制 `agent_end` 与 `turn/end`，防 `RunSnapshot` 污染与重复 `turn/end`）**：
  - 纯净路径与降级路径在恢复结算前均不追加 `turn/end`、不转发 `agent_end`；
  - 降级路径（已流出 `message_update` 后报错）在规划压缩前忽略 `failedSeq`（不让失败消息占掉 `lastUnit` 导致折叠用户 prompt），压缩成功后仅追加 `turn/retried { abandonedSeqs: [failedSeq] }`（不写多余 `turn/end` 与 `turn/start`，原 `turn/start` 保持打开），随后 `syncBufferFromLog()` + `agent.continue()`；
  - 恢复期间若被 `abort()` 中断，在 `!eventLog.hasWriteError` 守卫下仅补写单次 `turn/end { reason: "aborted" }`；放弃恢复时按事件逐条走完整 `dispatchDelta` 管线补放（满足 **M1** 保证 `ChatWireProjector` 的 `messageId`/`seq` 与 `RunSnapshot` 一致）。
- **C4（`prepareRequest` 保留 `declareToolChanges` 动态工具增量 & 过滤全部 `system` 消息）**：
  - `prepareRequest` 重建 `nextMessages` 时使用 `@earendil-works/pi-ai` 的 `getCurrentSystemMessage(request.context.messages)` 折叠全部 `system` 消息为单条前置 system 消息，不丢失 `declareToolChanges` 注入的 `toolsAdded`/`toolsRemoved`；
  - `readCurrentTokensFromEntries` 过滤掉 `liveMessages` 中全部 `role === "system"` 消息，并通过对象引用反向查找（附安全回退）定位有效 `usage` 对应位置，不假设下标一一对齐。
- **C5（`tailBudget` 扣除固定开销并支持估算偏低时的递进缩容）**：
  - `availableBudget = Math.max(0, contextWindow - systemPromptTokens - toolSchemaTokens)`，`tailBudget = Math.min(Math.floor(contextWindow * targetTailRatio), Math.floor(availableBudget * 0.5))`；
  - 在 `force: true` 或实际 `currentTokens > contextWindow * hardLimitRatio` 而估算 `totalEstimatedUnits <= tailBudget` 时，按估算总量的比例上限强制折叠（并随重试次数 `attemptIndex` 递进收紧 `targetTailRatio: 0.3 → 0.15 → 0`），且与常规切分取 `Math.max` 防退步。
- **I1（`abort()` 传播到恢复期间的 `summarize()`）**：`CompactionRequest` 增 `readonly signal?: AbortSignal`，`TurnRunner` 为恢复流程建 `AbortController` 并在 `abort()` 时取消，透传到 `maybeCompactLog` → `summarizeForCompaction` → `turn.summarize`。
- **I2（`sendMessage` 与 `retryLastTurn` 统一共享恢复循环与全数组附件水合恢复）**：`sendMessage` 构造 `createAttachmentSanitizer(attachments, { full: userMessage, stripped: sanitizedUserMessage })`；`prepareRequest` 与恢复 `syncBufferFromLog()` 对整个 `nextMessages` 数组按引用替换 `stripped → full`（覆盖工具循环中间轮）；`retryLastTurn` 共用 `runWithOverflowRecovery`。
- **I3（不动 `SessionsService.inject`、OPFS 清理安全）**：启动陈旧临时文件清理放在 `ProjectService`（随 `close()` 停止），单会话删除清理经 `AgentStore`（已持有 `fsPort`）完成，`SessionsService.inject` 维持 `["agents", "models"]`；`pruneStaleToolOutputs` 仅依据文件 `mtime > 0` 判断过期，遇 `isMissingFileError` 静默跳过不打 warn。
- **I4（`read_file` 预留 footer 空间防双重截断 & `NodeFsPort` 落盘前 `mkdirp`）**：`read_file` 保证 `slice + footer <= DEFAULT_READ_MAX_CHARS`；`tool-output-guard` 写盘前始终 `await fsPort.mkdirp(dir)`。
- **I5（`.spherse/tmp` 目录本身受控）**：`path-category.ts` 将 `.spherse/tmp` 与 `.spherse/tmp/tool-outputs/**` 均纳入 `toolOutputs`（或独立排除出 `LLM_MOVE_SOURCE` / `LLM_WRITE` / `LLM_TRANSFER_DEST` / `SRV_*`）。
- **M2–M6 & Minor**：
  - **M2**：Case 2 静默溢出在 `applyTurnEnd` 中先执行 `compactContext("overflow")` + `syncBufferFromLog()` 再调 `finishTurn()`，避免双次摘要。
  - **M3**：`summarize` 裁剪除单条上限外补齐基于可用窗口的总字符预算（且 `createSummarizer` 可在摘要请求中省略 `tools`？经核查 `bridge/summarize.test.ts` 可能断言 `tools`，先检查测试再决定，若需保留 `tools` 则总字符预算扣除 `toolSchemaTokens`）。
  - **M4**：`afterToolCall` 输出守卫外层 `try/catch` 永不抛错；超长 `toolCallId` 附加短后缀防碰撞；极小 `maxChars` 时硬截断保 `length <= maxChars`；使用 `nanoid` 保持 browser-safe。
  - **M5**：`run_command` 截断后节流 `emitUpdate` 且用线性片段管理尾部，避免 O(N²) 切片与 RPC 洪泛。
  - **M6**：`read_file` 正确处理尾部 `\n`、`\r\n`、空文件（0 行）与单行超长文件提示。
  - **Minor**：同步调整既有 `compaction.test.ts` / `transform.test.ts` 中用 100k tokens 测试常规轮次保护的用例水位，并新增 `> 0.90` 破死锁用例；保持 `computeSessionStatus` 签名兼容并新增 `computeSessionStatusFromEntries`；`CompactionMode`/`CompactionRequest` 不额外暴露到 `index.ts` 快照；`estimateToolsTokens` 的 `JSON.stringify` 包裹 `try/catch`；严格遵循 `no-explicit-any` 与不添加多余注释。
