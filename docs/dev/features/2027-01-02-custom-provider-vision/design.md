# 自定义供应商模型支持图片输入（Vision / 读图）

## 1. 背景与目标

当前自定义供应商（`CustomProviderDef`）在 `@spherse/core` 的 `ModelCatalog` 中构造 pi-ai `Model` 与暴露 `ProviderCatalog` 时，均将 `input` 硬编码为 `["text"]`。因此即使用户通过自定义供应商接入具备视觉能力的多模态模型（如本地 Ollama / LM Studio 的 VL 模型或 OpenAI 兼容中转站的多模态模型），PR #290 引入的 `read_file` 按需读图能力与 `pi-ai` 底层多模态消息传输都会判定该模型不支持图片输入并拒绝/降级图片内容。

本需求目标：
1. 在 `CustomProviderDef` 中新增供应商级可选布尔字段 `supportsImageInput?: boolean`（缺省为 `false`）；
2. 当 `supportsImageInput === true` 时，`ModelCatalog` 在构造 pi-ai `Model` 与组装 `ProviderCatalog` 两处均将 `input` 设为 `["text", "image"]`，自动打通 `read_file` 按需读图与 `pi-ai` `openai-completions` 图片传输全链路；
3. 在设置弹窗 `CustomProviderDialog` 主表单中新增「支持图片输入」开关（与「无需 API Key」风格一致），支持新增、编辑回显与关闭；
4. 严格向后兼容已发布版本（`v0.5.1`–`v0.7.0`）的持久化配置：存量缺失该字段时与新建自定义供应商默认均保持关闭（`["text"]`）；
5. 顺带修复 `AgentConfig.applyDefaultModel` 对同 ID 自定义模型的热替换判断，使编辑自定义供应商属性后空闲会话立即持有最新 `Model` 对象。

非目标（明确排除）：
- 本次不新增 `reasoning` 能力开关：`pi-ai` 接收侧已无条件解析 OpenAI 兼容的 `reasoning_content` / `reasoning` / `reasoning_details`；发送侧开启 `model.reasoning = true` 会向兼容端点注入 `reasoning_effort`，在协议不统一的第三方/本地端点存在 400 报错风险。
- 本次不在文本模型下拉（`DefaultModelField` / `ModelConfigField`）额外新增视觉徽章，保持与内置文本模型一致。

---

## 2. 数据契约与向后兼容设计

### 2.1 类型与 Schema
- **`@spherse/core`**（`packages/core/src/types.ts`）：
  ```ts
  export interface CustomProviderDef {
    id: string;
    name: string;
    baseUrl: string;
    models: string[];
    keyless: boolean;
    supportsImageInput?: boolean;
    contextWindow?: number;
    maxTokens?: number;
    headers?: Record<string, string>;
  }
  ```
- **`@spherse/contracts`**（`packages/contracts/src/settings.ts`）：
  - `customProviderDef` 新增 `supportsImageInput: Type.Optional(Type.Boolean())`。
  - 自动覆盖 `settings.getModels`（`modelSettingsResponse`）与 `settings.updateModels`（`modelSettingsRequest`）双向契约。

### 2.2 已发布存量数据兼容与未来升级路径
- **存量兼容**：Desktop/Server 的 `model-settings.json`、Browser OPFS 的 `spherse-model-settings.json` 与 Electron 旧版迁移数据中未包含 `supportsImageInput` 字段时，schema 校验通过且运行时按 `false`（`input: ["text"]`）处理，零破坏性变更。
- **异常值容错与共享归一化**：`packages/rpc/src/model-settings/normalize.ts` 抽取共享 `normalizeCustomProviders(raw)` 并在 `normalizeSettings` 与 `store.ts` 的 `mergeUpdate` 两处共用（覆盖磁盘读入与 `migrate-legacy-settings` 等非 RPC 写路径）：
  - 过滤非对象元素及保留 ID `"spherse"`；
  - 若某项存在非布尔的 `supportsImageInput`（含 `null` / 字符串 / 显式 `undefined` 自有属性），返回省略该键的浅拷贝（不原地修改入参、不留 `supportsImageInput: undefined` 自有属性），避免 `settings.getModels` 契约校验抛错且保持归一化纯函数与幂等性。
- **未来无痛升级单模型粒度（方案 C）**：若后续扩展可选字段 `visionModels?: string[]`，解析逻辑按 `visionModels !== undefined ? visionModels.includes(m) : def.supportsImageInput === true` 即可完全向后兼容 `supportsImageInput`。

---

## 3. Core 构造与会话热生效

### 3.1 `ModelCatalog`（`packages/core/src/services/models/catalog.ts`）
抽取共享辅助函数：
```ts
function customProviderInput(def: CustomProviderDef): ("text" | "image")[] {
  return def.supportsImageInput === true ? ["text", "image"] : ["text"];
}
```
在以下两处统一调用（每个模型分配独立数组副本，避免共享可变数组引用）：
1. `buildCustomProvider(def, apiKey)`：注册进 pi-ai `MutableModels` 的真实 `Model` 对象的 `input` 字段；
2. `getSupportedProviders()`：返回给前端的 `ProviderCatalog[def.id].models[].input`。

