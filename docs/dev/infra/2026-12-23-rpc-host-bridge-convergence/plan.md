# 实施计划：协议双轨清零、宿主机边界收口与强类型 RPC 收敛

对应设计文档：`docs/dev/infra/2026-12-23-rpc-host-bridge-convergence/design.md`

---

## PR1：协议双轨清零、错误码统一与宿主边界收口

### 阶段 1：删除 `/preview/__auth` 死兼容路由
- [x] 移除 `packages/server/src/routes/preview.ts` 中的 `/preview/__auth/:token/*` 路由
- [x] 移除 `packages/server/src/middlewares/auth.ts` 的 `PREVIEW_AUTH_PREFIX` / `extractPreviewPathToken` 及分支
- [x] 更新 `packages/server/src/preview-tickets.ts`（`redactPreviewUrl`）
- [x] 移除 `packages/browser/src/sandbox/opfs-preview.ts` 与 `packages/sdk/src/runtime/events.ts` 中的 `__auth/` 分支
- [x] 更新 `server` / `browser` / `sdk` / E2E 对应单测

### 阶段 2：纯 JSON REST 迁 RPC & 错误码统一
- [x] `packages/contracts/src/rpc-methods.ts` 新增 `images.export`（加 `additionalProperties: false`），并更新 `packages/rpc/src/__tests__/method-result-samples.ts`
- [x] `packages/rpc/src/methods/content-group.ts` 接入 `attachments.delete`；`packages/browser/src/worker/methods/attachments-group.ts` 仅保留 `attachments.upload`；同步迁移 `content-group.test.ts`、`project-groups.test.ts` 与 `host-groups.node.test.ts`
- [x] 新增 `packages/server/src/rpc/images-export-group.ts` 并挂载至 `packages/server/src/rpc/groups.ts`
- [x] 删除 `packages/server/src/routes/images.ts`、删除 `routes/attachments.ts` 的 `DELETE` 路由、删除 `routes/connection.ts` 的 `GET /api/projects` 与 `GET /api/projects/:id/info`（保留 `GET /api/connection/info` 并去 `@deprecated`）
- [x] `packages/rpc/src/methods/shared/errors.ts` 的 `toDataAppError` 改为 `RpcErrorCode` + `data.code`（含 `AccessDeniedError`），并清理 `packages/rpc/src/` 魔数错误码；同步更新 `rpc-data.test.ts` / `rpc-content.test.ts` / `data-group.test.ts`
- [x] 更新 `packages/app/src/lib/rpc/api-adapter.ts` 的 `deleteAttachment`（单轨 RPC）与 `exportImage`（RPC `images.export`）
- [x] 更新 `packages/rpc` / `packages/server` / `packages/browser` 方法表快照测试，并将 `write-facade-contract.test.ts` / `images.test.ts` / `attachments.test.ts` / `browser-security.test.ts` 迁移为 RPC 真实写门面契约测试

### 阶段 3：宿主机 IPC 类型去倒置 & `ProjectHostApi` 拆分 + 三壳共享工具
- [x] 新增 `packages/contracts/src/host.ts` 并在 `packages/contracts/src/index.ts` `export type` 全部 IPC 宿主契约类型（不含 `Surface`/`ReleaseChannel`）
- [x] `packages/desktop/electron/**` 全部改从 `@spherse/contracts` 导入 IPC 宿主类型（`@spherse/contracts` 保持在 `devDependencies`，对齐 ADR-0009）
- [x] `packages/app/src/lib/host-bridge.ts` 拆分 `ProjectHostApi` 为 `ProjectSessionHostApi`（`setLastActiveProject(projectId: string)`）+ `DesktopProjectHostApi` + `BrowserProjectHostApi`，并从 `@spherse/contracts` re-export IPC 类型；更新 `packages/app/src/test/host-bridge.ts`
- [x] 新增 `packages/app/src/lib/shell-utils.ts` 并经 `packages/app/package.json` `exports["./shell-utils"]` 导出；新增 `createEphemeralRpcClient`（`maxRetries: 0`）至 `packages/app/src/lib/rpc/shared.ts`
- [x] 更新 `packages/desktop/src/host-bridge-electron.ts`、`packages/browser/src/host-bridge-browser.tsx`、`packages/web/src/host-bridge-web.tsx`（`restoreProjects` 走 `restoreProjectsViaRpc` 与候选桥一次性探活，保留 `bus-store` 唯一 `authority: "bridge"`，零 stub）及 `host-bridge-web.test.tsx` / `MobileConnectPage.test.tsx`
- [x] 更新 `packages/app/src/` 全部 `bridge.project` 消费方与测试夹具
- [x] `eslint.config.js` 将 `packages/browser/src/**` 并入既有壳规则块，并合并 `packages/desktop/electron/**` 的 `cordis` + `@spherse/app` 禁令（避免 flat config 覆盖）

### 阶段 4：验证、Review 与文档同步（PR1 收尾）
- [x] 运行 `npm run verify` 全量通过
- [x] commit PR1 并派 subagent 按 `code-review` skill 审查实现
- [x] 处理 critical / important review 反馈并回归 `npm run verify`
- [x] 按 `doc-sync` skill 同步 `docs/official/`、`packages/*/README.md` 与 `docs/dev/backlog.md`

---

## PR2：下线 `api-adapter.ts` 全量迁至 `TypedRpcClient`（后续独立 PR）

- [ ] 新增 `useProjectRpc` / `useGlobalRpc` / `useResourceClient` 与 `RpcCallError` 错误辅助
- [ ] 按域迁移 `packages/app/src/` 45 个生产文件与 ~36 个测试文件
- [ ] 消除 9 处 `catching()` 静默吞错、`getContent/readContent` 重复与 `getSessionMessagesPage` 类型强转
- [ ] 删除 `packages/app/src/lib/rpc/api-adapter.ts` 与冗余 `ApiClient`/`GlobalApiClient`、`sendMessageOkResponse`
- [ ] 全量 `npm run verify` + code review + doc-sync
