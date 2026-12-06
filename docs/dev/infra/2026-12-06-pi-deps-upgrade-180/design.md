# 升级 pi-agent-core 与 pi-ai 至 1.8.0

## 背景

Spherse 的 agent 运行时依赖两个上游包，固定在 `packages/core/package.json`：

| 包 | 升级前 | 升级后 |
|---|---|---|
| `@earendil-works/pi-ai` | `1.3.0` | `1.8.0` |
| `@earendil-works/pi-agent-core` | `1.3.0` | `1.8.0` |

- 上游最新稳定版为 `1.8.0`（2026-12-03 发布），跨度：1.3.0 → 1.4.0 → 1.5.x → 1.6.x → 1.7.0 → 1.8.0。
- `pi-agent-core@1.8.0` 强依赖 `pi-ai@1.8.0`，两者同步升级以保持依赖树单份。
- 下游包（`contracts` / `rpc` / `server` / `app` / `desktop` / `browser` / `web`）不直接依赖 `@earendil-works/pi-*`，仅通过 `@spherse/core` 消费 re-export 的消息/内容类型。

## 上游变更影响分析（仅列与 Spherse 有交集者）

| 变更 | 影响 | 处置 |
|---|---|---|
| **[1.5.0] 工具校验与类型切至 `@earendil-works/pi-schema`，移除 `typebox` 依赖** | `AgentTool<TParameters extends object = object, TDetails = any>` 的参数推导改为 `pi-schema` 的 `Static<TParameters>`（仅识别 `pi-schema` builder 与 `typebox@1.x` 的 `~kind`），不再识别 Spherse 使用的 `@sinclair/typebox@0.34.0`（`[Kind]` symbol）——`packages/core` 全部 24 个工具的 `execute` `params` 退化为 `unknown`；同时未传泛型的 `AgentTool` 默认参数从兼容任意工具收窄为 `object`（`params: unknown`），9 个异构容器文件与 `withApproval` 编译失败。运行时层面 `pi-schema` 原生支持标准 JSON Schema 校验与强转，`@sinclair/typebox@0.34.0` 与 MCP JSON Schema 均可直接运行 | 方案 A（下文） |
| **[1.7.0] `radius` 新增 7 个内置图片模型（`api: "pi-image"`）** | `ModelCatalog.getImageSupportedProviders()` 目前未做白名单过滤，直接遍历 `this.models.getProviders()`，升级后 `radius` 会以 `name: "radius"`、`envKeys: []` 泄露进图片模型选择器 | 方案 B-1 |
| **[1.8.0] OpenRouter chat 图片 API 改名 `openrouter-chat-images`，`openrouter-images` 指向 `POST /api/v1/images`**；**[1.7.0] OpenRouter 图片消费 `ImagesOptions.size`（期望 `"1K"/"2K"/"4K"`）与 `aspectRatio`** | OpenRouter 内置图片模型 60 → 68，业务代码不硬编码 API 名，仅 `generate-image.test.ts` fixture 需对齐；但 `generate_image` 工具提示词引导模型传 `"1024x1024"` / `"auto"`，若继续透传 `size` 给 OpenRouter 会由原先静默忽略变为发出非法 `image_size`/`resolution` 导致 HTTP 400 | 方案 B-2 |
| **[1.4.0] `ClientIdentity` 与 `DEFAULT_AGENT_IDENTITY`**：默认 UA 从 `pi (...)` 改为 `pi/<version> (...)`；`pi-agent-core` 默认附带 `PI_ATTRIBUTION`（向 OpenRouter / OpenCode / NVIDIA 发 `pi` 归因头） | `custom-provider-user-agent.test.ts` 两处 UA 正则失效；`constructAgent` 不指定 `identity` 时会默认向外发送 `pi` / `https://pi.dev` 归因头；自定义 provider 的 `suppressUserAgent`（`headers: { "User-Agent": null }`）仍优先覆盖 `getIdentityHeaders` | 方案 C |
| **[1.5.1 / 1.6.0] Anthropic Message Threads（按 `sessionId` 维护 `threadState`）与 per-session 资源缓存（`strict-tool-limits` / `openai-codex`）** | `createSummarizer` 复用主会话 `sessionId` 以命中 prompt cache，若不隔离 continuation 会介入/覆盖主会话的 Anthropic thread 状态；`SessionRunner` 销毁时未调 `cleanupSessionResources(sessionId)` 会残留模块级 session 缓存 | 方案 D |
| **[1.5.1] `Provider` 新增可选字段 `refreshModelsAuth`** | `withOpenaiImages` 显式委托 `Provider` 成员时未透传该字段 | 方案 B-3 |
| **[1.6.0] 多工具批次中途中止时未启动工具补发 `"Operation aborted"` 结果（#9986）** | 提升会话一致性（避免悬空 tool call）；检查现有 abort 单测是否受影响 | 验证测试回归 |
| **依赖与浏览器打包**：新增 `@earendil-works/pi-schema@1.8.0`、`@aws-sdk/credential-provider-node`；`@google/genai` 2.x → 3.x、`openai` 7.19 → 7.59 | `@aws-sdk/credential-provider-node` 仅在 lazy 的 `bedrock-converse-stream` 中，`node:*` 仍隔离在 lazy OAuth 与 CLI | `packages/browser` build + test 实测 |
| **模型目录刷新**：新增 `qwen-token-plan-individual-cn`；已启用 provider 新增 `gpt-6.2-sol/astra`、`gpt-6.1-terra`、`claude-fable-5-2`、`gemini-4-*`、`glm-5.4`、`MiniMax-M3.1-Flash`、`kimi-k3.1-pro`、`qwen4-max` 等，移除若干旧型号（含 OpenRouter 6 个已下线图片模型） | `ENABLED_PROVIDERS` 保持不变；`deepseek` 原生 provider 仍保留 `deepseek-v4-flash`，不影响 `web_search` 与 E2E；被移除的 chat 模型由 `resolveModelWithFallback` 兜底，被移除的图片模型由 `models.generateImage` 返回 `null` → `"model-not-found"` 错误卡片兜底 | 无需业务改动，PR 描述列出 |
| **增量类型字段**（`Usage.imageOutput`、`Usage.cost.totalFromProvider`、`ClassifierResult.responseId` 等） | 均为可选字段，向下兼容 | 无需改动 |

