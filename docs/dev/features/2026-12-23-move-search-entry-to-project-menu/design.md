# 全局搜索入口迁移至项目菜单并移除侧边栏右键菜单

- 日期：2026-12-23
- 分支：`feat/move-search-entry-to-project-menu-7a3e`

## 背景与目标

当前项目内全局搜索（聊天消息 + 文件名）的 UI 入口位于侧边栏外层右键菜单（`ProjectPanel` 空白处右键 →「搜索」）。该入口较隐蔽、在触屏移动端需要长按空白区才能触发，且外层右键菜单仅包含这一项。

本次变更目标：
1. 移除侧边栏外层右键菜单（`ProjectPanel` 上的 `ContextMenu`），保持内部子条目（Agent、会话、文件树、Skill 文件树）各自右键菜单不受影响；
2. 将「搜索」入口迁入底部项目切换菜单（`ProjectSwitcher`），置于「备份当前项目」下方；
3. 保留现有全局搜索快捷键 `Cmd/Ctrl+P`（位于 `ProjectScope`）不受影响；
4. 移动端窄屏下触发全局搜索时自动收起侧边栏抽屉，避免遮挡与双层遮罩叠压。

## 现状核查

1. **侧边栏外层右键菜单（`packages/app/src/features/project-panel/index.tsx`）**：
   - `ProjectPanel` 外层使用 `<ContextMenu>` + `<ContextMenuTrigger render={<aside data-project-panel ... />}>` 包裹整个面板；
   - 菜单仅含「搜索」（`global-search.search`）+ 快捷键提示 `⌘P` / `Ctrl P` 共 1 项，无其他项；
   - 内部子条目均使用独立的 `ContextMenu`：`AgentRow`、`SessionRow`、`FileTreeNode`（`FileTreeContextMenu`，供 `UserFilePanel` 与 `SkillPanel` 复用）。
2. **底部项目切换菜单（`packages/app/src/features/project-panel/ProjectSwitcher.tsx`）**：
   - 当前项目动作组顺序：`显示自定义/默认侧边面板` → `设置`（子菜单）→ `备份当前项目`（`project-export`，仅 Browser 端可见）→ `打开项目文件夹`（`open-project-folder`，仅 Desktop 端可见）→ `关闭项目`（`close-project`，仅 Desktop 端可见）；
   - 当前项目动作组全部 5 项均无左侧图标（仅底部「添加项目」组带图标）；
   - `ProjectSwitcher` 同时复用于 `OnboardingPage` 右上角（此时不在 `ProjectScope` 内，`GlobalSearchDialog` 未挂载）；
   - `ProjectSwitcher.structure.test.tsx` 明确守卫 `ProjectSwitcher` 不得依赖 `useSidePanel` / `useSidePanelStore`。
3. **快捷键与能力支持**：
   - 快捷键注册在 `packages/app/src/layouts/ProjectScope.tsx`（`window` keydown 监听 `Cmd/Ctrl+P`），独立于侧边栏右键菜单；
   - `sessions.search` 位于 browser-safe 的 `packages/rpc/src/methods/sessions-group.ts`，Desktop / Browser / Web 三端均可用，无需新增 Feature Gate。

## 详细设计

### 1. 移除 `ProjectPanel` 外层右键菜单

- 文件：`packages/app/src/features/project-panel/index.tsx`
- 移除 `<ContextMenu>` / `<ContextMenuTrigger>` / `<ContextMenuContent>` / `<ContextMenuItem>` / `<ContextMenuShortcut>`、`useI18n`、`useAppUiStore` 与 `isMacPlatform()`；
- 直接返回原 `<aside data-project-panel className="...">` 节点，保留 `data-project-panel` 主题钩子与既有样式类，并显式补回原 `ContextMenuTrigger` 注入的 `select-none`；
- 内部 `AgentSessionList`、`UserFilePanel`、`SkillPanel` 保持零改动，各自右键菜单完全保留。

