# UI SDK P0-Pre & P0 实现计划

## Phase 1: Core, Contracts & RPC
- [x] `packages/core/src/plugins/data/path-guard.ts`: `insideGuardedMeta` 改为大小写无关匹配 `.spherse` 并补单测
- [x] `packages/core/src/services/sessions/sessions-service.ts`: `SessionStatus` 与 `getSessionStatus` 新增 `running: entry ? entry.runner.isBusy() : false` 并补单测
- [x] `packages/contracts/src/data.ts`: 新增 `dataQueryResponse` schema 及类型导出
- [x] `packages/contracts/src/sessions.ts`: `sessionStatus` 新增 `running: Type.Optional(Type.Boolean())`
- [x] `packages/contracts/src/rpc-methods.ts`: 新增 `"data.query"` schema 映射
- [x] `packages/rpc/src/methods/data-group.ts`: 新增 `"data.query"` 方法（与 contracts params schema 完全一致）
- [x] `packages/rpc` & `server` & `browser` 测试：更新 `method-schema-map.test.ts`、`method-result-samples.ts`、`rpc-method-map.test.ts`、`worker-rpc.browser.test.ts`，补 `data.query` 与 `sessions.status.running` 真实接缝契约测试

## Phase 2: i18n & `@spherse/sdk`
- [x] `packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts`: 新增 `ui-sdk.confirm.*`（含默认标题、确认按钮、容器来源标签）并通过 `npm run check:i18n`
- [x] `packages/sdk/src/types.ts` & `index.ts`: 定义并导出完整 `SpherseSdk` 类型声明
- [x] `packages/sdk/src/runtime/{messaging,context,events,fetch-proxy}.ts`: 四处 `message` 监听补 `event.source === window.parent`
- [x] `packages/sdk/src/runtime/`: 实现 `host` / `getHost`（带 revision 防乱序）、`data.query`、`clipboard.writeText`、`download`、`ui.confirm`、`splitContent` / `unsplitContent`、`openFile({ split })`、`api.sessions.{listProject,get,messagesPage,search}`、`events.on("file:update", { path | prefix })`（深度校验防根外逃逸 + 双层屏蔽 `.spherse`）、`events.on("host:change" | "session:update" | "agent:update")`
- [x] `packages/sdk/src/__tests__/`: 更新并补齐全部单测（含 `api.test.ts`、`data.test.ts`、`host.test.ts` 等）

## Phase 3: `@spherse/app` & `@spherse/web` UI SDK 宿主桥与沙箱修复
- [x] `packages/app/src/lib/rpc/api-adapter.ts` & `api.ts`: 新增 `dataQuery`，修复 `uploadFile` 嵌套 `dirPath` 编码（剥离首尾 `/` + `encodePathSegments`）；`packages/web/src/host-bridge-web.tsx`: `saveBlob` 改为 60s 延迟 `revokeObjectURL`
- [x] `packages/app/src/ui-sdk/iframe-registry.ts`: `SdkIframeEntry` 增加 `container` 与 `sandboxOrigin`，稳定 ref 回调，提供 `onSdkIframeUnregister`；更新 `SandboxedHtmlFrame`、`HtmlCard`、`WelcomePage`、`CustomSidePanel`、`ContentView`、`ContentBody`、`ReadOnlyContentBrowser`、`FloatingContentBrowserContainer`、`SplitPaneView`
- [x] `packages/app/src/ui-sdk/rate-limit.ts` & `types.ts` & `registry.ts` & `use-spherse-message-listener.ts` & `use-dispatch-action.ts` & `use-preview-fetch-bridge.ts`: 按帧 `entry.sandboxOrigin` 校验、per-iframe 限流隔离 + 专用下载/确认限流、限流/未知 action 明确回包、`ActionContext.saveBlob`
- [x] `packages/app/src/ui-sdk/host-snapshot.ts` & `handlers/host.ts` & `lib/feature-gate.structure.test.ts`: 宿主环境快照构建与 `host.get`（所有 `.surface` 读取封装在 `host-snapshot.ts`）
- [x] `packages/app/src/ui-sdk/handlers/`: 加固 `data.ts`（大小写无关 `.spherse` + 路径段校验 + `data.query` + 明确错误码）、新增 `clipboard.ts`、`download.ts`、`confirm.ts`、`split-content.ts`、`unsplit-content.ts`，更新 `open-file.ts`、`api.ts`（+4 op + 参数校验）、`send-message.ts`（`bad_request`）
- [x] `packages/app/src/ui-sdk/confirm-store.ts` & `SdkConfirmDialog.tsx` & `UiSdkBridge.tsx`: 宿主确认弹窗集成（自动随 iframe 卸载/切项目/300s 超时取消 + 容器归属显示）
- [x] `packages/app/src/ui-sdk/event/`: 支持 `file:update` `path`/`prefix` 统一屏蔽 `.spherse`、`host:change`（独立 `useEffect` + sticky + 去重）、`session:update`（`session_updated`）、`agent:update`（`agent_updated`）
- [x] `packages/app/src/ui-sdk/**/*.test.*` & `api-adapter.test.ts` & `SandboxedHtmlFrame.test.tsx`: 补齐完整单元测试与组件测试

## Phase 4: Presets Skills、验证、Code Review 与 Doc-Sync
- [x] 更新 `packages/presets/skills/{spherse-use-ui-sdk,spherse-write-html,spherse-build-data-app,spherse-guide}/SKILL.md` 并同步编译产物
- [x] 运行 `npm run verify` 与受影响 E2E（`ui-sdk.spec.ts`、`ui-sdk-bridge.spec.ts`、`ui-sdk-data-crud.spec.ts`、`iframe-sandbox-security.spec.ts`）
- [ ] Commit 并加载 `code-review` skill 派 subagent 审查，逐条处理反馈
- [ ] 加载 `doc-sync` skill 同步 `docs/official/`、README、`docs/dev/backlog.md`
- [ ] Push 分支、创建 PR、贴分级 review report 并 `hc send t4` 汇报