## 方案设计

### A. `AgentTool` 类型桥接（A2：显式 `TypeBoxAgentTool` + 容器 `AgentTool<any>`）

遵循 `packages/core/README.md` 依赖方向 `plugins → services ← bridge`：

1. 新增 `packages/core/src/services/session/tool-types.ts`（不通过 `index.ts` 对外导出，仅供 core 内部使用）：
   ```ts
   import type { Static, TSchema } from "@sinclair/typebox";
   import type {
     AgentTool,
     AgentToolResult,
     AgentToolUpdateCallback,
   } from "@earendil-works/pi-agent-core";

   export interface TypeBoxAgentTool<
     TParameters extends TSchema = TSchema,
     TDetails = any,
   > extends Omit<AgentTool<any, TDetails>, "parameters" | "prepareArguments" | "execute"> {
     parameters: TParameters;
     prepareArguments?: (args: unknown) => Static<TParameters>;
     execute: (
       toolCallId: string,
       params: Static<TParameters>,
       signal?: AbortSignal,
       onUpdate?: AgentToolUpdateCallback<TDetails>,
     ) => Promise<AgentToolResult<TDetails>>;
   }
   ```
   - `TypeBoxAgentTool<T, D>` 结构上可直接赋值给 `AgentTool<any>`，零运行时包装开销。
   - 不与上游 `AgentTool` 重名，避免同名类型遮蔽；未来若有个别工具改用 `pi-schema`，可直接用上游 `AgentTool<typeof Params>` 并与 TypeBox 工具混存于同一 `AgentTool<any>[]`。
