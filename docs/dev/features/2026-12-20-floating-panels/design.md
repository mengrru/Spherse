# 项目级浮动面板（Floating Panels）

- 日期：2026-12-20
- 状态：已确认（已通过 design review 并吸收审查意见）

## 背景与目标

Spherse 当前已有两处项目级 HTML UI 接入点：**首页（`welcomePage`）**与**自定义侧边面板（`sidePanel`）**。本次新增第三处项目级 HTML UI 接入点——**浮动面板（Floating Panels）**：

1. 项目级全屏浮动展示项目内 HTML 文件，单项目支持配置多个浮动面板，上限 **20** 个。
2. 平时**默认无外框、透明背景**悬浮展示，不侵占主工作区布局；**按条件由纯宿主 DOM 唤出极简外框**，零 SDK 运行时事件劫持：
   - 桌面端（`pointer: fine`）：悬停面板约 250ms（混合触屏点击即时）或键盘 `:focus-within` 时，外缘淡入极简外框与悬浮顶栏（拖动、8 向缩放、刷新、隐藏及右键菜单），移出后 200ms 淡出；
   - 移动端 / 触屏（`pointer: coarse`）：未激活时在面板上方盖一层完全透明的宿主捕获层，轻触一下唤出外框并撤除捕获层（可拖动/缩放/隐藏或与页面交互），点击面板外部或焦点移出本面板时自动收起恢复纯净展示态。
3. 在项目切换菜单「设置」子菜单新增 **「浮动面板」** 入口，支持添加（HTML 文件搜索补全 + 路径校验 + 上限 20 拦截）与管理（显示/隐藏、编辑名称/路径、重置位置、删除）。
4. 同步扩展 `manage_project_config` 工具支持读写与增改删浮动面板配置（豁免审批，与 `welcomePage` / `sidePanel` 同级），并同步三语 i18n、内建 Skill 与官方文档。

## 决策

