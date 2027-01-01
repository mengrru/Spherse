# `read_file` 图片按需加载与统一两轮附件链路 Design Doc

> 基于 PR #287（`feat/composer-file-attachments-8f3c`）单开 PR 实现。已采纳 `Design Doc Reviewer` 评审意见（C1–C3、I1–I5、M1–M5、m1–m3）。

## 1. 背景与目标

当前 Spherse 的聊天附件存在两套不一致的链路：
- **通用文件附件（两轮）**：用户上传落盘 `.spherse/attachments/` → `UserMessage` 仅携带路径标注 `[Attached file: ...]` → 发给 LLM → LLM 自主调用 `read_file` / `ocr_document` / `run_command` 等工具按需读取。
- **图片附件（一轮特判）**：用户上传压缩落盘 `.spherse/attachments/` → `ImageAttachmentProcessor` 在首轮立刻读盘并 base64 内联进 `UserMessage.content` → 落盘与 WS 广播前由 `AttachmentSanitizer` 剥离、`retryLastTurn` 再回填；与此同时，`read_file` 明确拒绝读取图片文件，导致 LLM **无法自主查看项目内的任意图片**（如生图产物 `.spherse/generated-images/`、设计稿、截图等），且纯文本模型（如 DeepSeek）收到首轮像素后会被底层静默丢弃。

此外，MCP 工具结果返回的 `ImageContent` 当前也未经剥离，且 `dispatchDelta` 先 `log` 后 `sanitize`，存在 base64 泄漏进日志、JSONL、WS 与后续轮次上下文的风险。

### 目标
1. **`read_file` 支持按需读取项目内图片**：视觉模型可读取项目内任意合规光栅图片（PNG/JPEG/WebP，≤5 MiB，与 `ALLOWED_ATTACHMENT_IMAGE_MIMES` 及三大视觉 API 对齐），不再局限于 Composer 上传；非视觉模型（如 DeepSeek）返回清晰、条件化的文本引导（`render_card` / `ocr_document`，绝不推荐外发隐私的 `image_search`）。
2. **图片附件全面统一为两轮链路**：取消首轮向 `UserMessage` 自动塞入 base64 像素，与通用文件附件保持完全一致的「路径标注 → LLM 按需调用工具」链路。
3. **`toolResult` 图片像素生命周期管理（方案 A）**：
   - **日志、落盘 JSONL 与 WS 广播**：`dispatchDelta` 改为**先 `sanitize` 再 `log` / `persist` / `sink`**，在全事件（含 `tool_execution_update`、`tool_execution_end`、`message_start/update/end`、`turn_end.toolResults`、`agent_end`）中立即将 `image` block 替换为轻量文本占位，确保 base64 永不进日志、永不落盘、永不进 WS。
   - **当前 turn 内内存上下文**：保留像素，支撑同一 turn 内连续读多张图并对比推理；turn 内若触发 `pre-turn` compaction，对保留在 tail 中的本 turn `toolResult` 回填完整像素，避免模型刚读完图就失明。
   - **turn 结束（`applyTurnEnd` 前 + `settleTurn` 幂等兜底）**：将内存 `agent.state.messages` 中所有含 `image` block 的 `toolResult` 退化为文本占位（含全量兜底扫描，不依赖单次事件缓存），确保 `finishTurn` token 估算与后续轮次零像素残留。

---

## 2. 底层多模态工具结果兼容性核查

已核查 `@earendil-works/pi-ai` 四个主流 API 适配器对 `ToolResultMessage.content` 中 `ImageContent` 的原生支持：
- **OpenAI Chat Completions**（`openai-completions.js`）：`model.input.includes("image")` 时自动在 `role: "tool"` 后追加含 `image_url` 的 `user` 消息（含 `requiresAssistantAfterToolResult` 兼容）；非视觉模型自动忽略图片块。
- **OpenAI Responses**（`openai-responses-shared.js`）：`convertToolResultOutput` 原生支持多模态输出。
- **Anthropic Messages**（`anthropic-messages.js`）：原生支持在 `tool_result.content` 中携带 `image` block。
- **Google Gemini**（`google-shared.js`）：Gemini 3+ 原生支持 `functionResponse.parts` 携带 `inlineData`，Gemini < 3 自动追加图片 `user` 轮次。

`guardToolResult`（`packages/core/src/services/session/tool-output-guard.ts`）仅统计并截断 `text` block，天然透传 `image` block，不会误伤图片内容。

---

## 3. 核心设计

### 3.1 `SessionScope` 暴露当前活跃 turn 模型视觉能力