2. `packages/core/src/plugins/**/tools/*.ts`、`plugins/trigger/*.ts`、`plugins/data/tools.ts`、`node/run-command/tool.ts` 共 24 个工具文件：返回类型从 `AgentTool<typeof XParams, ...>` 改为 `TypeBoxAgentTool<typeof XParams, ...>`。
3. 异构工具容器与包装签名（9 个源码文件：`bridge/agent-construction.ts`、`plugins/mcp/mcp-client.ts`、`plugins/mcp/mcp-connection-manager.ts`、`services/session/assembly.ts`、`contributions.ts`、`events.ts`、`turn-runner.ts`、`turn.ts`、`with-approval.ts`）：`AgentTool` → `AgentTool<any>`（`withApproval<T extends AgentTool<any>>`）；同时 `events.ts` 中 `ToolResultView.result` 显式改为 `AgentToolResult<any>`（与上游 `AfterToolCallContext.result` 对齐，保持升级前契约）。
   - `packages/core/src/index.ts` 导出的符号清单不变（`exports.test.ts` 快照无变化），`NamespaceToolSet`、`TurnStart`、`ToolResultView` 与 `Events`（`"agent/tools"` / `"agent/feature-tools"`）中的相关签名按上述对齐 `AgentTool<any>` / `AgentToolResult<any>`，以同时兼容 TypeBox 与 `pi-schema` 插件。
   - 新增文件 `services/session/tool-types.ts` 同步更新 `docs/official/project-structure.md`。

### B. 模型目录与图片 Provider 适配

1. **`getImageSupportedProviders()` 增加白名单**（`packages/core/src/services/models/catalog.ts`）：
   - 新增 `export const ENABLED_IMAGE_PROVIDERS = ["openrouter", "zhipu", "openai", "seedream"] as const;`（与 `ENABLED_PROVIDERS` 对称）。
   - `getImageSupportedProviders()` 仅收集白名单内的 provider，阻止上游新增的 `radius`（或未来其他内置图片 provider）未经评审直接暴露到设置页。
2. **OpenRouter 图片变更**：
   - 业务代码不硬编码 `"openrouter-images"`，自动支持 `openrouter-chat-images` 与新版 `openrouter-images`。
   - 在 `packages/core/src/services/models/models-service.ts` 的 `generateImage()` 中，当 `target.provider === "openrouter"` 时剥离 `size` 字段再传入 `models.generateImages()`，保持与 1.3.0 行为完全等价（防止 `generate_image` 传 `"1024x1024"` / `"auto"` 在 1.8.0 下触发 OpenRouter HTTP 400）；OpenRouter 专用 `size`（`"1K"/"2K"/"4K"`）与 `aspectRatio` 支持留作后续独立需求。
   - 更新 `packages/core/src/__tests__/plugins/tools/generate-image.test.ts` 的 mock fixture，并在 `docs/official/data-conventions.md` 中说明当前 OpenRouter 仍忽略 `size`/`quality` 透传。
3. **`withOpenaiImages` 委托补齐**（`packages/core/src/services/models/openai-images.ts`）：
   - 透传 `Provider` 新增可选只读属性 `refreshModelsAuth: base.refreshModelsAuth`。

### C. Agent `ClientIdentity` 策略

1. 在 `packages/core/src/bridge/agent-construction.ts` 的 `new Agent({ ... })` 中传入 `identity: { attribution: null }`：
   - 关闭上游 `pi-agent-core` 默认的 `PI_ATTRIBUTION`（不再向外发送 `HTTP-Referer: https://pi.dev`、`X-OpenRouter-Title: pi`、`x-opencode-client: pi` 等归因头）。
   - 保留 `User-Agent` 为上游默认（`pi/<version> (<platform>; ...)` / `pi/<version> (browser)`）；自定义 provider 仍经 `suppressUserAgent` 以 `headers: { "User-Agent": null }` 抑制 UA。
2. 更新 `packages/core/src/__tests__/services/models/custom-provider-user-agent.test.ts` 两处内置 provider UA 正则（`/^pi \(/` → `/^pi\/[\d.]+(?:-[\w.]+)? \(/`）。

### D. Compaction 摘要隔离与 Session 资源清理

1. 在 `packages/core/src/bridge/summarize.ts` 的 `streamFn(current, context, { ... })` 调用中传入 `disableContinuation: true`：
   - 保留 `sessionId` 以继续复用 prompt cache 亲和性；
   - 禁止该摘要请求参与或覆写主会话的 Anthropic 服务端 message thread continuation 状态。