| 决策点 | 结论 |
|---|---|
| 配置持久化（`.spherse/project.yaml`） | 新增 `floatingPanels?: FloatingPanelConfig[]`，每项 `{ id, path, name?, hidden? }`，单项目上限 `MAX_FLOATING_PANELS = 20`。数组为空时移除 `floatingPanels` 键；`hidden` 仅在 `true` 时落盘、`name` trim 后非空才落盘。 |
| 常量与包边界 | `MAX_FLOATING_PANELS = 20` 与 wire 类型在 `@spherse/contracts` 定义并导出（供 `contracts`/`rpc`/`server`/`app` 消费，遵守 `contracts` 仅对 `core` 做 type-only import、`app` 不运行时导入 `core`）；`packages/core` 内部保留同值常量与内部类型（不扩大 `packages/core/src/index.ts` 导出面，单测交叉断言一致）。 |
| 路径、条目校验与脏数据防御 | 复用 `normalizeProjectPagePath` 的 HTML 白名单规则（仅 `html`/`htm`，项目相对路径、`/` 分隔、去 `.` 段、拒绝对路径/尾斜杠/盘符/`..`/`.spherse` 大小写不敏感、`categorizePath === "userFiles"`）。同项目内拒绝重复 `id` 与重复规范化 `path`（`updateFloatingPanel` 排除自身 `id`）；`name` 先 trim 再校验 `<= 64` 字符（空串/`null` 清除）；未知 `id` 抛 `NotFoundError`；空 patch 抛 `ValidationError`。读端与所有写端共用 `sanitizeFloatingPanels` 防御过滤冷启动读取的手改脏项，避免破坏 RPC `parseContract`。 |
| 原子增量 RPC 与并发写安全 | 为避免整数组替换覆盖并发 Agent/UI 修改，RPC 直接暴露增量原子方法：`settings.getFloatingPanels`、`settings.addFloatingPanel`、`settings.updateFloatingPanel`、`settings.removeFloatingPanel`。`ProjectConfigStore` 对应方法均在共享 `FileWriteMutex`（锁 key 为 `.spherse/project.yaml`）内执行读-改-写，且仅在 `fsPort.writeFile` 成功后更新内存快照。 |
| 隐藏态与错误处理 | `hidden` 落盘 `project.yaml` 作为单一真相源；隐藏态**直接卸载 iframe** 释放内存与 `iframe-registry` 登记。`getFloatingPanelSettings()` 失败时**拒绝抛错**（不吞错返回空数组），避免短暂断连误卸载面板或误清本地布局。单面板通过 `client.stat(panel.path)` 轻量探活（检查存在且非目录），配合 `<SandboxedHtmlFrame onError>` 在文件缺失或加载异常时渲染带「重试」与「隐藏」按钮的错误占位卡片。 |
| 位置、尺寸与局部叠放序 | 拖动/缩放产生的 `position` / `size` 与组内叠放序（有界 `zOrder: string[]`，索引 +1 为局部 `zIndex: 1..20`）存于本机 `localStorage`（`features/floating-panels/store.ts`，key `spherse:floating-panels:layout`，加载时强校验有限正数防损坏）。默认尺寸 `320×240`、最小 `120×80`，新面板级联错开；窗口 resize 与窄屏渲染时做**非破坏性视口钳制**（渲染期计算有效 rect，不覆盖已存桌面布局），仅在用户拖拽/缩放提交时落盘。接入 `closeProjectCascade` 清理，且在 `FloatingPanelsManager` 查询成功（`isSuccess`）时自动清理孤儿 `panelId`；对外仅从 `features/floating-panels/index.ts` 导出窄命令 hook `useResetFloatingPanelLayout` 供设置弹窗调用，遵守禁跨 feature 直导 store 规则。 |
| 外框唤出与纯宿主交互 | **零 SDK 手势转发与事件劫持**：桌面（`pointer === "fine"`）悬停 250ms（混合触屏 `pointerType === "touch"` 即时）或 `:focus-within` 唤出、移出 200ms 淡出（拖拽/缩放/右键菜单期间锁定常驻）；触屏（`pointer === "coarse"`）默认透明捕获层、轻触唤出外框并移除捕获层、点击面板外或 `window.blur`（校验 `document.activeElement` 不在本面板内，防止点击本面板 iframe 内部控件误收起）收起。顶栏位置在非拖拽态按 `top → bottom → inset` 自适应放置，拖拽/缩放期间冻结放置方向防跳变，并用零间隙热区连接防 hover 断链。 |
| 复用并加固 `useDrag` / `useResize` | 向前兼容加固 `components/floating-frame/use-drag.ts` 与 `use-resize.ts`：① 过滤鼠标非主键（`e.pointerType === "mouse" && e.button !== 0`）避免右键菜单触发拖拽；② 修复 `useResize` 的 `w`/`n` 快速超限回弹 bug 并增加可选 `clampToViewport`；③ 暴露成对保证触发的 `onStart` / `onEnd` 回调（覆盖 `pointerup`/`pointercancel`/卸载清理）以驱动高优先级 `z-[90]` 拖拽/缩放全屏护盾永不卡死；④ 拖把与缩放边加 `touch-none`，粗指针下放大缩放热区。 |
| 叠放层级（z-index） | 所有可见浮动面板经 `createPortal(..., document.body)` 挂载于单一 `fixed inset-0 pointer-events-none z-[45] isolate` 隔离层。同时将窄屏 `SidePanel` 遮罩（`packages/app/src/features/side-panel/index.tsx`）提升至 `z-50`（DOM 顺序仍位于 `z-50` 抽屉之前）、窄屏抽屉触发条提升至 `z-[46]`，保证浮动面板浮在主内容与桌面侧栏（`z-40`）之上，且严格低于窄屏抽屉/遮罩、所有 `Dialog`/`DropdownMenu`/`ContextMenu`/`SettingsModal`/`GlobalSearchDialog`（`z-50`）、`HtmlCard` 全屏（`z-[100]`）、`SdkConfirmDialog`（`z-[110]`）与 `Sonner` Toast；拖拽/缩放期透明护盾独立 portal 至 `z-[90]`。 |
| UI SDK 边界 | 仅在 `@spherse/sdk` 的 `SdkContainer` 联合类型增补 `"floating-panel"`，并在 `SdkConfirmDialog` 补齐来源标签文案；不向 SDK 运行时注入任何拖拽/右键/长按监听。 |
| `manage_project_config` 扩展 | `read` 一并返回 `floatingPanels: FloatingPanelConfig[]`；新增增量写 action：`add_floating_panel`、`update_floating_panel`、`remove_floating_panel`（`add_floating_panel` 将 `floating_panel_name: null` 归一为 `undefined`）。与 `update_welcome_page` / `update_side_panel` 一致，豁免 `withApproval`。 |
| 特性门控 | 浮动面板三端（`desktop`/`web`/`browser`）全视口（宽屏+窄屏）全指针开放，不加 `viewport: "wide"` 限制。 |