### 2. 在 `ProjectSwitcher` 新增「搜索」菜单项

- 文件：`packages/app/src/features/project-panel/ProjectSwitcher.tsx`
- 作用域判定：调用既有 `useProjectCtxOrNull()`（`packages/app/src/context/project-context.tsx`），仅在 `inProjectScope`（非 `null`）且 `activeProject && activeProjectId` 时渲染「搜索」项。
  - 在 `ProjectScope` 内（侧边栏底部 `ProjectPanelFooter`）：正常展示；
  - 在 `OnboardingPage` 右上角（不在 `ProjectProvider` 内）：隐藏「搜索」，避免点击后无弹窗却将 `globalSearchOpen` 置为 `true` 污染状态。
- 位置与分隔线：置于 `projectExportEnabled && (...)`（「备份当前项目」）正下方，不新增额外分隔线：
  - **Browser 端**：显示自定义/默认侧边面板 → 设置 ▶ → 备份当前项目 ▶ → **搜索** → `---` → 添加项目
  - **Desktop 端**：显示自定义/默认侧边面板 → 设置 ▶ → **搜索** → 打开项目文件夹 → 关闭项目 → `---` → 添加项目
  - **Web 端**：显示自定义/默认侧边面板 → 设置 ▶ → **搜索**（末尾项，无多余分隔线）
- 视觉与交互（已与用户确认）：
  - **文案**：复用既有 i18n key `global-search.search`（「搜索」/ `Search` / `搜尋`），不引入新 key；
  - **图标**：不加左侧图标，与当前项目动作组其余项左缘对齐；
  - **快捷键提示**：将原 `isMacPlatform()` 迁至本文件；在宽屏且精细指针（`!isNarrow && openSubOnHover`）下通过 `<DropdownMenuShortcut aria-hidden="true">{isMacPlatform() ? "⌘P" : "Ctrl P"}</DropdownMenuShortcut>` 展示，`aria-hidden="true"` 保持菜单项无障碍名称为纯净的「搜索」/ `Search`；窄屏或触屏（coarse pointer）下隐藏快捷键提示；
  - **点击行为**：调用 `openGlobalSearch(true)`（`useAppUiStore((state) => state.setGlobalSearchOpen)`）。

### 3. 打开搜索时自动收起侧边栏抽屉 / 悬浮面板

- 文件：`packages/app/src/features/side-panel/index.tsx`
- 在 `SidePanel` 中订阅 `const globalSearchOpen = useAppUiStore((s) => s.globalSearchOpen)`，并增加副作用：

```ts
useEffect(() => {
  if (!globalSearchOpen) return;
  if (isNarrow) hideMobile();
  else hide();
}, [globalSearchOpen, isNarrow, hideMobile, hide]);
```

- 原因：
  - 移动端抽屉与 `GlobalSearchDialog` 均为 `z-50`，且抽屉带 `bg-black/80` 遮罩；若不收起会造成双层遮罩叠压，且关闭搜索框后抽屉仍停留在屏幕上；
  - 桌面未固定（`!pinned`）面板在 hover 滑出后若通过键盘操作搜索框且鼠标未移出左侧区域，调用 `hide()` 可自动收起（`pinned === true` 时 `hide()` 内部直接 early return）；窄屏分支仅调用 `hideMobile()` 避免挂起 120ms 定时器污染状态；
  - 将收起逻辑收口在 `SidePanel`，遵守 `ProjectSwitcher.structure.test.tsx` 的解耦守卫（`ProjectSwitcher` 不接触 `side-panel-store`），同时覆盖底部菜单点击与快捷键触发两种打开路径。

### 4. 产品指南同步

- 文件：`packages/presets/skills/spherse-guide/SKILL.md`
- 将 L81 与 L269 两处旧入口描述同步统一为「左下角项目切换菜单 →『搜索』」（与该文 L91 / L97 / L105 术语保持一致），并执行 `npm run build --workspace=packages/presets`（或全量 build）同步构建产物。