2. 在 `packages/core/src/bridge/agent-construction.ts` 新增 `releaseSessionResources(sessionId, log)`（调用 `@earendil-works/pi-ai/session-resources` 的 `cleanupSessionResources(sessionId)` 并 `try/catch` 兜底），在 `SessionRunner.runDispose()` 结尾调用，及时释放 `pi-ai` 模块级的 Anthropic `threadState`、`strict-tool-limits` 及 Codex session 资源，防止关闭/重建同 ID 会话时残留陈旧状态。

### E. 不做的事

- 不迁移 24 个工具的 `@sinclair/typebox` schema 到 `@earendil-works/pi-schema`（保持全仓 TypeBox 0.34 一致，降低回归面）。
- 不新增 `qwen-token-plan-individual-cn` 到 `ENABLED_PROVIDERS`。
- 不改动 `generate_image` 的 `size` 参数校验或 prompt（OpenRouter 专用 `aspectRatio` / `"1K"/"2K"/"4K"` 适配留作后续独立需求）。

## 测试与验证

- 全量验证链：`npm run verify`（含全仓 `lint` → 拓扑序 `build` → 全仓 `typecheck` → 全包单测含 `packages/core` node+browser project → `i18n check`）。
- 浏览器打包专项：检查 `packages/browser/dist/` 下的主入口与 SharedWorker 产物（含 `worker.rollupOptions.external` 与 `build.rollupOptions.external` 的非对称路径），确认未打入 `@aws-sdk/*` 或 `node:*` 导入，并跑通 `packages/browser` 测试。
- 新增/更新单测断言：
  - `model-providers-catalog.test.ts`：`getImageSupportedProviders()` 不泄露 `radius`（白名单生效）；
  - `models-image.test.ts`：`models.generateImage` 调用 `openrouter` 图片模型时剥离 `size`，非 OpenRouter（如 `openai` / `zhipu` / `seedream`）照常透传；
  - `custom-provider-user-agent.test.ts`：内置 provider UA 匹配 `pi/<version> (`，自定义 provider 仍无 UA；另补端到端测试用 `constructAgent` + `catalog.getChatStreamFn()` + mock `fetch` 驱动 `openrouter` / `opencode-go` 与自定义 provider，验证线上请求不带 `HTTP-Referer`/`X-OpenRouter-Title`/`x-opencode-client` 归因头且自定义 provider 仍抑制 UA；
  - `summarize.test.ts`：`createSummarizer` 传 `disableContinuation: true` 且保留 `sessionId`；
  - `session-runner` / `agent-construction` 测试：`SessionRunner.dispose()` 触发 `cleanupSessionResources(sessionId)`；
  - `with-approval.test.ts`：覆盖 `TypeBoxAgentTool<typeof Schema, Details>` 包装后参数与返回类型保持强类型且可赋给 `AgentTool<any>`；
  - `openai-images.test.ts`：`withOpenaiImages` 透传 `refreshModelsAuth`。

## 风险

| 风险 | 缓解 |
|---|---|
| `pi-schema` 运行时工具参数校验报错文案变化，触发依赖旧 TypeBox 错误文案的测试或逻辑 | 全仓搜索已确认无硬编码 TypeBox 错误文案；跑 `npm run verify` 验证 |
| `pi-ai@1.8.0` 依赖树升级（`@google/genai` 3.x、`openai` 7.59、`@aws-sdk/credential-provider-node`）影响 `packages/browser` 打包 | `npm run verify` 覆盖全包 build（含 `packages/browser`）与 browser vitest project |
| `pi-agent-core` #9986（多工具批次 abort 时未启动工具补发 `"Operation aborted"`）影响既有 abort 测试 | 跑全量 `packages/core` 与 `packages/server` / `packages/rpc` 测试核查 |
| 上游 provider 适配层（如 Anthropic message threads、OpenRouter `/images`）无真实外网请求回归 | 遵循既有升级立场：mock 契约锁定关键选项（`disableContinuation`、`identity`、UA 抑制），发版后观察 |