### 3.2 全链路读图生效核查
当 `Model.input` 为 `["text", "image"]` 时：
- `SessionScope.supportsImageInput()`（`services/session/assembly.ts`）返回 `true`，`read_file` 允许读取 PNG/JPEG/WebP（≤5 MiB）并返回 `{ type: "image", data, mimeType }`；MCP 图片工具结果也同步放行不被 `pi-ai` 降级；
- `pi-ai` `transform-messages.js` 保留 `toolResult` / `user` 中的图片块，`openai-completions.js` 自动按 OpenAI Chat Completions 多模态协议序列化为 `image_url`（base64 data URL；对 `toolResult` 图片会先发 `role: "tool"` 文本结果，再追加一条 `role: "user"` 承载 `image_url`，注：极少数严格要求 `tool → assistant → user` 角色交替或不支持 WebP 的本地后端模板仍可能由上游拒收）；
- turn 结束后 `AttachmentSanitizer` 自动将历史中的图片像素剥离为文本占位。

### 3.3 已打开会话热更新（`packages/core/src/services/session/agent-config.ts` & `session-runner.ts`）
- 对话触发时 `TurnRunner` 调用 `prepareTurn()` → `AgentConfig.ensureModel()`，始终从 `ModelsService` 重新解析最新 `Model`，下一轮即时生效。
- `AgentConfig.applyDefaultModel()` 原仅判断 `current?.id !== resolved.id || current?.provider !== resolved.provider`，改为 `current !== resolved`，使同 ID 自定义模型在配置更新后即时替换对象引用（同步 `input`、`contextWindow`、`maxTokens`；未变内置模型经 `pi-ai` 缓存引用稳定，不触发多余替换）。
- 为避免运行中 turn 出现 `agent.state.model`（供 compaction / summarizer / overflow recovery 读取）与 `activeTurnModel` / `runLoop` 之间的 mid-turn 分裂，`SessionRunner.applyDefaultModel()` 在 `this.isBusy()` 时延迟更新，并在 `TurnRunner.settleTurn()` 收尾回调（`afterTurnSettled`，带异常隔离不阻塞 `finish()`）中补齐同步；`SessionRunner.applyReload()` 在 turn 前重载时直接调用 `this.config.applyDefaultModel(...)` 确保 `agent/reload` 监听器即时读取到新模型。

---

## 4. 设置 UI 与三语 i18n 设计

### 4.1 `CustomProviderDialog.tsx`
- 状态与回显：
  - 新增 `const [supportsImageInput, setSupportsImageInput] = useState(false);`
  - 弹窗打开时 `setSupportsImageInput(initial?.supportsImageInput === true);`（严格布尔判断，与 `ModelCatalog` 对齐）
- 提交载荷：
  - `supportsImageInput` 为 `true` 时写入 `supportsImageInput: true`；为 `false` 时省略该可选键（与 `contextWindow` / `maxTokens` / `headers` 一致，编辑关闭时自然从配置移除）。
- 表单布局与无障碍：
  - 放在主表单底部开关区（紧邻「无需 API Key」上方），保持弹窗现有 `max-h-[85dvh]` 滚动与固定头尾布局，文本容器补充 `min-w-0` 防长描述溢出；
  - 为「支持图片输入」与「无需 API Key」两个 `Switch` 均提供稳定 `id`、`<label htmlFor=...>`（支持点击文字切换）与 `aria-describedby` 指向对应描述文案，组件测试统一通过 `getByRole("switch", { name: ... })` 定位（避开 Base UI `SwitchRoot` 内隐藏 `<input aria-hidden="true">`）。

### 4.2 三语 i18n（`packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts`）
新增 2 个 key（`zh-CN.ts` 严格按 `packages/i18n/README.md` 为每个 key 写清 UI 位置与上下文注释）：
- `settings.provider.dialog.supportsImageInput`
  - `zh-CN`：`支持图片输入`
  - `zh-TW`：`支援圖片輸入`
  - `en`：`Support image input`
- `settings.provider.dialog.supportsImageInputDesc`
  - `zh-CN`：`允许该供应商的全部模型查看图片和图片附件，请确保所填模型支持视觉能力`
  - `zh-TW`：`允許該供應商的全部模型檢視圖片與圖片附件，請確保所填模型支援視覺能力`
  - `en`：`Allow all models of this provider to inspect images and image attachments; enable only if they support vision`

---

## 5. 测试与验证计划

1. **`@spherse/contracts`**（`model-settings-contracts.test.ts`）：验证 `supportsImageInput` 缺省、`true`、`false` 通过校验，非布尔值被拒绝。
2. **`@spherse/core`**：
   - `custom-providers.test.ts`：验证 `supportsImageInput` 为 `true`、`false`、缺省以及 re-sync 切换时，`resolveModelById()` 与 `getSupportedProviders()` 的 `input` 均符合预期，且多模型间 `input` 数组为独立实例；
   - `read_file` + `SessionRunner` 集成/契约测试：验证使用自定义供应商模型时，`supportsImageInput: true` 允许 `read_file` 读取图片返回 image block，缺省/`false` 时拒绝并返回非视觉提示；同时验证全局默认模型与 agent 绑定 `profile.model` 在空闲态与运行中 turn 切换/编辑自定义供应商属性后的热更新与 mid-turn 隔离行为。
3. **`@spherse/rpc`**（`normalize.test.ts` / `store.test.ts`）：验证 `supportsImageInput` 持久化透传、存量无该字段兼容、非对象项过滤、非布尔脏值无副作用清理（不原地修改入参且不留 `supportsImageInput` 自有键）与更新往返。
4. **`@spherse/app`**（`CustomProviderDialog.test.tsx`）：验证新建默认关闭、勾选提交携带 `supportsImageInput: true`、编辑态回显 `true`/`false`/缺省、编辑关闭后省略字段，以及弹窗高度滚动约束。
5. **全量验证**：运行 `npm run verify`（含 `lint`、`check:deps`、`check:docs`、`check:hygiene`、`test:scripts`、`build`/`typecheck`/`test`、`check:i18n`）。