修改 `packages/core/src/services/session/events.ts`、`assembly.ts`、`turn-runner.ts`、`session-runner.ts` 与 `services/access/file-tool-deps.ts`：
1. `SessionScope` 新增 `supportsImageInput(): boolean`，在 `createSessionScope` 内通过 `ScopedSession.bindModel(getModel)` 延迟绑定（与 `resolveToolNames` 同构）。
2. `TurnRunner` 维护 `activeTurnModel`：在 `sendMessage` / `retryLastTurn` 的 `prepareTurn()` 完成后锁定当前 `agent.state.model`，在 `prepareRequest(request)` 中同步为 `request.model`，在 `settleTurn()` 清空；`SessionRunner.open()` 与 `applyReload()` 均绑定 `scoped.bindModel(() => this.turns.activeModel() ?? this.agent.state.model)`。由此杜绝 turn 进行中外部调用 `applyDefaultModel` 导致的模型错配。
3. `FileToolDeps` 新增可选字段 `readonly supportsImageInput?: () => boolean`（`fsPlugin` 透传 `() => scope.supportsImageInput()`；独立单测未传时默认 `() => true`）。

### 3.2 `read_file` 开启图片读取（`packages/core/src/plugins/fs/tools/read-file.ts`）

- 常量与格式对齐：
  - `MAX_READ_IMAGE_BYTES = 5 * 1024 * 1024`（5 MiB，对齐 `MAX_ATTACHMENT_BYTES` 与 Anthropic 单图上限）。
  - `VISION_IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp"])` 与 `VISION_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"])`（与 `ALLOWED_ATTACHMENT_IMAGE_MIMES` 对齐，规避 Gemini 拒收 `image/gif`、OpenAI 不支持动态 GIF 及纯文本以 `GIF89a` 开头的 ASCII 误判）。
  - `.svg` 作为 UTF-8 文本继续按文本 XML 读取；`.gif` / `.ico` / `.bmp` / `.tif` / `.tiff` 等走既有二进制 + `render_card` / `ocr_document` 引导。
