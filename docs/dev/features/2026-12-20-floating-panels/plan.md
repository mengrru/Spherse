# Floating Panels 实现计划

- [x] **Phase 1: Core (`@spherse/core`)**
  - [x] `packages/core/src/types.ts`：新增 `FloatingPanelConfig` 与 `ProjectConfig.floatingPanels`
  - [x] `packages/core/src/store/project-config.ts`：新增 `MAX_FLOATING_PANELS = 20`、`normalizeFloatingPanelPath`、`sanitizeFloatingPanels`、`getFloatingPanelSettings`、`addFloatingPanel`、`updateFloatingPanel`、`removeFloatingPanel`（全量经 `FileWriteMutex` 原子写盘）
  - [x] `packages/core/src/services/project/project-service.ts`：暴露对应 4 个门面方法
  - [x] `packages/core/src/plugins/project-config/tools/manage-project-config.ts`：扩展 `read` 与 `add_floating_panel` / `update_floating_panel` / `remove_floating_panel`
  - [x] 补齐 `core` 单元测试与插件集成测试

- [x] **Phase 2: Contracts, RPC, Server & SDK**
  - [x] `packages/contracts/src/settings.ts` & `index.ts` & `rpc-methods.ts`：导出 `MAX_FLOATING_PANELS` 与 4 个 RPC 方法契约（87 → 91）
  - [x] `packages/rpc/src/methods/settings-project-group.ts`：注册 4 个浮动面板 RPC 方法
  - [x] 更新 `contracts` / `rpc` / `server` / `browser` 测试并新增真实 `openTestProject` 契约测试 `rpc-settings-floating-panels.test.ts`
  - [x] `packages/sdk/src/types.ts`：`SdkContainer` 增补 `"floating-panel"`

- [x] **Phase 3: i18n (`@spherse/i18n`)**
  - [x] `packages/i18n/src/locales/{zh-CN,zh-TW,en}.ts`：补齐项目设置入口、设置弹窗、面板外框操作与错误态、`ui-sdk.container.floatingPanel` 三语文案
  - [x] 运行 `npm run check:i18n`

- [x] **Phase 4: Frontend (`@spherse/app`)**
  - [x] 加固 `components/floating-frame/use-drag.ts` & `use-resize.ts` 并补单测
  - [x] 调整 `features/side-panel/index.tsx` 窄屏遮罩（`z-50`）与抽屉触发条（`z-[46]`）
  - [x] `lib/project-page-paths.ts`、`lib/api.ts`、`lib/types.ts`、`lib/rpc/api-adapter.ts`、`queries/keys.ts`、`queries/floating-panels.ts`
  - [x] `features/floating-panels/`（`defaults.ts`、`store.ts`、`use-panel-chrome.ts`、`use-panel-reload.ts`、`FloatingPanelsQueryBridge.tsx`、`FloatingPanelItem.tsx`、`FloatingPanelsManager.tsx`、`index.ts`）
  - [x] 挂载 `ProjectRuntimeBridges.tsx` 与 `layouts/project-lifecycle.ts`（并更新结构测试）
  - [x] `ui-sdk/SdkConfirmDialog.tsx` 补 `"floating-panel"` 映射
  - [x] `features/project-settings/floating-panels-settings/` 与 `ProjectSwitcher.tsx` 入口
  - [x] 补齐前端单元测试与 Testing Library 组件交互测试

- [x] **Phase 5: Verification, Code Review & Doc Sync**
  - [x] 跑 `npm run verify`、`npm run check:bundle` 及受影响 Electron / Browser E2E
  - [ ] Commit 后加载 `code-review` skill 派 subagent 审查并处理反馈
  - [ ] 加载 `doc-sync` skill 复核 `docs/official/`、`packages/presets/skills/` 与 `docs/dev/backlog.md`
  - [ ] 检查 `origin/dev` 并视情况 rebase、复跑 verify、push、提 PR 并贴分级 review report、通知 `t4`