### 非目标

- 不修改全局搜索快捷键 `Cmd/Ctrl+P` 及 `GlobalSearchDialog` 内部搜索逻辑；
- 不修改 `packages/i18n` 文案（与并行「项目→空间」改造零冲突）；
- 不修改主题 CSS token 与 `data-*` 主题钩子。

## 测试与验证计划

1. **`packages/app/src/features/project-panel/ProjectSwitcher.test.tsx`**：
   - `beforeEach` / `afterEach` 重置 `useAppUiStore.setState({ globalSearchOpen: false })`；
   - 使用 `getByRole("menuitem", { name: "Search" })` 与 `items.indexOf(...)`（避免受 `DropdownMenuShortcut` 的 `textContent` 影响）验证 Browser 端「搜索」紧位于「备份当前项目」下方、Desktop 端位于「设置」下方且在「打开项目文件夹」上方、Web 端位于「设置」下方；
   - 验证点击「搜索」将 `useAppUiStore.getState().globalSearchOpen` 置为 `true`；
   - 验证宽屏 + 精细指针下展示快捷键提示（`⌘P` / `Ctrl P`，`aria-hidden="true"`），窄屏或粗指针下隐藏快捷键提示；
   - 验证非 `ProjectProvider` 环境（不包裹 `ProjectProvider`，模拟 Onboarding）不显示「搜索」菜单项。
2. **`packages/app/src/features/project-panel/ProjectPanel.test.tsx`**（新增）：
   - 验证右键点击 `ProjectPanel` 空白区域不再弹出包含「搜索」的菜单，且 `<aside data-project-panel>` 保留 `select-none`。
3. **`packages/app/src/features/side-panel/SidePanel.test.tsx`**：
   - `beforeEach` / `afterEach` 重置 `useAppUiStore.setState({ globalSearchOpen: false })`；
   - 验证移动端抽屉打开状态下，`globalSearchOpen` 变为 `true` 后抽屉自动收起（`mobileOpen === false`）；
   - 验证桌面未固定面板 hover 展开状态下，`globalSearchOpen` 变为 `true` 后自动收起（`hovered === false`）。
4. **`packages/desktop/e2e/global-search.spec.ts`**：
   - 同步用例标题为 `project switcher`；
   - 将原右键 `[data-project-panel]` 打开「搜索」改为点击 `[data-project-switcher]` → 点击「搜索」；
   - 补充断言右键 `[data-project-panel]` 空白处不再出现「搜索」菜单项；
   - 保持 `ControlOrMeta+p` 快捷键打开、搜索结果分组与消息/文件跳转断言完整通过。
5. **全量验证**：
   - 运行 `npm run verify`（含 `lint`、`check:deps`、`check:docs`、`check:hygiene`、`test:scripts`、全包 `build`/`typecheck`/`test`、`check:i18n`）与受影响的 Electron E2E（`global-search.spec.ts`、`project-close.spec.ts`）。

## Review 记录

- 2026-12-23 设计评审（subagent）：无 critical / important；medium 3 项（`<aside>` 显式保留 `select-none`、`SidePanel` 兼顾桌面未固定 hover 收起且不在窄屏挂 120ms 定时器、测试断言与 `useAppUiStore` 复位细节）及 minor 2 项（`SKILL.md` 术语统一为「左下角项目切换菜单」、同步 E2E 用例标题）已全部采纳入本设计。
- 2026-12-23 代码审查（subagent，commit `70d833bb`）：无 critical / important；已采纳修复 medium 1 项（拆分为窄屏细指针 / 宽屏粗指针两个单维度测试覆盖合取隐藏条件）与 minor 3 项（补充 `aria-keyshortcuts`、覆盖 `MacIntel` / `Win32` 双平台快捷键分支、补充 `SidePanel` 固定态不变性回归测试）。