- 执行流程：
  1. `rel = toRel(params.path)` + `policy.assertRead(rel)`（不放宽任何既有访问策略）。
  2. `try { stat = await fsPort.stat(rel) } catch { return not-found / unreadable error }`：
     - `!stat || !stat.isFile` → 返回 `Error: file not found at ${params.path}`。
     - 若扩展名属于 `VISION_IMAGE_EXTENSIONS`：
       - `stat.size === 0` → 返回错误 `Error: \`${params.path}\` is an empty image file (0 B).`。
       - `stat.size > MAX_READ_IMAGE_BYTES` → 读盘前提前拒绝，返回体积超限错误与条件化的 `render_card` / `ocr_document` 引导。
  3. `try { buf = await fsPort.readBinaryFile(rel) } catch { return file not found }`：
     - 对扩展名属于 `VISION_IMAGE_EXTENSIONS` 或 `isBinaryBuffer(buf)` 为真的文件，执行魔数嗅探 `const sniffed = sniffImageMime(buf)` 且要求 `sniffed !== null && VISION_IMAGE_MIMES.has(sniffed)`：
       - 复核 `buf.byteLength > MAX_READ_IMAGE_BYTES`（兜底无扩展名大图）。
       - 检查 `deps.supportsImageInput ? deps.supportsImageInput() : true`：
         - **不支持视觉**：不返回 `image` block，返回条件化文本提示（`"Cannot visually inspect \`${params.path}\` (${sniffed}, ${formatSize(buf.byteLength)}): the current model does not support image input. To display this image to the user, call \`render_card\` (if available) with \`file_path: \"${params.path}\"\`. If the \`ocr_document\` tool is available, you can use it to extract text from this image."`），不推荐 `image_search`；`details: { path: params.path, binary: true, image: true, mimeType: sniffed, size: buf.byteLength, visionUnsupported: true }`。
         - **支持视觉**：返回：
           ```ts
           {
             content: [
               {
                 type: "text",
                 text: `Loaded image \`${params.path}\` (${sniffed}, ${formatSize(buf.byteLength)}).`,
               },
               {
                 type: "image",
                 data: bytesToBase64(buf),
                 mimeType: sniffed,
               },
             ],
             details: {
               path: params.path,
               image: true,
               mimeType: sniffed,
               size: buf.byteLength,
             },
           }
           ```
           `offset` / `limit` 对图片忽略。
     - 若未命中合法 PNG/JPEG/WebP 魔数但扩展名属于 `VISION_IMAGE_EXTENSIONS`：返回损坏/伪造图片错误（不将伪装 `.png` 作为文本返回）。
     - 其余二进制（`isBinaryBuffer(buf)`）：保持现有提示 + `ocr_document` 引导。
     - UTF-8 文本：保持现有分页读取不变。

### 3.3 图片附件统一改为两轮

1. **`ImageAttachmentProcessor`（`services/session/attachments/image-processor.ts`）**：
   - 不再读取二进制与编码 base64；
   - 校验 `toProjectRelativePath` + `isAttachmentFileRelPath` + 文件扩展名属于 `png`/`jpg`/`jpeg`/`webp`（零 I/O 拦截 `.pdf` 等明显伪造 `type: "image"`）+ `fsPort.stat(rel)`（存在、为普通文件、`0 < stat.size <= MAX_ATTACHMENT_BYTES`），返回 `[]`。
   - 写盘安全性继续由 `ProjectService.saveAttachment` 魔数校验保障，读图安全性由 `read_file` 魔数校验保障。
2. **`attachmentContextProjector`（`plugins/attachments/projector.ts`）**：
   - `NormalizedAttachmentEntry` 增补可选 `width?: number`、`height?: number`（均要求正有限整数）；
   - `type === "image"`：按存在字段格式化 `[Attached image: ${path} (${metaParts.join(", ")})]`（`width` 与 `height` 同时存在时拼 `${width}x${height}`，有 `size` 时拼 `${formatSize(size)}`；均缺省时保持 `[Attached image: ${path}]`）；
   - `toolResult` 消息：fast-path 过滤空 `data` 的 `image` block（无空图块时不拷贝对象），保留本 turn 有效 `image` block。
3. **`TurnRunner`（`services/session/turn-runner.ts`）**：
   - 当 `userMessage` 不含内联 `image` block（内置 `image` / `file` 均如此）时，直接复用同一规范化对象写入 `eventLog` 与 `agent.prompt`，不制造冗余对象副本、不触发 `activeHydration`；
   - 保留 `hydrateUserMessageAttachments` / `activeHydration` 仅用于兼容可能返回内联 `image` block 的外部自定义 `AttachmentProcessor`。

### 3.4 `dispatchDelta` 顺序修正与 `TurnMediaSanitizer`（`toolResult` 全生命周期剥离）

1. **`packages/core/src/bridge/delta-pipeline.ts`**：
   - 调整阶段顺序为：`const next = stages.sanitize(event)` → `stages.log(next)` → `stages.persist(next)` → `sink(next)`。彻底消除生产日志序列化数 MB base64 与泄漏 base64 片段的问题。
2. **统一 `TurnMediaSanitizer`（`packages/core/src/services/session/attachments/sanitizer.ts`）**：
   - 每次 `sendMessage` 与 `retryLastTurn` **无条件创建**（覆盖无附件 turn 的 `read_file` 读图与 MCP 图片结果）。
   - 工具结果图片替换规则（`stripToolResultImages`）：
     - 校验 `content` 为数组且含 `{ type: "image" }`；
     - 对 `toolName === "read_file"` 使用占位：`[Image pixels omitted from history. Call \`read_file\` again if you need to inspect the image.]`；
     - 对其他工具使用占位：`[Image pixels omitted from history (${mimeType}).]`（缺失 `mimeType` 兜底 `"image"`）；
     - 若前一个保留块是非空 `text` 且不以空白结尾，占位文案前补 `\n`（兼容前端 `extractMessageText` 的 `join("")`，避免句点与 `[` 粘连）。
   - `transform(event)` 覆盖全部可能携带 `image` block 的事件：
     - `tool_execution_update`：若 `partialResult` 为对象且 `Array.isArray(partialResult.content)` 含图，浅拷贝剥离；
     - `tool_execution_end`：若 `result` 为对象且 `Array.isArray(result.content)` 含图，浅拷贝剥离；
     - `message_start` / `message_update` / `message_end`：处理 `fullUserMsg` 与 `role === "toolResult"`（缓存 `full → stripped` 与 `stripped → full` 双向映射）；
     - `turn_end`：**同时处理 `event.message` 与 `event.toolResults` 数组**；
     - `agent_end`：映射 `event.messages` 中全部 `fullUserMsg` 与含图 `toolResult`。
   - `finalize(messages)`（幂等）：
     - 除查 `fullToStripped` 映射替换外，对任意未命中缓存但 `role === "toolResult"` 且含 `image` block 的消息现场剥离；
     - 在 `executeWithRecovery` 的 `applyTurnEnd` **之前**调用一次（使 `finishTurn` / post-turn compaction 不虚计已结束 turn 的图片 token），并在 `finally { settleTurn }` 中再次幂等调用（覆盖报错与 abort 路径）。
   - **Turn 内 `pre-turn` vs `overflow` compaction 分治**：
     - `prepareRequest`（`pre-turn` compaction）调 `syncBufferFromEntries(entries, { hydrate: true, hydrateToolResults: true })`，利用 `sanitizer.hydrateToolResult(msg)` 对压缩后仍保留在 tail 中的本 turn `toolResult` 回填像素，防止刚读完图即失明；
     - `executeWithRecovery`（`overflow` recovery compaction）调 `syncBufferFromEntries(entriesAfter, { hydrate: true })`（不回填 `toolResult`），防止大图引发二次溢出。
   - **Compaction 纵深防御**（`plugins/compaction/transform.ts`）：`capMessageForSummary` 将历史 JSONL 中可能残留的旧 MCP `image` block 替换为文本占位。

---

## 4. 影响面、边界与已知限制

- **无协议/前端破坏性变更**：`@spherse/contracts`、`@spherse/server`、`@spherse/browser`、`@spherse/desktop`、`@spherse/app` 均无需变更协议或组件。
- **未启用 `read_file` 或 `deniedPaths` 拦截 `.spherse` 的 Agent**：统一两轮后，此类 Agent 无法读取聊天图片附件（与通用文件附件策略完全对称）；所有默认/预设 Agent 均启用 `read_file`。
- **自定义 OpenAI-compatible Provider**：当前 `catalog.ts` 将自定义 Provider 模型固定标为 `input: ["text"]`（`pi-ai` 底层本身也以此为准），因此自建视觉模型在 `read_file` 中会显式提示当前模型不支持视觉输入（既有能力边界）。
- **Debug / Observer 边界**：`getTurnContext()` 在 turn 进行中返回内存实时上下文（可能含本 turn 已加载图），turn 结束后即零 base64；`agent/tool/after` 在 `tool_execution_end` 之前触发（属插件观测面）。
- **受影响既有测试与辅助函数**：`plugins/helpers.ts`（`fakeScope`）、`host/sessions-helpers.ts`（`stubModels`）、`bridge/stream.test.ts`、`plugins/tools/read-file.test.ts`、`services/session/attachments/image-processor.test.ts`、`plugins/attachments/attachments-plugin.test.ts`、`host/session-attachments.test.ts`、`host/overflow-recovery.test.ts`。

---

## 5. 测试计划

1. **`read_file` 单测**（`read-file.test.ts`）：视觉模型读 PNG/JPEG/WebP（含 `.spherse/attachments/`、普通项目路径、无扩展名魔数识别）返回 `[TextContent, ImageContent]` 且忽略 `offset`/`limit`；非视觉模型返回 `visionUnsupported: true` 且仅给条件化 `render_card`/`ocr_document` 提示（不含 `image_search`）；>5 MiB 图片在 `stat` 阶段提前拒绝；0 字节/伪造 `.png` 拒绝；`GIF89a` 开头的 `.txt` 正常按文本读取；`.svg` 正常按文本 XML 读取；`deniedPaths` 与 `stat` 异常安全拦截。
2. **统一两轮附件、`TurnMediaSanitizer` 与 `dispatchDelta` 集成测试**（`attachments-plugin.test.ts`、`session-attachments.test.ts`、`overflow-recovery.test.ts`、`stream.test.ts`、`image-processor.test.ts`）：
   - 发送图片附件首轮不向 LLM 塞入 base64，仅注入 `[Attached image: ...]`（含可选尺寸/体积）；
   - 同 turn 内 LLM 调 `read_file` 读取多张图：本 turn 后续 LLM 调用可见全部已读图片像素；全链路 `onEvent`（含 `tool_execution_end`、`message_end`、`turn_end.toolResults`、`agent_end`）、logger 与 `SessionEventLog` 全程零 base64；
   - turn 内触发 `pre-turn` compaction 时，保留在 tail 中的本 turn `read_file` 图片仍可被 LLM 看到；
   - turn 结束（正常/报错/abort）后 `getTurnContext()` 与下一轮发往 LLM 的消息及 `restoreSession` 恢复结果均为文本占位（零 `image` block）；
   - 模拟 MCP 工具返回 `ImageContent` 与自定义 `AttachmentProcessor` 返回内联图均能正确剥离与退化；
   - `applyDefaultModel` 在 turn 中切换模型不影响本 turn 已锁定的 `supportsImageInput()`，下一 turn 动态生效。