## 契约变更

### `@spherse/core`（内部与服务门面）

```ts
export interface FloatingPanelConfig {
  id: string;
  path: string;
  name?: string;
  hidden?: boolean;
}

export interface ProjectConfig {
  id: string;
  name: string;
  created: number;
  aiAccess?: { deniedPaths: string[] };
  welcomePage?: { path: string };
  sidePanel?: { path: string };
  floatingPanels?: FloatingPanelConfig[];
}
```

`ProjectService` 新增门面方法：
- `getFloatingPanelSettings(): { panels: FloatingPanelConfig[] }`
- `addFloatingPanel(input: { path: string; name?: string; hidden?: boolean }): Promise<{ panel: FloatingPanelConfig; panels: FloatingPanelConfig[] }>`
- `updateFloatingPanel(id: string, patch: { path?: string; name?: string | null; hidden?: boolean }): Promise<{ panel: FloatingPanelConfig; panels: FloatingPanelConfig[] }>`
- `removeFloatingPanel(id: string): Promise<{ removed: FloatingPanelConfig; panels: FloatingPanelConfig[] }>`

`manage_project_config` 工具参数扩展：
- `action`: `"read" | "update_welcome_page" | "update_side_panel" | "add_floating_panel" | "update_floating_panel" | "remove_floating_panel"`
- 新增可选参数：`floating_panel_id?: string`、`floating_panel_path?: string`、`floating_panel_name?: string | null`、`floating_panel_hidden?: boolean`
- `ManageProjectConfigDetails` 新增可选 `floatingPanels?: FloatingPanelConfig[]`、`floatingPanel?: FloatingPanelConfig`

### `@spherse/contracts` & `@spherse/rpc`

- `packages/contracts/src/settings.ts`：导出 `MAX_FLOATING_PANELS = 20`，新增：
  - `floatingPanelConfig`、`floatingPanelsSettingsResponse`（`{ ok, panels }`）
  - `floatingPanelAddRequest`（`{ path, name?, hidden? }`）、`floatingPanelMutationResponse`（`{ ok, panel, panels }`）
  - `floatingPanelUpdateRequest`（`{ id, path?, name?, hidden? }`）
  - `floatingPanelRemoveRequest`（`{ id }`）、`floatingPanelRemoveResponse`（`{ ok, removed, panels }`）
- `packages/contracts/src/rpc-methods.ts`：新增 `settings.getFloatingPanels`、`settings.addFloatingPanel`、`settings.updateFloatingPanel`、`settings.removeFloatingPanel`（方法总数 `87 → 91`）。
- `packages/rpc/src/methods/settings-project-group.ts`：在必选项目组 `rpc-settings-project` 注册上述 4 个方法。

### `@spherse/sdk`

```ts
export type SdkContainer =
  | "home"
  | "side-panel"
  | "floating-panel"
  | "chat-card"
  | "content-preview"
  | "floating-content"
  | "split-pane";
```

## 前端架构与组件拆分（`packages/app`）

