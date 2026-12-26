# 实施计划：边界 Message 契约精确化与错误码/Core 文案 i18n 化

对应设计文档：[design.md](./design.md)

---

## PR-1：`@spherse/contracts` Message 骨架 Schema（去 `Type.Unknown()`）

- [x] 1.1. 新增 `packages/contracts/src/messages.ts`（全部内容块与消息 `Type.Object` 显式带 `{ additionalProperties: Type.Unknown() }`，覆盖 4 种规范角色 + 4 种历史迁移角色兼容，含 `_attachments` 显式可选字段）并在 `index.ts` 全量导出
- [x] 1.2. 替换 `websocket.ts`（3 处，保留 `Type.Unsafe<T>` 静态类型）、`sessions.ts`（2 处 + 清理过时注释）、`debug.ts`（1 处）共 6 处 message `Type.Unknown()`，并修正 6 个不合规存量测试夹具（`api-contracts.test.ts`、`chat-wire-schema.test.ts`、`history-entries.test.ts`、`history-loader.test.ts`、`persisted-entries.test.ts`、`session-store.test.ts`）
- [x] 1.3. 新增 `packages/contracts/src/__tests__/messages.test.ts`（正/负向校验、`parseContract`/Fastify 扩展字段保留、pi-ai 编译期类型兼容断言）
- [x] 1.4. 同步 `packages/contracts/README.md` 与 `docs/dev/backlog.md`，运行 `npm run verify`
- [x] 1.5. Commit → Subagent Code Review → 处理反馈 → doc-sync → 自动推送并提 PR-1

---

## PR-2：Chat 错误码统一 + 分类器收口 + Core/Server 文案 i18n 化

- [x] 2.1. `@spherse/contracts` & `@spherse/rpc`：扩充 `ErrorEventCode`（`RuntimeClosed` / `SessionNotFound` / `SessionBusy`）；在 `@spherse/rpc` 新增并导出共享 `classifyChatErrorMessage`（`isNetworkError` 优先于 `TypeError`，502/503/504 带 HTTP/status 上下文）；更新 `classifyRunError`（细分 busy / session-not-found / 程序性错误）、`connection.ts` `attachment.ready.catch` 与 `chat-group.ts` RPC 错误 `data.errorCode`，同步 `rpc` 单测、导出快照与 README
- [x] 2.2. `@spherse/core` / `server` / `desktop` / `browser`：统一 `catalog.ts` / `zhipu-images.ts` `"Zhipu"`；为 `generate-image.ts` 补结构化 `errorCode` / `errorParams`、错误态 `cardType: "image"` 与英文工具输出；新增 `packages/core/src/locale.ts`（基于 `ctx[symbols.root]` WeakMap）并贯通 `createAgentHost` → `TriggerService` → `template.ts` 与 server/desktop/browser 三端宿主；同步 `core` 单测与 `exports.test.ts`
- [x] 2.3. `@spherse/i18n` & `@spherse/app`：补齐三语 locale key（`chat.error.*` 与 `chat.imageError.*`）；`session-link-rpc.ts` 提取 `errorCode`、`classify-error.ts` 复用 `@spherse/rpc`、`entry-reducer.ts` `applyError` 兜底分类并在 `SessionBusy` 保持 `streaming`；升级 `ErrorMessageSection.tsx`、`chat-tool-projection.ts`（兼容历史无 `cardType` 错误卡）与 `ImageCard.tsx` 并补齐单测
- [x] 2.4. 同步 `docs/official/architecture/chat.md` 与 `docs/dev/backlog.md`，运行 `npm run verify` + 受影响 E2E
- [x] 2.5. Commit → Subagent Code Review → 处理反馈 → doc-sync → 自动推送并提 PR-2