- `components/floating-frame/use-drag.ts` & `use-resize.ts`：向前兼容加固（主键过滤、修复 `w`/`n` 回弹、可选 `clampToViewport`、`onStart`/`onEnd` 生命周期回调）。
- `features/side-panel/index.tsx`：窄屏遮罩提至 `z-50`、抽屉触发条提至 `z-[46]`，避免被 `z-[45]` 浮动面板干扰。
- `lib/project-page-paths.ts`：导出 `normalizeFloatingPanelPath`。
- `lib/api.ts`、`lib/types.ts`、`lib/rpc/api-adapter.ts`：新增 `getFloatingPanelSettings` / `addFloatingPanel` / `updateFloatingPanel` / `removeFloatingPanel`（读失败不吞错）。
- `queries/keys.ts`、`queries/floating-panels.ts`：新增 `projectQueryKeys.floatingPanels(projectId)`、`useFloatingPanels`、`invalidateFloatingPanels` 与增量 mutation helper。
- `features/floating-panels/`：
  - `defaults.ts`：尺寸常量、级联偏移与非破坏性视口钳制纯函数 `clampFloatingPanelRect`、`resolveToolbarPlacement`。
  - `store.ts`：`useFloatingPanelsStore`（`localStorage` 持久化位置/尺寸/有界 `zOrder: string[]`，定义 `clearProject` 接入 `layouts/project-lifecycle.ts`）。
  - `use-panel-chrome.ts`：桌面 Hover 250ms/200ms + `:focus-within` + 触屏捕获层 + 外部点击与 `window.blur` 安全收起（含桌面点击 iframe 置顶 `bringToFront`）。
  - `use-panel-reload.ts`：单面板 `client.stat` 探活 + `fs-watch` 300ms 防抖热重载 + 错误/重试状态。
  - `FloatingPanelsQueryBridge.tsx`：挂 `ProjectRuntimeBridges`，监听 `.spherse/project.yaml` 的 `fs-watch` 与 `useReconnectedSync` 失效 query。
  - `FloatingPanelItem.tsx`：单面板容器、条件唤出外框、悬浮顶栏（逻辑属性 RTL、语义 token、aria-label/title、右键菜单、快捷刷新与隐藏）、8 向缩放边、拖拽/缩放期 `z-[90]` 护盾与错误占位态。
  - `FloatingPanelsManager.tsx`：挂 `ProjectRuntimeBridges`，`isSuccess` 时清理孤儿 `panelId`，`document.body` portal 渲染 `z-[45]` 隔离层并监听 `window.resize` 触发非破坏性重算。
  - `index.ts`：导出 `FloatingPanelsManager`、`FloatingPanelsQueryBridge` 与窄命令 hook `useResetFloatingPanelLayout`。
- `features/project-settings/floating-panels-settings/`：
  - `FloatingPanelsSettingsDialog.tsx`：项目切换菜单「设置 → 浮动面板」弹窗，懒加载 `useProjectFileTree` 按 `normalizeFloatingPanelPath` 过滤并排除已添加路径，支持手输/补全添加、上限 20 拦截、列表即时显示/隐藏、行内编辑名称与路径、重置位置（调用 `useResetFloatingPanelLayout`）、删除。
- `ui-sdk/SdkConfirmDialog.tsx`：补充 `"floating-panel"` 容器来源文案。

## 影响面与验证计划

- 触及包：`packages/core`、`packages/contracts`、`packages/rpc`、`packages/sdk`、`packages/i18n`、`packages/app`、`packages/server`、`packages/presets`、`docs/official/`。
- 需同步的既有结构/契约测试：
  - `packages/rpc/src/__tests__/method-schema-map.test.ts` & `method-result-samples.ts`
  - `packages/rpc/src/__tests__/groups/project/project-groups.test.ts` & `settings-project-group.test.ts`
  - `packages/server/src/__tests__/rpc-settings.test.ts` + 新增真实 `openTestProject` 契约测试 `rpc-settings-floating-panels.test.ts`
  - `packages/core/src/__tests__/plugins/tools/manage-project-config.test.ts`
  - `packages/app/src/layouts/ProjectRuntimeBridges.structure.test.ts` & `project-lifecycle.structure.test.ts` & `project-lifecycle.test.ts`
  - `packages/app/src/test/` 内 mock `ApiClient` 工厂
- 全量校验：`npm run verify`、`npm run check:bundle` 及受影响 Electron / Browser E2E。
